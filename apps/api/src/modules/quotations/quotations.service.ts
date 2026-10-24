import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../common/providers/prisma.service';
import { FlowAccountClient } from './flowaccount.client';
import { MessagesService } from '../messages/messages.service';
import { channelLabel } from '../../common/utils/channel-label';
import { composeQuotationChatMessage, quotationOrigin, type QuotationOrigin } from './quotation-chat';
import { pushTeamText } from '../../common/utils/team-line';

// Thai month name → month number (0-based)
const THAI_MONTHS: Record<string, number> = {
  'ม.ค.': 0, 'มค': 0, 'มกราคม': 0, 'มกรา': 0,
  'ก.พ.': 1, 'กพ': 1, 'กุมภาพันธ์': 1, 'กุมภา': 1,
  'มี.ค.': 2, 'มีค': 2, 'มีนาคม': 2, 'มีนา': 2,
  'เม.ย.': 3, 'เมย': 3, 'เมษายน': 3, 'เมษา': 3,
  'พ.ค.': 4, 'พค': 4, 'พฤษภาคม': 4, 'พฤษภา': 4,
  'มิ.ย.': 5, 'มิย': 5, 'มิถุนายน': 5, 'มิถุนา': 5,
  'ก.ค.': 6, 'กค': 6, 'กรกฎาคม': 6, 'กรกฎา': 6,
  'ส.ค.': 7, 'สค': 7, 'สิงหาคม': 7, 'สิงหา': 7,
  'ก.ย.': 8, 'กย': 8, 'กันยายน': 8, 'กันยา': 8,
  'ต.ค.': 9, 'ตค': 9, 'ตุลาคม': 9, 'ตุลา': 9,
  'พ.ย.': 10, 'พย': 10, 'พฤศจิกายน': 10, 'พฤศจิกา': 10,
  'ธ.ค.': 11, 'ธค': 11, 'ธันวาคม': 11, 'ธันวา': 11,
};

function parseThaiJobDate(text: string): string | null {
  if (!text) return null;

  // Build month pattern from keys (sorted longest first to match "เมษายน" before "เมษา")
  const monthNames = Object.keys(THAI_MONTHS).sort((a, b) => b.length - a.length);
  const monthPattern = monthNames.map((m) => m.replace(/\./g, '\\.')).join('|');

  // Pattern: "วันที่ DD month YY" or just "DD month YY" or "DD/MM/YY"
  const regex = new RegExp(
    `(?:วันที่\\s*)?(?:ที่\\s*)?(\\d{1,2})\\s*(${monthPattern})\\.?\\s*(\\d{2,4})`,
    'i',
  );
  const match = text.match(regex);

  if (match) {
    const day = parseInt(match[1], 10);
    const monthKey = Object.keys(THAI_MONTHS).find(
      (k) => match[2].replace(/\.$/, '') === k.replace(/\.$/, '') || match[2] === k,
    );
    if (!monthKey) return null;
    const month = THAI_MONTHS[monthKey];
    let year = parseInt(match[3], 10);

    // Convert Thai Buddhist year
    if (year > 2500) year -= 543;        // Full BE year like 2569
    else if (year >= 60 && year <= 99) year += 1957; // Short BE like 69 → 2026
    else if (year < 60) year += 2000;    // Short CE like 26 → 2026

    const date = new Date(year, month, day);
    if (!isNaN(date.getTime())) {
      return date.toISOString().split('T')[0]; // "2026-04-28"
    }
  }

  return null;
}

export interface QuotationRecord {
  docNo: string;
  date: string;
  customer: string;
  project: string;
  grandTotal: number;
  salesName: string;
  status: string;
  editUrl: string;
  // CRM match
  crmCustomerId?: string;
  crmDisplayName?: string;
  crmChannel?: string;
  crmChannelType?: string;
  phone?: string;
  daysSinceQuote?: number;
  jobDate?: string | null;
  daysUntilJob?: number | null;
  internalNotes?: string;
  contactPhone?: string;
  // provenance stored on the IRIS Quotation document itself
  externalRef?: string;
  createdVia?: string;
  /** crmCustomerId as stored in IRIS Quotation (may differ from the phone-matched crmCustomerId above) */
  faCrmCustomerId?: string;
  crmChannelLabel?: string;
  crmChatName?: string;
  crmSalesId?: string;
  crmSalesName?: string;
  shareToken?: string;
  publicUrl?: string;
  depositAmount: number;
  validUntil?: string;
  origin: QuotationOrigin;
  matchedBy?: 'crm' | 'phone';
}

type CrmCustomerLite = {
  id: string; displayName: string | null; nickname: string | null; phoneNumber: string | null;
  phoneClean: string | null; additionalPhones: string[]; channel: string; channelType: string | null;
};

type MatchContext = { phoneMap: Map<string, CrmCustomerLite>; byId: Map<string, CrmCustomerLite> };

@Injectable()
export class QuotationsService {
  private readonly logger = new Logger(QuotationsService.name);
  private cache: { data: QuotationRecord[]; updatedAt: number } | null = null;
  private syncing = false;
  private manuallyLinked = new Set<string>(); // docNos linked via match page
  private readonly CACHE_TTL = 30 * 60 * 1000; // 30 minutes

  constructor(
    private readonly prisma: PrismaService,
    private readonly flowAccount: FlowAccountClient,
    private readonly messages: MessagesService,
  ) {}

