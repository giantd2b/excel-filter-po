import { All, Controller, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/providers/prisma.service';
import { QuotationsService } from '../quotations/quotations.service';
import { FlowAccountClient } from '../quotations/flowaccount.client';
import { buildMcpServer, type McpData } from './mcp-tools';
import { looksLikeAccessToken, oauthConfig, resourceMetadataUrl } from './oauth-core';
import { OAuthTokensService, type McpAuth } from './oauth-tokens.service';

const rpcError = (res: Response, status: number, message: string) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });

/** token รับจาก header เท่านั้น — ไม่อ่านจาก query string หรือ body */
function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  const m = typeof h === 'string' ? /^Bearer\s+(.+)$/i.exec(h.trim()) : null;
  return m ? m[1].trim() : null;
}

// เลือกคอลัมน์ตั้งแต่ชั้น DB — ไม่ดึง token, platform user id หรือรูปโปรไฟล์ขึ้นมาเลย
const CUSTOMER_SELECT = {
  id: true,
  displayName: true,
  nickname: true,
  channel: true,
  channelType: true,
  phoneNumber: true,
  phoneClean: true,
  status: true,
  unreadCount: true,
  lastMessageAt: true,
  lastMessagePreview: true,
  assignedToName: true,
  firstContactAt: true,
  nextJobDate: true,
  nextJobTitle: true,
  nextJobNo: true,
  tags: { select: { tag: { select: { name: true } } } },
} satisfies Prisma.CustomerSelect;

const SLIP_SELECT = { amount: true, bankName: true, detectedAt: true, matchedDocNo: true, customerId: true } satisfies Prisma.SlipSelect;

const BOOKING_SELECT = {
  code: true,
  status: true,
  createdAt: true,
  occasion: true,
  eventDate: true,
  timeSlot: true,
  venue: true,
  amphoe: true,
  province: true,
  packageName: true,
  foodMode: true,
  guests: true,
  tables: true,
  monks: true,
  estimatedTotal: true,
  depositAmount: true,
  travelFee: true,
  wantVat: true,
  customerName: true,
  phone: true,
  note: true,
  source: true,
  channel: true,
  salesName: true,
  customerId: true,
  quotationDocNo: true,
  quotationSentAt: true,
} satisfies Prisma.BookingSelect;

/**
 * MCP endpoint (Streamable HTTP, stateless) — `POST /api/mcp`
 *
 * ไม่ใช้ Firebase session ของแอป แต่ทุก request ต้องมี `Authorization: Bearer <access token>` ที่ได้จากการเข้าสู่ระบบ
 * ด้วยบัญชี IRIS CRM ระดับ Admin / Super Admin ผ่าน OAuth (ดู oauth.controller.ts) — ไม่มีคีย์กลาง และไม่รับ token ใน URL
 * ยังไม่ได้ตั้ง env ครบ (ดู oauthConfig) = endpoint ปิด (404)
 * `data` ด้านล่างมีแต่คำสั่งอ่าน (findMany / findUnique / GET ไปที่ IRIS Quotation)
 */
@Controller('mcp')
export class McpController {
  private readonly data: McpData;