  async getPipeline(opts: {
    status?: string;
    search?: string;
    matched?: string;
    source?: string;
    dateFrom?: string;
    page: number;
    limit: number;
  }) {
    // Serve stale cache immediately, trigger background sync if expired
    if (!this.cache) {
      // First load — must wait
      await this.syncFromFlowAccount();
    } else if (Date.now() - this.cache.updatedAt > this.CACHE_TTL && !this.syncing) {
      // Stale — sync in background, serve old data now
      this.syncFromFlowAccount().catch(() => {});
    }

    let data = this.cache?.data || [];

    // Filter by status
    if (opts.status && opts.status !== 'ทั้งหมด') {
      data = data.filter((q) => q.status === opts.status);
    }

    // Filter by CRM match
    if (opts.matched === 'yes') {
      data = data.filter((q) => q.crmCustomerId);
    } else if (opts.matched === 'no') {
      data = data.filter((q) => !q.crmCustomerId);
    }

    // Filter by origin: chat (CQ-), booking (TB-), ai (AQ-), manual (made by hand, attached or not)
    if (opts.source === 'chat' || opts.source === 'booking' || opts.source === 'ai') {
      data = data.filter((q) => q.origin === opts.source);
    } else if (opts.source === 'manual') {
      data = data.filter((q) => q.origin === 'manual' || q.origin === 'attached');
    }

    // Filter by date range
    if (opts.dateFrom) {
      data = data.filter((q) => q.date && q.date >= opts.dateFrom!);
    }

    // Search
    if (opts.search) {
      const query = opts.search.toLowerCase();
      data = data.filter(
        (q) =>
          q.customer?.toLowerCase().includes(query) ||
          q.project?.toLowerCase().includes(query) ||
          q.docNo?.toLowerCase().includes(query) ||
          q.salesName?.toLowerCase().includes(query) ||
          q.crmDisplayName?.toLowerCase().includes(query) ||
          q.crmChatName?.toLowerCase().includes(query) ||
          q.externalRef?.toLowerCase().includes(query),
      );
    }

    const total = data.length;
    const totalPages = Math.ceil(total / opts.limit);
    const start = (opts.page - 1) * opts.limit;
    const paged = data.slice(start, start + opts.limit);

    return {
      data: paged,
      total,
      page: opts.page,
      limit: opts.limit,
      totalPages,
      updatedAt: this.cache?.updatedAt || 0,
    };
  }

  /**
   * Close-rate summary for the dashboard: per sales, per channel and per origin. A document counts
   * as "closed" when it reached DEPOSITED. Uses the sales/channel stored on the document (attribution),
   * falling back to the free-text salesName and the phone-matched channel for older documents.
   */
  async getSummary(opts: { dateFrom?: string } = {}) {
    if (!this.cache || Date.now() - this.cache.updatedAt > this.CACHE_TTL) await this.syncFromFlowAccount();
    let data = this.cache?.data || [];
    if (opts.dateFrom) data = data.filter((q) => q.date && q.date >= opts.dateFrom!);
    type Bucket = { key: string; count: number; total: number; byStatus: Record<string, number>; deposited: number; depositedTotal: number; rejected: number; open: number; rate: number };
    const mk = (key: string): Bucket => ({ key, count: 0, total: 0, byStatus: {}, deposited: 0, depositedTotal: 0, rejected: 0, open: 0, rate: 0 });
    const add = (m: Map<string, Bucket>, key: string, q: QuotationRecord) => {
      const b = m.get(key) || mk(key); m.set(key, b);
      const amount = Number(q.grandTotal) || 0;
      b.count++; b.total += amount; b.byStatus[q.status] = (b.byStatus[q.status] || 0) + 1;
      if (q.status === 'DEPOSITED') { b.deposited++; b.depositedTotal += amount; }
      else if (q.status === 'REJECTED') b.rejected++;
      else b.open++;
    };
    const bySales = new Map<string, Bucket>(), byChannel = new Map<string, Bucket>(), byOrigin = new Map<string, Bucket>();
    for (const q of data) {
      add(bySales, (q.crmSalesName || q.salesName || '').trim() || 'ไม่ระบุเซลล์', q);
      add(byChannel, q.crmChannelLabel || (q.crmChannel ? channelLabel(q.crmChannel, q.crmChannelType === 'line' ? 'LINE' : 'FACEBOOK') : '') || 'ไม่ทราบช่องทาง', q);
      add(byOrigin, q.origin, q);
    }
    const finish = (m: Map<string, Bucket>) => [...m.values()].map((b) => ({ ...b, rate: b.count ? Math.round((b.deposited / b.count) * 100) : 0 })).sort((a, b) => b.total - a.total);
    const all = mk('ทั้งหมด'); for (const q of data) add(new Map([['x', all]]), 'x', q);
    return { dateFrom: opts.dateFrom || null, total: { ...all, key: 'ทั้งหมด', rate: all.count ? Math.round((all.deposited / all.count) * 100) : 0 }, bySales: finish(bySales), byChannel: finish(byChannel), byOrigin: finish(byOrigin), updatedAt: this.cache?.updatedAt || 0 };
  }

  /** IRIS Quotation calls back here on status / detail changes: refresh that one document right away. */
  async onFaWebhook(body: { event?: string; docNo?: string }) {
    if (!body?.docNo) return { ok: false };
    await this.refreshOne(body.docNo);
    return { ok: true, docNo: body.docNo, event: body.event || null };
  }

  async getStats() {
    if (!this.cache || Date.now() - this.cache.updatedAt > this.CACHE_TTL) {
      await this.syncFromFlowAccount();
    }

    const data = this.cache?.data || [];
    const statusCounts: Record<string, number> = {};
    let totalValue = 0;
    let pendingValue = 0;

    data.forEach((q) => {
      statusCounts[q.status] = (statusCounts[q.status] || 0) + 1;
      const amount = parseFloat(q.grandTotal) || 0;
      totalValue += amount;
      if (q.status === 'PENDING' || q.status === 'รออนุมัติ') {
        pendingValue += amount;
      }
    });

    return {
      total: data.length,
      statusCounts,
      totalValue,
      pendingValue,
      matchedToCrm: data.filter((q) => q.crmCustomerId).length,
    };
  }

  async debugUnmatched() {
    const data = this.cache?.data || [];
    const unmatched = data.filter((q) => !q.crmCustomerId && q.phone);

    const results: any[] = [];
    for (const q of unmatched.slice(0, 20)) {
      const phone = q.phone!.replace(/[^0-9]/g, '');
      // Check CRM for this phone
      const customers = await this.prisma.customer.findMany({
        where: {
          OR: [
            { phoneNumber: { contains: phone.slice(-9) } },
            { phoneClean: { contains: phone.slice(-9) } },
          ],
        },
        select: { id: true, displayName: true, phoneNumber: true, phoneClean: true, channel: true },
        take: 3,
      });

      results.push({
        docNo: q.docNo,
        faCustomer: q.customer,
        faPhone: q.phone,
        crmMatches: customers.map((c) => ({
          id: c.id,
          name: c.displayName,
          phone: c.phoneNumber,
          phoneClean: c.phoneClean,
          channel: c.channel,
        })),
        reason: customers.length === 0
          ? 'NO_CRM_CUSTOMER_WITH_THIS_PHONE'
          : `FOUND_${customers.length}_BUT_PHONE_FORMAT_MISMATCH`,
      });
    }

    return { total: unmatched.length, results };
  }

  analyzeUnmatched() {
    const data = this.cache?.data || [];
    const matched = data.filter((q) => q.crmCustomerId);
    const unmatched = data.filter((q) => !q.crmCustomerId);

    // Group by year-month
    const byMonth: Record<string, { matched: number; unmatched: number; total: number }> = {};
    data.forEach((q) => {
      const month = q.date ? q.date.substring(0, 7) : 'unknown';
      if (!byMonth[month]) byMonth[month] = { matched: 0, unmatched: 0, total: 0 };
      byMonth[month].total++;
      if (q.crmCustomerId) byMonth[month].matched++;
      else byMonth[month].unmatched++;
    });

    // Group unmatched by: has phone vs no phone
    const unmatchedWithPhone = unmatched.filter((q) => q.phone && q.phone.length >= 9).length;
    const unmatchedNoPhone = unmatched.length - unmatchedWithPhone;

    // Status breakdown of unmatched
    const unmatchedStatuses: Record<string, number> = {};
    unmatched.forEach((q) => {
      unmatchedStatuses[q.status] = (unmatchedStatuses[q.status] || 0) + 1;
    });

    // Sort months
    const sortedMonths = Object.entries(byMonth)
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([month, counts]) => ({
        month,
        ...counts,
        matchRate: Math.round((counts.matched / counts.total) * 100) + '%',
      }));