  constructor(
    prisma: PrismaService,
    quotations: QuotationsService,
    flowAccount: FlowAccountClient,
    private readonly tokens: OAuthTokensService,
  ) {
    this.data = {
      searchCustomers: (q, limit) => {
        const and: Prisma.CustomerWhereInput[] = [];
        const term = q.search?.trim();
        if (term) {
          const digits = term.replace(/\D/g, '');
          const or: Prisma.CustomerWhereInput[] = [
            { displayName: { contains: term, mode: 'insensitive' } },
            { nickname: { contains: term, mode: 'insensitive' } },
          ];
          // ค้นด้วยเบอร์ต้องมีอย่างน้อย 4 หลัก — กันการไล่เดาเบอร์ทีละหลัก
          if (digits.length >= 4) or.push({ phoneClean: { contains: digits } }, { phoneNumber: { contains: digits } }, { additionalPhones: { has: digits } });
          and.push({ OR: or });
        }
        if (q.channelType) and.push({ channelType: q.channelType });
        if (q.status) and.push({ status: q.status });
        if (q.tag) and.push({ tags: { some: { tag: { name: { equals: q.tag.trim(), mode: 'insensitive' } } } } });
        if (q.assignedTo) and.push({ assignedToName: { contains: q.assignedTo.trim(), mode: 'insensitive' } });
        if (q.hasUpcomingJob) and.push({ nextJobDate: { gte: new Date(Date.now() - 24 * 3_600_000) } });
        return prisma.customer.findMany({
          where: and.length ? { AND: and } : undefined,
          orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          take: limit,
          select: CUSTOMER_SELECT,
        });
      },
      customer: (id) =>
        prisma.customer.findUnique({
          where: { id },
          select: {
            ...CUSTOMER_SELECT,
            additionalPhones: true,
            notes: { orderBy: { createdAt: 'desc' }, take: 20, select: { text: true, authorName: true, createdAt: true } },
            _count: { select: { messages: true } },
          },
        }),
      messages: async (customerId, q, limit) => {
        const rows = await prisma.message.findMany({
          where: {
            customerId,
            ...(q.beforeMs !== undefined || q.afterMs !== undefined
              ? { timestamp: { ...(q.beforeMs !== undefined ? { lt: BigInt(q.beforeMs) } : {}), ...(q.afterMs !== undefined ? { gt: BigInt(q.afterMs) } : {}) } }
              : {}),
            ...(q.search ? { text: { contains: q.search, mode: 'insensitive' } } : {}),
          },
          orderBy: { timestamp: 'desc' },
          take: limit,
          select: {
            text: true,
            sender: true,
            timestamp: true,
            adminName: true,
            mediaType: true,
            replyTo: { select: { text: true, mediaType: true } },
          },
        });
        return rows.map((m) => ({ ...m, timestamp: Number(m.timestamp) }));
      },
      quotations: async () => {
        const page = await quotations.getPipeline({ page: 1, limit: 1_000_000 });
        return { rows: page.data, updatedAt: page.updatedAt };
      },
      quotationDetail: (docNo) => flowAccount.getQuotation(docNo),
      slips: (from, to) => prisma.slip.findMany({ where: { detectedAt: { gte: from, lte: to } }, orderBy: { detectedAt: 'desc' }, select: SLIP_SELECT }),
      slipsOfCustomer: (customerId, limit) => prisma.slip.findMany({ where: { customerId }, orderBy: { detectedAt: 'desc' }, take: limit, select: SLIP_SELECT }),
      customerNames: (ids) => prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, nickname: true } }),
      bookings: (q, limit) => {
        const and: Prisma.BookingWhereInput[] = [];
        if (q.customerId) and.push({ customerId: q.customerId });
        if (q.status) and.push({ status: q.status as any });
        // eventDate เก็บเป็นข้อความ YYYY-MM-DD จึงเทียบแบบข้อความได้
        if (q.eventFrom) and.push({ eventDate: { gte: q.eventFrom } });
        if (q.eventTo) and.push({ eventDate: { lte: q.eventTo } });
        const term = q.search?.trim();
        if (term) {
          const digits = term.replace(/\D/g, '');
          and.push({
            OR: [
              { code: { contains: term, mode: 'insensitive' } },
              { customerName: { contains: term, mode: 'insensitive' } },
              { chatCustomerName: { contains: term, mode: 'insensitive' } },
              { quotationDocNo: { contains: term, mode: 'insensitive' } },
              ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
            ],
          });
        }
        return prisma.booking.findMany({ where: and.length ? { AND: and } : undefined, orderBy: { createdAt: 'desc' }, take: limit, select: BOOKING_SELECT });
      },
    };
  }

  @All()
  async handle(@Req() req: Request, @Res() res: Response) {
    const oauth = oauthConfig();
    if (!oauth) return rpcError(res, 404, 'MCP is not enabled');

    let auth: McpAuth | null = null;
    const token = bearer(req);
    if (looksLikeAccessToken(token)) auth = await this.tokens.verifyAccess(token).catch(() => null);
    if (!auth) {
      // resource_metadata บอก client ว่าไปเข้าสู่ระบบที่ไหน (สเปก authorization ของ MCP)
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(oauth)}"`);
      return rpcError(res, 401, 'Unauthorized');
    }
    // stateless: ไม่มี session ให้เปิด stream (GET) หรือปิด (DELETE)
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return rpcError(res, 405, 'Method not allowed');
    }

    res.setHeader('Cache-Control', 'no-store');
    const server = buildMcpServer(this.data, { adminId: auth.adminId, name: auth.name, role: auth.role, scopes: auth.scopes });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e: any) {
      console.error('[mcp] request failed:', e?.message ?? e);
      if (!res.headersSent) rpcError(res, 500, 'Internal server error');
    }
  }
}