    return {
      summary: {
        total: data.length,
        matched: matched.length,
        unmatched: unmatched.length,
        matchRate: Math.round((matched.length / data.length) * 100) + '%',
        unmatchedWithPhone,
        unmatchedNoPhone,
      },
      unmatchedStatuses,
      byMonth: sortedMonths,
    };
  }

  getDebugStatuses() {
    const data = this.cache?.data || [];
    const statuses: Record<string, number> = {};
    data.forEach((q) => {
      statuses[q.status] = (statuses[q.status] || 0) + 1;
    });
    const matched = data.filter((q) => q.crmCustomerId).length;
    const unmatched = data.filter((q) => !q.crmCustomerId && !this.manuallyLinked.has(q.docNo));
    return {
      statuses,
      total: data.length,
      matched,
      unmatchedCount: unmatched.length,
      unmatchedSample: unmatched.slice(0, 20),
      manuallyLinkedCount: this.manuallyLinked.size,
    };
  }

  private syncPromise: Promise<any> | null = null;

  /** Concurrent callers share one in-flight sync instead of getting an empty cache (cold start race). */
  /** documents linked to one chat customer (attribution or phone match), from the synced cache */
  async forCustomer(customerId: string): Promise<QuotationRecord[]> {
    if (!this.cache) await this.syncFromFlowAccount().catch(() => null);
    else if (Date.now() - this.cache.updatedAt > this.CACHE_TTL && !this.syncing) this.syncFromFlowAccount().catch(() => {});
    return (this.cache?.data || []).filter((q) => q.crmCustomerId === customerId || q.faCrmCustomerId === customerId);
  }

  async syncFromFlowAccount() {
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = this.doSync().finally(() => { this.syncPromise = null; });
    return this.syncPromise;
  }

  private async doSync() {
    if (this.syncing) return this.cache ? { total: this.cache.data.length, matched: 0, updatedAt: this.cache.updatedAt } : null;
    this.syncing = true;

    try {
    if (!this.flowAccount.isConfigured) {
      this.logger.warn('FA_API_KEY is not set — skipping IRIS Quotation sync');
      return null;
    }

    this.logger.log('Syncing all quotations from IRIS Quotation...');

    // Step 1: Fetch ALL quotations from the IRIS Quotation API (paginated)
    const allFaQuotes: any[] = [];
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      try {
        const body = await this.flowAccount.listQuotations({ page, limit: 100 });
        if (body.data?.length > 0) allFaQuotes.push(...body.data);
        totalPages = body.totalPages || 1;
        page++;
      } catch (err: any) {
        this.logger.warn(`FA API page ${page} failed: ${err.message}`);
        break;
      }
    }

    this.logger.log(`Fetched ${allFaQuotes.length} quotations from FA API`);

    // Step 2+3: match every document to a CRM customer (exact crmCustomerId first, then phone)
    const ctx = await this.buildMatchContext(allFaQuotes);
    const allQuotations: QuotationRecord[] = allFaQuotes.map((q) => this.toRecord(q, ctx));

    // Sort by date descending
    allQuotations.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    this.cache = { data: allQuotations, updatedAt: Date.now() };

    const matched = allQuotations.filter((q) => q.crmCustomerId).length;
    this.logger.log(
      `Synced ${allQuotations.length} quotations, ${matched} matched to CRM`,
    );

    return {
      total: allQuotations.length,
      matched,
      updatedAt: this.cache.updatedAt,
    };
    } finally {
      this.syncing = false;
    }
  }

  async getUnmatchedWithCandidates(page: number, limit: number) {
    if (!this.cache) await this.syncFromFlowAccount();
    const data = this.cache?.data || [];

    // Get unmatched 2025+ quotations, exclude manually linked
    const unmatched = data.filter(
      (q) => !q.crmCustomerId && q.date >= '2025-01-01' && (q.internalNotes || q.contactPhone) && !this.manuallyLinked.has(q.docNo),
    );

    const total = unmatched.length;
    const paged = unmatched.slice((page - 1) * limit, page * limit);

    // For each, extract name hints from internalNotes and search CRM
    const results: any[] = [];

    for (const q of paged) {
      // Extract name from internalNotes patterns like "เพจ เติมบุญ / Pang'Puii Na" or "ไลน์ไอริส Nattakan"
      const channelNames = ['ไอริส', 'เติมบุญ', 'ชล', 'โต๊ะจีน', 'ไอริสเติมบุญ', 'ทดสอบระบบ', 'IRIS', 'Chon'];
      const stripChannel = (name: string) => {
        let cleaned = name;
        for (const ch of channelNames) {
          cleaned = cleaned.replace(new RegExp(ch, 'gi'), '').trim();
        }
        return cleaned.replace(/^[\s/]+|[\s/]+$/g, '').trim();
      };

      const nameHints: string[] = [];
      if (q.internalNotes) {
        // Pattern: "/ Name" at end
        const slashMatch = q.internalNotes.match(/\/\s*(.+?)(?:\n|$)/);
        if (slashMatch) nameHints.push(slashMatch[1].trim());

        // Pattern: "ไลน์[channel] Name" or "เพจ[channel] / Name"
        const lineMatch = q.internalNotes.match(/(?:ไลน์|line|เพจ|fb|facebook)\s*\S*\s+(.+?)(?:\n|$)/i);
        if (lineMatch) {
          const extracted = stripChannel(lineMatch[1].trim());
          if (extracted.length >= 2) nameHints.push(extracted);
        }

        // Pattern: "ไลน์ChannelName Name" (no space between ไลน์ and channel)
        const noSpaceMatch = q.internalNotes.match(/(?:ไลน์|เพจ)(?:ไอริส|เติมบุญ|ชล|โต๊ะจีน|ไอริสเติมบุญ)\s+(.+?)(?:\n|$)/i);
        if (noSpaceMatch) nameHints.push(noSpaceMatch[1].trim());

        // Fallback: first line, stripped of channel/platform prefixes
        const firstLine = q.internalNotes.split('\n')[0].trim();
        const cleanedFirst = stripChannel(
          firstLine.replace(/^(ไลน์|line|เพจ|fb|facebook)\s*/i, ''),
        );
        if (cleanedFirst.length >= 3) nameHints.push(cleanedFirst);
      }

      // Also use customer name from FA
      if (q.customer) {
        const cleanName = q.customer.replace(/^(คุณ|บริษัท|ห้างหุ้นส่วน|นาย|นาง|น\.ส\.)\s*/g, '').trim();
        if (cleanName.length >= 3) nameHints.push(cleanName);
      }

      // Deduplicate hints
      const uniqueHints = [...new Set(nameHints.filter(h => h.length >= 2))];

      // Search CRM for candidates
      const candidates: any[] = [];
      const seenIds = new Set<string>();

      for (const hint of uniqueHints.slice(0, 5)) {
        if (!hint || hint.length < 3) continue;
        try {
          const found = await this.prisma.customer.findMany({
            where: {
              OR: [
                { displayName: { contains: hint, mode: 'insensitive' } },
                { nickname: { contains: hint, mode: 'insensitive' } },
              ],
            },
            select: {
              id: true,
              displayName: true,
              nickname: true,
              phoneNumber: true,
              channel: true,
              channelType: true,
              pictureUrl: true,
              lastMessageAt: true,
            },
            take: 5,
          });

          for (const c of found) {
            if (!seenIds.has(c.id)) {
              seenIds.add(c.id);
              candidates.push({
                ...c,
                channelType: c.channelType === 'LINE' ? 'line' : 'facebook',
                matchedBy: hint,
              });
            }
          }
        } catch {
          // skip
        }
      }

      results.push({
        docNo: q.docNo,
        date: q.date,
        customer: q.customer,
        project: q.project,
        grandTotal: q.grandTotal,
        salesName: q.salesName,
        status: q.status,
        editUrl: q.editUrl,
        contactPhone: q.contactPhone,
        internalNotes: q.internalNotes,
        jobDate: q.jobDate,
        candidates,
      });
    }

    return {
      data: results,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async linkPhoneToCustomer(phone: string, customerId: string, docNo?: string) {
    // Always mark as linked first, even if phone is invalid
    if (docNo) this.manuallyLinked.add(docNo);

    // Strip extension (ต่อ, ext) before cleaning
    const stripped = (phone || '').replace(/ต่อ\s*\d+/g, '').replace(/ext\.?\s*\d+/gi, '').trim();
    const clean = stripped.replace(/[^0-9]/g, '');
    if (clean.length < 9) {
      this.logger.log(`linkPhoneToCustomer: no valid phone, but marked docNo=${docNo} as linked`);
      return { success: true, phone: clean, customerId, note: 'linked without phone' };
    }

    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, displayName: true, nickname: true, phoneNumber: true, phoneClean: true, additionalPhones: true, channel: true, channelType: true },
    });
    if (!customer) return { error: 'Customer not found' };

    // If no primary phone, set it
    if (!customer.phoneNumber) {
      await this.prisma.customer.update({
        where: { id: customerId },
        data: { phoneNumber: clean, phoneClean: clean },
      });
    } else {
      // Add to additional phones if not already there
      const existing = new Set([
        customer.phoneClean || '',
        customer.phoneNumber?.replace(/[^0-9]/g, '') || '',
        ...(customer.additionalPhones || []),
      ]);
      if (!existing.has(clean)) {
        await this.prisma.customer.update({
          where: { id: customerId },
          data: { additionalPhones: [...(customer.additionalPhones || []), clean] },
        });
      }
    }

    this.logger.log(`linkPhoneToCustomer: phone=${clean} customer=${customerId} docNo=${docNo || 'NONE'} manuallyLinked=${this.manuallyLinked.size}`);

    return { success: true, phone: clean, customerId };
  }

  markAsLinked(docNo: string) {
    this.manuallyLinked.add(docNo);
  }

  // Auto-sync every 30 minutes
  // ── Matching helpers ──────────────────────────────────────

  /** Phone map of every CRM customer with a phone + id map of the customers referenced by the FA documents. */
  private async buildMatchContext(faQuotes: any[]): Promise<MatchContext> {
    const select = {
      id: true, displayName: true, nickname: true, phoneNumber: true,
      phoneClean: true, additionalPhones: true, channel: true, channelType: true,
    } as const;
    const referenced = Array.from(new Set(faQuotes.map((q) => q.crmCustomerId).filter((x): x is string => !!x)));
    const [customers, byIdRows] = await Promise.all([
      this.prisma.customer.findMany({
        where: { OR: [{ phoneNumber: { not: null } }, { additionalPhones: { isEmpty: false } }] },
        select,
      }),
      referenced.length ? this.prisma.customer.findMany({ where: { id: { in: referenced } }, select }) : Promise.resolve([]),
    ]);

    const phoneMap = new Map<string, CrmCustomerLite>();
    for (const c of customers) {
      const phone = (c.phoneClean || c.phoneNumber || '').replace(/[-\s]/g, '');
      if (phone.length >= 9) {
        phoneMap.set(phone, c);
        if (phone.length === 10) phoneMap.set(phone.slice(1), c);
      }
      for (const ap of c.additionalPhones || []) {
        const clean = ap.replace(/[^0-9]/g, '');
        if (clean.length >= 9) {
          phoneMap.set(clean, c);
          if (clean.length === 10) phoneMap.set(clean.slice(1), c);
        }
      }
    }
    const byId = new Map<string, CrmCustomerLite>(byIdRows.map((c) => [c.id, c]));
    return { phoneMap, byId };
  }

  /** One IRIS Quotation row → pipeline record. */
  private toRecord(q: any, ctx: MatchContext): QuotationRecord {
    const daysSince = q.date
      ? Math.floor((Date.now() - new Date(q.date).getTime()) / (1000 * 60 * 60 * 24))
      : 0;

    // phone fallback: strip "โทร.", "ต่อXXX", split on "/" for multi-phone
    const rawPhone = (q.contactPhone || '')
      .replace(/โทร\.?/g, '')
      .replace(/ต่อ\s*\d+/g, '')
      .trim();
    const phoneList = rawPhone.split(/[/,]/).map((p: string) => p.replace(/[^0-9]/g, '')).filter((p: string) => p.length >= 9);
    let phoneMatch: CrmCustomerLite | undefined;
    for (const ph of phoneList) {
      phoneMatch = ctx.phoneMap.get(ph) || ctx.phoneMap.get(ph.slice(1));
      if (phoneMatch) break;
    }
    const qPhone = phoneList[0] || rawPhone.replace(/[^0-9]/g, '');

    const exact = q.crmCustomerId ? ctx.byId.get(q.crmCustomerId) : undefined;
    const crmMatch = exact || phoneMatch;

    const jobDate = parseThaiJobDate(q.project || '');
    const daysUntilJob = jobDate
      ? Math.floor((new Date(jobDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
      : null;

    return {
      docNo: q.docNo,
      date: q.date,
      customer: q.customer,
      project: q.project,
      grandTotal: parseFloat(q.grandTotal) || 0,
      salesName: q.salesName || '',
      status: q.status || 'PENDING',
      // native documents carry no editUrl — point at the staff page in IRIS Quotation
      editUrl: q.editUrl || this.flowAccount.editUrlFor(q.docNo),
      crmCustomerId: crmMatch?.id,
      crmDisplayName: crmMatch ? (crmMatch.nickname || crmMatch.displayName || undefined) : undefined,
      crmChannel: crmMatch?.channel,
      crmChannelType: crmMatch ? (crmMatch.channelType === 'LINE' ? 'line' : 'facebook') : undefined,
      matchedBy: exact ? 'crm' : phoneMatch ? 'phone' : undefined,
      phone: qPhone || undefined,
      daysSinceQuote: daysSince,
      jobDate,
      daysUntilJob,
      internalNotes: q.internalNotes || '',
      contactPhone: q.contactPhone || '',
      externalRef: q.externalRef || undefined,
      createdVia: q.createdVia || undefined,
      faCrmCustomerId: q.crmCustomerId || undefined,
      crmChannelLabel: q.crmChannel || (crmMatch ? channelLabel(crmMatch.channel, crmMatch.channelType) : undefined),
      crmChatName: q.crmChatName || undefined,
      crmSalesId: q.crmSalesId || undefined,
      crmSalesName: q.crmSalesName || undefined,
      shareToken: q.shareToken || undefined,
      publicUrl: this.flowAccount.publicUrlFor(q) || undefined,
      depositAmount: Number(q.depositAmount) || 0,
      validUntil: q.validUntil || undefined,
      origin: quotationOrigin(q),
    };
  }

  /** Re-read one document from IRIS Quotation and replace it in the cache (no 30-minute wait). */
  async refreshOne(docNo: string) {
    try {
      const q = await this.flowAccount.getQuotation(docNo);
      if (!q) return;
      const rec = this.toRecord(q, await this.buildMatchContext([q]));
      if (!this.cache) {
        this.cache = { data: [rec], updatedAt: 0 }; // updatedAt 0 → next pipeline read triggers a full sync
        return;
      }
      const i = this.cache.data.findIndex((r) => r.docNo === docNo);
      if (i >= 0) this.cache.data[i] = rec;
      else this.cache.data.unshift(rec);
    } catch (e: any) {
      this.logger.warn(`refreshOne ${docNo} failed: ${e?.message || e}`);
    }
  }

  // ── Quotations started from / attached to a chat ──────────

  private newChatRef(): string {
    const d = new Date();
    const yymmdd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `CQ-${yymmdd}-${randomBytes(3).toString('hex').toUpperCase()}`;
  }

  /**
   * "สร้างใบเสนอราคาทั่วไป" from the chat panel: an empty DRAFT in IRIS Quotation attributed to this
   * chat customer / channel / the admin who clicked. The admin fills the lines in IRIS Quotation.
   */
  async createFromChat(customerId: string, admin: { id?: string; name?: string }) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('ไม่พบลูกค้าในแชต');
    const name = c.nickname || c.displayName || 'ลูกค้า';
    const phone = c.phoneClean || c.phoneNumber || undefined;
    const label = channelLabel(c.channel, c.channelType);
    const salesName = admin.name || undefined;
    const payload = (externalRef: string) => ({
      externalRef,
      status: 'DRAFT',
      items: [],
      customer: { name, phone },
      salesName,
      internalNotes: `สร้างจากแชต ${label} · ลูกค้าแชต: ${name} (${customerId})${salesName ? ` · เซลล์: ${salesName}` : ''}`,
      crmCustomerId: customerId,
      crmChannel: label,
      crmChatName: name,
      crmSalesId: admin.id,
      crmSalesName: salesName,
    });

    let res: { data: any; reused: boolean };
    try {
      res = await this.flowAccount.createQuotation(payload(this.newChatRef()));
    } catch (e: any) {
      // the random suffix collided with an existing externalRef — one retry with a fresh one
      if (!/externalRef/.test(e?.message || '')) throw e;
      res = await this.flowAccount.createQuotation(payload(this.newChatRef()));
    }
    const docNo: string = res.data.docNo;
    await this.refreshOne(docNo);
    return {
      docNo,
      status: res.data.status,
      // straight into the editor: the admin's next step is filling the lines
      editUrl: `${this.flowAccount.appUrl}/quotations/${encodeURIComponent(docNo)}/edit`,
      publicUrl: res.data.publicUrl || null,
      reused: !!res.reused,
    };
  }

  /** Attach an existing document (e.g. one made by hand) to a chat customer; stored in IRIS Quotation. */
  async attachToCustomer(docNo: string, customerId: string, admin: { id?: string; name?: string }) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('ไม่พบลูกค้าในแชต');
    const data = await this.flowAccount.patchCrm(docNo, {
      crmCustomerId: customerId,
      crmChannel: channelLabel(c.channel, c.channelType),
      crmChatName: c.nickname || c.displayName || 'ลูกค้า',
      crmSalesId: admin.id,
      crmSalesName: admin.name,
    });
    this.manuallyLinked.add(docNo);
    await this.refreshOne(docNo);
    return { docNo, attached: true, crmCustomerId: customerId, publicUrl: data?.publicUrl || null };
  }

  async detachFromCustomer(docNo: string) {
    await this.flowAccount.patchCrm(docNo, { clear: true });
    this.manuallyLinked.delete(docNo);
    await this.refreshOne(docNo);
    return { docNo, attached: false };
  }

  /** Public read-only URL of a document, creating the share token when needed. */
  async ensurePublicLink(docNo: string): Promise<string> {
    const q = await this.flowAccount.getQuotation(docNo);
    if (!q) throw new NotFoundException(`ไม่พบใบเสนอราคา ${docNo}`);
    const existing = this.flowAccount.publicUrlFor(q);
    if (existing) return existing;
    const s = await this.flowAccount.shareQuotation(docNo);
    return s.publicUrl;
  }

  /**
   * Push the public link of ANY attributed document into the customer's LINE / Facebook chat.
   * Booking quotations also get their sent-at stamped on the booking row.
   */
  async sendToChat(docNo: string, admin: { id?: string; name?: string }) {
    const q = await this.flowAccount.getQuotation(docNo);
    if (!q) throw new NotFoundException(`ไม่พบใบเสนอราคา ${docNo}`);
    if (!q.crmCustomerId) throw new BadRequestException('ใบเสนอราคานี้ยังไม่ได้ผูกกับลูกค้าในแชต');
    if (!q.items?.length) throw new BadRequestException('ใบเสนอราคายังไม่มีรายการ กรุณาเติมรายการใน IRIS Quotation ก่อนส่ง');
    const c = await this.prisma.customer.findUnique({ where: { id: q.crmCustomerId } });
    if (!c) throw new NotFoundException('ไม่พบลูกค้าในแชต');

    const publicUrl = this.flowAccount.publicUrlFor(q) || (await this.flowAccount.shareQuotation(docNo)).publicUrl;
    const grand = parseFloat(String(q.grandTotal).replace(/,/g, '')) || 0;
    const deposit = Number(q.depositAmount) || 0;
    const text = composeQuotationChatMessage({
      docNo,
      publicUrl,
      headline: q.project ? ` สำหรับ${q.project}` : '',
      totalLine: `ยอดรวม ${grand.toLocaleString('th-TH')} บาท${q.isVat ? ' (รวม VAT 7%)' : ''}`,
      depositLine: deposit > 0 ? `มัดจำ ${deposit.toLocaleString('th-TH')} บาท เพื่อยืนยันคิว ทีมงานจะแจ้งขั้นตอนต่อไปค่ะ` : '',
    });

    const res = await this.messages.sendMessage({
      oduserId: c.platformUserId,
      docId: c.id,
      channel: c.channel,
      text,
      adminId: admin.id || q.crmSalesId || undefined,
      adminName: admin.name || q.crmSalesName || 'IRIS เติมบุญ',
      tag: 'CONFIRMED_EVENT_UPDATE',
    });
    const sentAt = new Date();
    if (typeof q.externalRef === 'string' && q.externalRef.startsWith('TB-')) {
      await this.prisma.booking.updateMany({
        where: { quotationDocNo: docNo },
        data: { quotationSentAt: sentAt, quotationMessageId: res.messageId, quotationPublicUrl: publicUrl },
      });
    }
    return { sent: true, messageId: res.messageId, sentAt, publicUrl };
  }

  /** Public wrapper so other modules (webhooks) can refresh one document. */
  async refreshDoc(docNo: string) {
    await this.refreshOne(docNo);
  }

  /**
   * An earlier slip (last 6 h) for the same amount that is really the same transfer: same payer
   * name, or bank references that differ in at most 2 characters (OCR noise like I/1, O/0).
   */
  private async findDuplicateSlip(id: string, amount: number): Promise<{ id: string; matchedDocNo: string | null } | null> {
    const norm = (s?: string | null) => (s || '').replace(/\s+/g, '').toUpperCase();
    const me = await this.prisma.slip.findUnique({ where: { id }, select: { senderName: true, referenceNumber: true, createdAt: true } }).catch(() => null);
    if (!me) return null;
    const since = new Date((me.createdAt?.getTime() || Date.now()) - 6 * 3600 * 1000);
    const others = await this.prisma.slip
      .findMany({
        where: { id: { not: id }, amount, createdAt: { gte: since, lte: me.createdAt || new Date() } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, senderName: true, referenceNumber: true, matchedDocNo: true },
      })
      .catch(() => []);
    const close = (a: string, b: string) => {
      if (!a || !b || Math.abs(a.length - b.length) > 2) return false;
      let diff = 0;
      const n = Math.max(a.length, b.length);
      for (let i = 0; i < n; i++) if (a[i] !== b[i] && ++diff > 2) return false;
      return true;
    };
    const mySender = norm(me.senderName);
    const myRef = norm(me.referenceNumber);
    for (const o of others) {
      if (mySender && mySender === norm(o.senderName)) return { id: o.id, matchedDocNo: o.matchedDocNo };
      if (myRef && close(myRef, norm(o.referenceNumber))) return { id: o.id, matchedDocNo: o.matchedDocNo };
    }
    return null;
  }

  /**
   * A bank-transfer slip arrived in this customer's chat. If exactly one of their open quotations
   * has a deposit equal to the slip amount (or the slip covers the whole document), mark it มัดจำแล้ว,
   * thank the customer in the chat and tell the team. Anything ambiguous only notifies the team.
   */
  async matchSlipToDeposit(slip: { id: string; customerId: string; amount: number | null; imageUrl?: string }) {
    const amount = Math.round((Number(slip.amount) || 0) * 100) / 100;
    const already = await this.prisma.slip.findUnique({ where: { id: slip.id }, select: { matchedDocNo: true } }).catch(() => null);
    if (already?.matchedDocNo) return { matched: true, docNo: already.matchedDocNo, reason: 'already' };

    const c = slip.customerId ? await this.prisma.customer.findUnique({ where: { id: slip.customerId } }) : null;
    const custName = c?.nickname || c?.displayName || slip.customerId || 'ไม่ทราบลูกค้า';
    // This is the ONLY team alert for a slip (the old "มีสลิปส่งมา" push to the legacy group was removed),
    // so a slip whose amount could not be read still has to reach the team.
    if (!amount || !slip.customerId || !this.flowAccount.isConfigured) {
      void pushTeamText(`💰 สลิปจาก ${custName}${amount ? ` ${amount.toLocaleString('th-TH')} บาท` : ' (อ่านยอดไม่ได้)'}\nกรุณาตรวจสอบและจับคู่ใบเสนอราคาเอง${slip.imageUrl ? `\n${slip.imageUrl}` : ''}`);
      return { matched: false, reason: 'no-amount' };
    }
    // The same transfer often arrives twice (customer forwards the slip on LINE and Facebook, or
    // sends it again): same amount + same payer name / near-identical reference within a few hours
    // → treat as one slip: inherit the match, never alert the team twice.
    const dup = await this.findDuplicateSlip(slip.id, amount);
    if (dup) {
      this.logger.log(`slip ${slip.id} duplicates ${dup.id} (${amount} บาท) — no second alert`);
      if (dup.matchedDocNo) await this.prisma.slip.update({ where: { id: slip.id }, data: { matchedDocNo: dup.matchedDocNo, matchedAt: new Date() } }).catch(() => {});
      return { matched: !!dup.matchedDocNo, docNo: dup.matchedDocNo || undefined, reason: 'duplicate' };
    }

    const list = await this.flowAccount.listQuotations({ crmCustomerId: slip.customerId, limit: 50 }).catch(() => ({ data: [] as any[] }));
    // Quotations created from /booking start as DRAFT and stay there until sales sends them, so a
    // deposit can (and usually does) arrive while the document is still a draft.
    const open = (list.data || []).filter((q: any) => ['DRAFT', 'PENDING', 'APPROVED'].includes(q.status));
    const eq = (a: number, b: number) => Math.abs(a - b) < 0.5;
    const grand = (q: any) => parseFloat(String(q.grandTotal).replace(/,/g, '')) || 0;
    const hits = open.filter((q: any) => eq(Number(q.depositAmount) || 0, amount) || (grand(q) > 0 && eq(grand(q), amount)));
    const fmt = (n: number) => n.toLocaleString('th-TH');

    if (hits.length !== 1) {
      const why = hits.length === 0 ? (open.length ? `ไม่ตรงกับมัดจำใบใด (เปิดอยู่: ${open.map((q: any) => `${q.docNo} มัดจำ ${fmt(Number(q.depositAmount) || 0)}`).join(', ')})` : 'ลูกค้าไม่มีใบเสนอราคาที่เปิดอยู่') : `ตรงกับหลายใบ: ${hits.map((q: any) => q.docNo).join(', ')}`;
      void pushTeamText(`💰 สลิป ${fmt(amount)} บาท จาก ${custName}\n${why}\nกรุณาตรวจสอบและเปลี่ยนสถานะเอง${slip.imageUrl ? `\n${slip.imageUrl}` : ''}`);
      return { matched: false, reason: hits.length ? 'ambiguous' : 'no-candidate', candidates: hits.map((q: any) => q.docNo) };
    }

    const q = hits[0];
    const full = grand(q) > 0 && eq(grand(q), amount) && !eq(Number(q.depositAmount) || 0, amount);
    const note = `${full ? 'ชำระเต็มจำนวน' : 'มัดจำ'}จากสลิปในแชต ${fmt(amount)} บาท (${slip.id})`;
    // walk the document up to DEPOSITED one step at a time (DRAFT → PENDING → APPROVED → DEPOSITED);
    // intermediate steps are best-effort in case flowaccount-app allows a direct jump
    const steps = ['PENDING', 'APPROVED'];
    let idx = steps.indexOf(q.status) + 1; // DRAFT → 0 (needs both), PENDING → 1, APPROVED → 2 (none)
    if (q.status === 'DRAFT') idx = 0;
    for (const st of steps.slice(idx)) {
      await this.flowAccount.changeStatus(q.docNo, st, 'IRIS CRM (สลิป)', 'ลูกค้าโอนเงินตามใบเสนอราคา').catch((e: any) => this.logger.warn(`${q.docNo}: ${q.status}→${st} skipped: ${e?.message || e}`));
    }
    await this.flowAccount.changeStatus(q.docNo, 'DEPOSITED', 'IRIS CRM (สลิป)', note);
    await this.prisma.slip.update({ where: { id: slip.id }, data: { matchedDocNo: q.docNo, matchedAt: new Date() } }).catch(() => {});
    if (typeof q.externalRef === 'string' && q.externalRef.startsWith('TB-')) {
      await this.prisma.booking.updateMany({ where: { quotationDocNo: q.docNo, status: { in: ['NEW', 'CONTACTED'] } }, data: { status: 'CONFIRMED' } }).catch(() => {});
    }
    await this.refreshOne(q.docNo);

    if (c) {
      const text = [
        `ได้รับ${full ? 'ยอดชำระ' : 'เงินมัดจำ'} ${fmt(amount)} บาท สำหรับใบเสนอราคา ${q.docNo} เรียบร้อยแล้วค่ะ ขอบคุณมากค่ะ 🙏`,
        q.eventDate ? `ทีมงานยืนยันคิววันงาน ${q.eventDate}${q.eventTime ? ` ${q.eventTime}` : ''} และจะติดต่อแจ้งรายละเอียดก่อนวันงานค่ะ` : 'ทีมงานยืนยันคิวให้เรียบร้อย และจะติดต่อแจ้งรายละเอียดก่อนวันงานค่ะ',
      ].join('\n');
      await this.messages.sendMessage({ oduserId: c.platformUserId, docId: c.id, channel: c.channel, text, adminName: q.crmSalesName || 'IRIS เติมบุญ', tag: 'CONFIRMED_EVENT_UPDATE' }).catch((e: any) => this.logger.warn(`deposit reply failed: ${e?.message || e}`));
    }
    void pushTeamText(`✅ ${full ? 'ชำระเต็มจำนวน' : 'มัดจำเข้าแล้ว'} ${q.docNo} · ${custName} · ${fmt(amount)} บาท (จับคู่จากสลิปอัตโนมัติ)${q.crmSalesName ? ` · เซลล์ ${q.crmSalesName}` : ''}`);
    void this.flowAccount.notify(`มัดจำเข้าแล้ว ${q.docNo}`, `${custName} · ${fmt(amount)} บาท (สลิปในแชต)`, { docNo: q.docNo, kind: 'status' });
    return { matched: true, docNo: q.docNo, full };
  }

  /** Search IRIS Quotation directly (docNo / customer / project / phone) for the attach modal. */
  async searchFa(query: string) {
    const q = (query || '').trim();
    if (!q) return { data: [] };
    const body = await this.flowAccount.listQuotations({ search: q, limit: 10 });
    return {
      data: (body.data || []).map((x: any) => ({
        docNo: x.docNo,
        date: x.date,
        customer: x.customer,
        project: x.project,
        grandTotal: parseFloat(x.grandTotal) || 0,
        status: x.status,
        salesName: x.salesName || '',
        crmCustomerId: x.crmCustomerId || null,
        crmChatName: x.crmChatName || null,
        origin: quotationOrigin(x),
        editUrl: this.flowAccount.editUrlFor(x.docNo),
      })),
    };
  }

  @Cron('0 */30 * * * *')
  async handleCron() {
    try {
      await this.syncFromFlowAccount();
    } catch (err: any) {
      this.logger.error(`Quotation sync failed: ${err.message}`);
    }
  }
}
