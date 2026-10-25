import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../common/providers/prisma.service';
import { BookingsService, bookingAddress } from '../bookings/bookings.service';
import { QuotationsService } from '../quotations/quotations.service';
import { FlowAccountClient } from '../quotations/flowaccount.client';
import { AiShadowService } from '../ai-shadow/ai-shadow.service';
import { renderChatMessage } from '../ai-shadow/chat-render';
import { channelLabel } from '../../common/utils/channel-label';
import {
  BOOKING_PACKAGES,
  MONK_OPTIONS,
  MONK_TRANSPORT_OPTIONS,
  SERVICE_AREA_TEXT,
  applicableAddons,
  isServiceProvince,
  normalizeBookingInput,
  packageById,
  travelAreaLabel,
  travelFeeFor,
} from '../bookings/packages.config';
import { AiQuotationCreateDto } from './dto/ai-quotation.dto';

/**
 * "AI ใบเสนอราคา": the AI reads a customer's chat and fills in the booking-page order form
 * (package, guests, date, venue, contact) for an admin. It never prices anything — the admin's
 * form is priced live by BookingsService.estimate and the quotation lines come from the same
 * recipe code as a web booking. Every field carries how sure the AI is plus the chat line it
 * read it from, and whatever it could not tell becomes a question for the admin.
 */

const HISTORY = 150;
const MODEL = process.env.AI_QUOTATION_MODEL || 'claude-sonnet-5-5';

/** mirrors the options of the dashboard form (BookingLinkModal / bookingOptions.ts) */
const MERIT_TIME_SLOTS = ['เช้า 07.00-07.30 น.', 'เพล 10.00-10.30 น.'];
const CATERING_TIME_SLOTS = ['เที่ยง 11.00-13.00 น.', 'เย็น 17.00-19.00 น.'];
const MERIT_OCCASIONS = ['ทำบุญขึ้นบ้านใหม่', 'ทำบุญบริษัท / เปิดกิจการ', 'ทำบุญวันเกิด', 'ทำบุญอุทิศส่วนกุศล', 'ทำบุญบ้าน / ครบรอบ'];
const CATERING_OCCASIONS = ['งานเลี้ยงบริษัท / สัมมนา', 'งานแต่งงาน', 'งานบวช', 'งานศพ', 'งานเลี้ยงรุ่น / ครอบครัว'];

export type Confidence = 'sure' | 'guess' | 'unknown';
export interface AiField {
  value: any;
  confidence: Confidence;
  evidence?: string;
}
export interface AiQuestion {
  field: string;
  question: string;
  options: { label: string; value: any }[];
}

/** form fields the AI fills, in the order the tool schema lists them */
const FIELD_SPECS: { key: string; type: string | string[]; desc: string; items?: any }[] = [
  { key: 'packageId', type: 'string', desc: 'id แพ็กเกจจากแคตตาล็อกเท่านั้น' },
  { key: 'foodMode', type: 'string', desc: 'เฉพาะแพ็กเกจ kind=full: "buffet" หรือ "table" (โต๊ะจีน)' },
  { key: 'guests', type: 'integer', desc: 'จำนวนแขก (ท่าน) — บุฟเฟต์' },
  { key: 'tables', type: 'integer', desc: 'จำนวนโต๊ะจีน' },
  { key: 'dishCount', type: 'integer', desc: 'บุฟเฟต์อาหารไทย (line buffet) เท่านั้น: จำนวนอย่าง 5–8' },
  { key: 'monks', type: 'integer', desc: 'จำนวนพระ (line merit) ตามตัวเลือกในแคตตาล็อก' },
  { key: 'monkArrangement', type: 'string', desc: '"team" ทีมงานนิมนต์+รับส่ง / "invite" ลูกค้านิมนต์เอง ทีมงานรับส่ง / "self" ลูกค้านิมนต์และรับส่งเอง' },
  {
    key: 'addons',
    type: 'array',
    desc: 'ออปชั่นเสริมที่ลูกค้าขอชัดเจน [{id, qty}] — ไม่ขอ = []',
    items: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' } }, required: ['id'] },
  },
  { key: 'occasion', type: 'string', desc: 'ประเภทงาน ใช้ชื่อในรายการถ้าตรง ไม่ตรงพิมพ์สั้น ๆ' },
  { key: 'eventDate', type: 'string', desc: 'วันจัดงาน YYYY-MM-DD (ค.ศ.)' },
  { key: 'timeSlot', type: 'string', desc: 'ช่วงเวลา ใช้ข้อความในรายการเท่านั้น' },
  { key: 'venue', type: 'string', desc: 'ชื่อสถานที่ / บ้านเลขที่ หมู่บ้าน ถนน (ไม่รวมตำบล อำเภอ จังหวัด)' },
  { key: 'floor', type: 'string', desc: 'ชั้นที่จัดงาน เช่น "ชั้น 1"' },
  { key: 'tambon', type: 'string', desc: 'ตำบล/แขวงของสถานที่จัดงาน (ไม่ใส่ ต./แขวง)' },
  { key: 'amphoe', type: 'string', desc: 'อำเภอ/เขตของสถานที่จัดงาน (ไม่ใส่ อ./เขต)' },
  { key: 'province', type: 'string', desc: 'จังหวัดของสถานที่จัดงาน (กรุงเทพฯ เขียน "กรุงเทพฯ")' },
  { key: 'customerName', type: 'string', desc: 'ชื่อ-นามสกุลจริงของลูกค้าที่ลูกค้าพิมพ์บอก (ไม่ใช่ชื่อโปรไฟล์แชต)' },
  { key: 'phone', type: 'string', desc: 'เบอร์โทรลูกค้า ตัวเลขล้วน' },
  { key: 'billingName', type: 'string', desc: 'ชื่อบริษัท/บุคคลที่ต้องการให้ออกใบ ถ้าลูกค้าบอก' },
  { key: 'taxId', type: 'string', desc: 'เลขผู้เสียภาษี 13 หลัก ถ้าลูกค้าบอก' },
  { key: 'billingAddress', type: 'string', desc: 'ที่อยู่ออกใบกำกับ ถ้าลูกค้าบอกแยกจากสถานที่จัดงาน' },
  { key: 'wantVat', type: 'boolean', desc: 'ลูกค้าต้องการใบกำกับภาษี/VAT 7% หรือไม่' },
  { key: 'note', type: 'string', desc: 'หมายเหตุภายในสำหรับทีมงาน: ความต้องการพิเศษที่แบบฟอร์มไม่มีช่อง (งบ, ขอเมนู, ข้อจำกัด)' },
];

const PROPOSE_TOOL: Anthropic.Tool = {
  name: 'propose_quotation',
  description: 'กรอกแบบฟอร์มใบเสนอราคาจากแชต พร้อมความมั่นใจและหลักฐานของทุกช่อง และคำถามสำหรับสิ่งที่ยังไม่แน่ใจ',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'สรุปความต้องการลูกค้า 1–3 บรรทัด' },
      fields: {
        type: 'object',
        properties: Object.fromEntries(
          FIELD_SPECS.map((f) => [
            f.key,
            {
              type: 'object',
              description: f.desc,
              properties: {
                value: f.items ? { type: ['array', 'null'], items: f.items } : { type: [f.type, 'null'] },
                confidence: { type: 'string', enum: ['sure', 'guess', 'unknown'] },
                evidence: { type: 'string', description: 'ข้อความในแชตที่ใช้ตัดสิน (คัดลอกสั้น ๆ) หรือเหตุผลที่เดา' },
              },
              required: ['value', 'confidence'],
            },
          ]),
        ),
      },
      questions: {
        type: 'array',
        description: 'คำถามถึงแอดมินสำหรับช่องที่เป็น guess/unknown และสำคัญต่อราคาหรือความถูกต้องของใบ',
        items: {
          type: 'object',
          properties: {
            field: { type: 'string', enum: FIELD_SPECS.map((f) => f.key) },
            question: { type: 'string' },
            options: {
              type: 'array',
              items: { type: 'object', properties: { label: { type: 'string' }, value: {} }, required: ['label', 'value'] },
            },
          },
          required: ['field', 'question'],
        },
      },
    },
    required: ['summary', 'fields', 'questions'],
  } as any,
};

const RULES = `คุณคือผู้ช่วยแอดมินของ "เติมบุญ บาย ไอริส" (งานบุญ พิธีสงฆ์) และ "IRIS Catering" (บุฟเฟต์ โต๊ะจีน)
หน้าที่: อ่านแชตระหว่างลูกค้ากับแอดมิน แล้วกรอกแบบฟอร์มใบเสนอราคา (แบบเดียวกับหน้าจองออนไลน์) ผ่านเครื่องมือ propose_quotation เท่านั้น
แอดมินจะตรวจทุกช่องก่อนออกใบ — ความถูกต้องสำคัญกว่าความครบ

กฎ:
1. ห้ามเดาเกินหลักฐาน ถ้าแชตไม่ได้บอก ให้ value = null, confidence = "unknown" ห้ามเติมค่าตั้งต้นเอง (เช่น พระ 9 รูป แขก 30 ท่าน)
2. confidence "sure" = ลูกค้าหรือแอดมินพูดชัดและลูกค้าไม่ได้เปลี่ยนใจภายหลัง / "guess" = อนุมานจากบริบท ตีความได้หลายแบบ หรือข้อมูลขัดกัน / "unknown" = ไม่มีข้อมูล
3. ใช้ข้อมูลล่าสุดในแชตเมื่อมีการเปลี่ยนใจ ข้อมูลจากลิงก์จอง/การจองเดิม ใช้ได้แต่เป็น "guess" ถ้าแชตหลังจากนั้นไม่ได้ยืนยัน
4. packageId, addons id, timeSlot ต้องมาจากแคตตาล็อกเท่านั้น ถ้าลูกค้าพูดกว้าง ๆ ("จัดเลี้ยงพระ + เลี้ยงแขก") ให้ guess แพ็กเกจที่ใกล้สุดและถามแอดมิน พร้อมตัวเลือก
5. วันที่: แปลง พ.ศ. → ค.ศ. (ลบ 543) และคำสัมพัทธ์ ("เสาร์หน้า", "สิ้นเดือน") โดยอิงเวลาของข้อความนั้น ไม่ใช่วันนี้ — คำสัมพัทธ์เป็น "guess" เสมอ วันที่ผ่านมาแล้วเป็น "guess" และต้องถาม
6. จำนวนแขก "ประมาณ"/"ราว ๆ"/ช่วง (30-40) = guess และถาม ใส่ตัวเลือกตามเรตราคา
7. แพ็กเกจ kind=full ต้องมี foodMode และจำนวนแขก (buffet) หรือโต๊ะ (table) / ceremony ไม่มีแขก / catering ไม่มีพระ
8. สถานที่: แยก ตำบล อำเภอ จังหวัด ให้ถูกต้องตามภูมิศาสตร์จริง ถ้าลูกค้าบอกแค่ชื่อหมู่บ้าน/สถานที่ ให้ guess อำเภอ/จังหวัด และถาม — พื้นที่บริการคือ ${SERVICE_AREA_TEXT}
9. ชื่อโปรไฟล์แชตไม่ใช่ชื่อจริง ใช้ customerName เฉพาะเมื่อลูกค้าพิมพ์ชื่อ (ถ้าไม่มี ปล่อย unknown แอดมินจะใช้ชื่อแชตเอง)
10. คำถาม (questions): ถามเฉพาะสิ่งที่กระทบราคาหรือความถูกต้องของเอกสาร สั้น ชัด ภาษาไทย พร้อม options ที่กดตอบได้ (value ต้องเป็นค่าที่ใส่ลงช่องนั้นได้ทันที เช่น id แพ็กเกจ ตัวเลข true/false) ไม่เกิน 6 ข้อ เรียงสำคัญก่อน
11. evidence: คัดลอกข้อความสั้น ๆ จากแชต พร้อมวันที่ เช่น "ลูกค้า 12/10: ประมาณ 40 คนค่ะ"`;

const baht = (n: number | null | undefined) => (typeof n === 'number' ? n.toLocaleString('th-TH') : '-');

@Injectable()
export class AiQuotationService {
  private readonly logger = new Logger(AiQuotationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly quotations: QuotationsService,
    private readonly flowAccount: FlowAccountClient,
    private readonly shadow: AiShadowService,
  ) {}

  /** the order form's choices with their ids (prices come with the shared knowledge text) */
  private async catalogText(): Promise<string> {
    const s = await this.bookings.pricingSettings();
    const lines = ['## แคตตาล็อกสำหรับกรอกฟอร์ม (ใช้ id เหล่านี้เท่านั้น)', '### แพ็กเกจ'];
    for (const p of BOOKING_PACKAGES) {
      const unit =
        p.kind === 'catering'
          ? p.unit === 'table'
            ? `ต่อโต๊ะ (8 ท่าน) ขั้นต่ำ ${p.minCount} โต๊ะ`
            : `ต่อท่าน เลือก 5–8 อย่าง ขั้นต่ำ ${p.minCount} ท่าน`
          : p.kind === 'full'
            ? 'พิธีสงฆ์ + เลี้ยงแขก (บุฟเฟต์ ≥20 ท่าน หรือโต๊ะจีน ≥8 โต๊ะ)'
            : 'พิธีสงฆ์อย่างเดียว ไม่มีแขก';
      const addons = applicableAddons(p.id).map((a) => a.id).join(', ');
      lines.push(`- id "${p.id}" · ${p.name} · line ${p.line} · kind ${p.kind} · ${unit}${p.includedAddons?.length ? ` · รวม ${p.includedAddons.join(', ')} แล้ว` : ''} · addons ที่เลือกได้: ${addons || '-'}`);
    }
    lines.push('### ออปชั่นเสริม (addons)');
    for (const a of s.addons as any[]) lines.push(`- id "${a.id}" · ${a.label} · ${baht(a.price)} บาท${a.perUnit === 'table' ? '/โต๊ะ' : ''}${a.multi ? ' · สั่งได้หลายหลัง (qty)' : ''} · line ${(a.lines || []).join('/')}`);
    lines.push(`### พระ (monks): ${MONK_OPTIONS.map((o) => `${o.monks} รูป`).join(' / ')}`);
    lines.push(`### นิมนต์/รับส่งพระ (monkArrangement): ${MONK_TRANSPORT_OPTIONS.map((o) => `"${o.id}" = ${o.label}`).join(' / ')}`);
    lines.push(`### ช่วงเวลา (timeSlot): งานบุญ ${MERIT_TIME_SLOTS.map((t) => `"${t}"`).join(' / ')} · จัดเลี้ยง ${CATERING_TIME_SLOTS.map((t) => `"${t}"`).join(' / ')}`);
    lines.push(`### ประเภทงาน (occasion): งานบุญ ${MERIT_OCCASIONS.join(' / ')} · จัดเลี้ยง ${CATERING_OCCASIONS.join(' / ')}`);
    return lines.join('\n');
  }

  /** what the CRM already knows about this customer: booking links sales sent, bookings, quotations */
  private async customerText(customerId: string, customer: { displayName: string; nickname: string | null; phoneClean: string | null; phoneNumber: string | null }) {
    const lines = [`## ลูกค้า`, `ชื่อในแชต: ${customer.nickname || customer.displayName}`];
    const phone = customer.phoneClean || customer.phoneNumber;
    if (phone) lines.push(`เบอร์ในระบบ CRM: ${phone}`);
    try {
      const { bookings, links } = await this.bookings.listForCustomer(customerId);
      for (const l of (links as any[]).slice(0, 3)) {
        if (!l.preset) continue;
        lines.push(`ลิงก์จองที่แอดมินส่ง (${new Date(l.createdAt).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok' })}): ${JSON.stringify(l.preset)}`);
      }
      for (const b of (bookings as any[]).slice(0, 3)) {
        lines.push(`การจองเดิม ${b.code} (${b.status}): ${b.packageId} · แขก ${b.guests} · โต๊ะ ${b.tables} · พระ ${b.monks} · ${b.occasion} · ${b.eventDate} ${b.timeSlot} · ${b.customerName} ${b.phone} · ${bookingAddress(b)}`);
      }
    } catch (e: any) {
      this.logger.warn(`bookings for ${customerId} unavailable: ${e?.message || e}`);
    }
    try {
      const qs = await this.quotations.forCustomer(customerId);
      for (const q of qs.slice(0, 3) as any[]) lines.push(`ใบเสนอราคาเดิม ${q.docNo}: ${baht(q.grandTotal)} บาท · ${q.status || ''} ${q.projectName || q.project || ''}`.trim());
    } catch {
      /* optional */
    }
    return lines.join('\n');
  }

  private newRef(): string {
    const d = new Date(Date.now() + 7 * 3600_000);
    const yymmdd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    return `AQ-${yymmdd}-${randomBytes(3).toString('hex').toUpperCase()}`;
  }

  async draft(customerId: string, admin: { id?: string; name?: string }) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('ไม่พบลูกค้าในแชต');

    const msgs = (await this.prisma.message.findMany({ where: { customerId }, orderBy: { timestamp: 'desc' }, take: HISTORY })).reverse();
    if (!msgs.some((m) => m.type === 'INCOMING')) throw new BadRequestException('ยังไม่มีข้อความจากลูกค้าในแชตนี้');
    const imageIds = msgs.filter((m) => m.mediaType === 'IMAGE').map((m) => m.id);
    const slipById = new Map(
      imageIds.length
        ? (await this.prisma.slip.findMany({ where: { id: { in: imageIds } }, select: { id: true, amount: true } })).map((x) => [x.id, x.amount ? Number(x.amount) : null] as const)
        : [],
    );
    const fmt = (ts: bigint) =>
      new Date(Number(ts)).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const conversation = msgs
      .map((m) => {
        const who = m.type === 'INCOMING' ? 'ลูกค้า' : `แอดมิน${m.adminName ? ` (${m.adminName})` : ''}`;
        const text = slipById.has(m.id) ? `[รูปสลิปโอนเงิน${slipById.get(m.id) ? ` ${baht(slipById.get(m.id))} บาท` : ''}]` : renderChatMessage(m);
        return `[${fmt(m.timestamp)}] ${who}: ${text}`;
      })
      .join('\n');

    const [knowledge, catalog, custText] = await Promise.all([this.shadow.knowledgeText(), this.catalogText(), this.customerText(customerId, customer)]);
    const today = new Date().toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const todayIso = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const userContent = `วันนี้: ${today} (${todayIso})\n\n${custText}\n\nบทสนทนา (เก่า → ใหม่, เวลาไทย, ปี พ.ศ.):\n${conversation}\n\nกรอกแบบฟอร์มใบเสนอราคาจากบทสนทนานี้ด้วย propose_quotation`;

    const externalRef = this.newRef();
    const started = Date.now();
    let out: any;
    let usage: any;
    try {
      const anthropic = new Anthropic();
      const res = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 8000,
        system: [
          { type: 'text', text: RULES },
          { type: 'text', text: `${knowledge}\n\n${catalog}`, cache_control: { type: 'ephemeral' } },
        ] as any,
        tools: [PROPOSE_TOOL],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: userContent }],
      });
      usage = res.usage;
      const tool = res.content.find((c) => c.type === 'tool_use') as Anthropic.ToolUseBlock | undefined;
      if (!tool) throw new Error(res.stop_reason === 'max_tokens' ? 'คำตอบ AI ยาวเกินขีดจำกัด' : 'AI ไม่ได้กรอกแบบฟอร์ม');
      out = tool.input;
    } catch (e: any) {
      await this.prisma.aiQuotationDraft.create({
        data: { customerId, adminId: admin.id, adminName: admin.name, externalRef, model: MODEL, latencyMs: Date.now() - started, error: String(e?.message || e).slice(0, 500) },
      });
      this.logger.warn(`AI quotation draft failed for ${customerId}: ${e?.message || e}`);
      throw new BadRequestException(`AI อ่านแชตไม่สำเร็จ: ${e?.message || e}`);
    }

    const { fields, questions, warnings } = this.check(out);
    const summary = typeof out.summary === 'string' ? out.summary.trim().slice(0, 1000) : '';
    const row = await this.prisma.aiQuotationDraft.create({
      data: {
        customerId,
        adminId: admin.id,
        adminName: admin.name,
        externalRef,
        aiFields: fields as any,
        questions: questions as any,
        summary,
        model: MODEL,
        inputTokens: usage?.input_tokens ?? null,
        outputTokens: usage?.output_tokens ?? null,
        cacheReadTokens: usage?.cache_read_input_tokens ?? null,
        cacheWriteTokens: usage?.cache_creation_input_tokens ?? null,
        latencyMs: Date.now() - started,
      },
    });
    return {
      draftId: row.id,
      externalRef,
      summary,
      fields,
      questions,
      warnings,
      chatName: customer.nickname || customer.displayName,
      chatPhone: customer.phoneClean || customer.phoneNumber || null,
    };
  }

  /**
   * Server-side checks on the AI's form — the AI is not trusted: unknown ids are dropped, values
   * are made consistent with the package, and every required field that is still open becomes a
   * question (with the catalog's choices as options) even if the AI did not ask it.
   */
  private check(out: any): { fields: Record<string, AiField>; questions: AiQuestion[]; warnings: string[] } {
    const warnings: string[] = [];
    const raw = (out?.fields && typeof out.fields === 'object' ? out.fields : {}) as Record<string, any>;
    const fields: Record<string, AiField> = {};
    for (const spec of FIELD_SPECS) {
      const f = raw[spec.key];
      const conf: Confidence = ['sure', 'guess', 'unknown'].includes(f?.confidence) ? f.confidence : 'unknown';
      let value = f && f.value !== undefined ? f.value : null;
      if (typeof value === 'string') value = value.trim() || null;
      fields[spec.key] = { value, confidence: value == null ? 'unknown' : conf, evidence: typeof f?.evidence === 'string' ? f.evidence.slice(0, 300) : undefined };
    }
    const unset = (k: string, why?: string) => {
      if (why && fields[k].value != null) warnings.push(why);
      fields[k] = { value: null, confidence: 'unknown', evidence: fields[k].evidence };
    };
    const int = (k: string, min: number, max: number) => {
      const v = fields[k].value;
      if (v == null) return;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < min || n > max) unset(k);
      else fields[k].value = n;
    };

    const pkg = fields.packageId.value ? packageById(String(fields.packageId.value)) : undefined;
    if (fields.packageId.value && !pkg) unset('packageId', `AI เลือกแพ็กเกจ "${fields.packageId.value}" ที่ไม่มีในแคตตาล็อก`);
    int('guests', 1, 5000);
    int('tables', 1, 500);
    int('dishCount', 5, 8);
    int('monks', 1, 99);
    if (fields.monks.value != null && !MONK_OPTIONS.some((o) => o.monks === fields.monks.value)) {
      warnings.push(`ลูกค้าขอพระ ${fields.monks.value} รูป ซึ่งไม่มีในตัวเลือกราคา — เลือกจำนวนที่ใกล้ที่สุดแล้วแจ้งลูกค้า`);
      fields.monks.confidence = 'guess';
    }
    if (fields.monkArrangement.value && !MONK_TRANSPORT_OPTIONS.some((o) => o.id === fields.monkArrangement.value)) unset('monkArrangement');
    if (fields.foodMode.value && !['buffet', 'table'].includes(fields.foodMode.value)) unset('foodMode');
    if (fields.wantVat.value != null && typeof fields.wantVat.value !== 'boolean') unset('wantVat');
    if (fields.eventDate.value && !/^\d{4}-\d{2}-\d{2}$/.test(String(fields.eventDate.value))) unset('eventDate');
    if (fields.phone.value) {
      const digits = String(fields.phone.value).replace(/\D/g, '');
      if (digits.length < 9) unset('phone');
      else fields.phone.value = digits;
    }
    if (fields.taxId.value) {
      const digits = String(fields.taxId.value).replace(/\D/g, '');
      if (digits.length !== 13) {
        warnings.push(`เลขผู้เสียภาษีจากแชต "${fields.taxId.value}" ไม่ครบ 13 หลัก`);
        fields.taxId.confidence = 'guess';
      } else fields.taxId.value = digits;
    }

    // keep the form consistent with the package (same rules as normalizeBookingInput)
    if (pkg) {
      const ok = new Set(applicableAddons(pkg.id).map((a) => a.id));
      const list = Array.isArray(fields.addons.value) ? fields.addons.value : [];
      const kept = list
        .map((a: any) => (typeof a === 'string' ? { id: a } : a))
        .filter((a: any) => a && ok.has(a.id))
        .map((a: any) => ({ id: a.id, qty: Math.max(1, Math.min(10, Math.round(Number(a.qty) || 1))) }));
      if (kept.length < list.length) warnings.push('ตัดออปชั่นเสริมที่แพ็กเกจนี้ไม่มี/รวมอยู่แล้วออก');
      fields.addons = { ...fields.addons, value: kept, confidence: fields.addons.value == null ? 'sure' : fields.addons.confidence };
      if (pkg.kind === 'catering') {
        fields.foodMode = { value: pkg.unit === 'table' ? 'table' : 'buffet', confidence: 'sure' };
        fields.monks = { value: 0, confidence: 'sure' };
        fields.monkArrangement = { value: 'team', confidence: 'sure' };
        if (pkg.unit !== 'guest') fields.dishCount = { value: null, confidence: 'sure' };
        const count = pkg.unit === 'table' ? fields.tables : fields.guests;
        if (typeof count.value === 'number' && pkg.minCount && count.value < pkg.minCount) {
          warnings.push(`${pkg.name} รับขั้นต่ำ ${pkg.minCount} ${pkg.unit === 'table' ? 'โต๊ะ' : 'ท่าน'} แต่ลูกค้าบอก ${count.value}`);
          count.confidence = 'guess';
        }
      } else {
        fields.dishCount = { value: null, confidence: 'sure' };
        if (pkg.kind === 'ceremony') fields.foodMode = { value: 'buffet', confidence: 'sure' };
      }
      const slots = pkg.line === 'merit' ? MERIT_TIME_SLOTS : CATERING_TIME_SLOTS;
      if (fields.timeSlot.value && !slots.includes(fields.timeSlot.value)) unset('timeSlot', `ช่วงเวลา "${fields.timeSlot.value}" ไม่ตรงกับตัวเลือกของแพ็กเกจ`);
    }
    if (fields.province.value && !isServiceProvince(fields.province.value)) {
      warnings.push(`สถานที่จัดงาน จ.${fields.province.value} อยู่นอกพื้นที่บริการ (${SERVICE_AREA_TEXT}) — ออกใบไม่ได้จนกว่าจะยืนยันสถานที่`);
      fields.province.confidence = 'guess';
    }
    if (fields.eventDate.value) {
      const todayIso = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
      if (fields.eventDate.value < todayIso) {
        warnings.push(`วันที่ ${fields.eventDate.value} ผ่านมาแล้ว`);
        fields.eventDate.confidence = 'guess';
      }
    }

    // questions: the AI's (cleaned) first, then every required field still open
    const questions: AiQuestion[] = [];
    const asked = new Set<string>();
    for (const q of Array.isArray(out?.questions) ? out.questions : []) {
      if (!q || !fields[q.field] || typeof q.question !== 'string' || asked.has(q.field)) continue;
      let options = (Array.isArray(q.options) ? q.options : [])
        .filter((o: any) => o && typeof o.label === 'string' && o.value !== undefined)
        .map((o: any) => ({ label: o.label.slice(0, 120), value: o.value }));
      if (q.field === 'packageId') options = options.filter((o: any) => packageById(String(o.value)));
      if (q.field === 'monks') options = options.filter((o: any) => MONK_OPTIONS.some((m) => m.monks === Number(o.value)));
      questions.push({ field: q.field, question: q.question.slice(0, 300), options: options.slice(0, 8) });
      asked.add(q.field);
    }
    const linePackages = (line?: string) => BOOKING_PACKAGES.filter((p) => !line || p.line === line).map((p) => ({ label: p.name, value: p.id }));
    const need = (k: string, question: string, options: { label: string; value: any }[] = []) => {
      if (asked.has(k) || (fields[k].value != null && fields[k].value !== '')) return;
      questions.push({ field: k, question, options });
      asked.add(k);
    };
    need('packageId', 'ลูกค้าต้องการแพ็กเกจไหน?', linePackages());
    if (pkg?.kind === 'full') {
      need('foodMode', 'เลี้ยงแขกแบบไหน?', [
        { label: 'บุฟเฟต์', value: 'buffet' },
        { label: 'โต๊ะจีน', value: 'table' },
      ]);
      if (fields.foodMode.value === 'table') need('tables', 'จำนวนโต๊ะจีนกี่โต๊ะ?', [8, 10, 15, 20].map((n) => ({ label: `${n} โต๊ะ`, value: n })));
      else need('guests', 'จำนวนแขกกี่ท่าน?', [20, 30, 40, 50].map((n) => ({ label: `${n} ท่าน`, value: n })));
    }
    if (pkg?.kind === 'catering') {
      if (pkg.unit === 'table') need('tables', `จำนวนโต๊ะจีนกี่โต๊ะ? (ขั้นต่ำ ${pkg.minCount})`, [10, 15, 20, 30].map((n) => ({ label: `${n} โต๊ะ`, value: n })));
      else {
        need('guests', `จำนวนแขกกี่ท่าน? (ขั้นต่ำ ${pkg.minCount})`, [40, 50, 80, 100].map((n) => ({ label: `${n} ท่าน`, value: n })));
        need('dishCount', 'บุฟเฟต์กี่อย่าง?', [5, 6, 7, 8].map((n) => ({ label: `${n} อย่าง`, value: n })));
      }
    }
    if (!pkg || pkg.line === 'merit') {
      need('monks', 'นิมนต์พระกี่รูป?', MONK_OPTIONS.map((o) => ({ label: `${o.monks} รูป`, value: o.monks })));
      need('monkArrangement', 'ใครนิมนต์และรับ-ส่งพระ?', MONK_TRANSPORT_OPTIONS.map((o) => ({ label: o.label, value: o.id })));
    }
    need('eventDate', 'จัดงานวันที่เท่าไร?');
    need('timeSlot', 'ช่วงเวลาไหน?', (pkg && pkg.line !== 'merit' ? CATERING_TIME_SLOTS : MERIT_TIME_SLOTS).map((t) => ({ label: t, value: t })));
    need('occasion', 'เป็นงานอะไร?', (pkg && pkg.line !== 'merit' ? CATERING_OCCASIONS : MERIT_OCCASIONS).map((t) => ({ label: t, value: t })));
    need('province', 'จัดงานที่ไหน (ตำบล/อำเภอ/จังหวัด)?');
    need('phone', 'เบอร์โทรลูกค้า?');
    return { fields, questions, warnings };
  }

  /** Build the quotation the admin confirmed — priced and itemised exactly like a web booking. */
  async create(draftId: string, dto: AiQuotationCreateDto, admin: { id?: string; name?: string }) {
    const draft = await this.prisma.aiQuotationDraft.findUnique({ where: { id: draftId } });
    if (!draft || draft.error) throw new NotFoundException('ไม่พบร่างใบเสนอราคา กรุณาให้ AI อ่านแชตใหม่');
    const customer = await this.prisma.customer.findUnique({ where: { id: draft.customerId } });
    if (!customer) throw new NotFoundException('ไม่พบลูกค้าในแชต');

    const phone = dto.phone.replace(/\D/g, '');
    if (phone.length < 9) throw new BadRequestException('กรุณากรอกเบอร์โทรให้ถูกต้อง');
    if (!dto.customerName?.trim()) throw new BadRequestException('กรุณากรอกชื่อลูกค้า');
    if (!dto.eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(dto.eventDate)) throw new BadRequestException('กรุณาเลือกวันที่จัดงาน');
    if (!dto.timeSlot?.trim()) throw new BadRequestException('กรุณาเลือกช่วงเวลา');
    if (!dto.occasion?.trim()) throw new BadRequestException('กรุณาระบุประเภทงาน');
    if (!dto.tambon || !dto.province) throw new BadRequestException('กรุณาเลือกตำบล/อำเภอ/จังหวัดของสถานที่จัดงาน');
    if (!isServiceProvince(dto.province)) throw new BadRequestException(`สถานที่จัดงานอยู่นอกพื้นที่บริการ (${SERVICE_AREA_TEXT})`);

    // same numbers as the form showed (throws the booking page's message on a bad order)
    const est = await this.bookings.estimate(dto);
    const travelFee = travelFeeFor(dto.amphoe, await this.bookings.getTravelFees());
    const travelArea = travelFee > 0 ? travelAreaLabel(dto.amphoe, dto.province) : null;
    const input = normalizeBookingInput({
      packageId: dto.packageId,
      foodMode: dto.foodMode,
      guests: dto.guests,
      tables: dto.tables,
      monks: dto.monks,
      dishCount: dto.dishCount ?? null,
      selfInvite: dto.selfInvite,
      selfTransport: dto.selfTransport,
      addons: dto.addons,
      addonQty: dto.addonQty ?? null,
      travelFee,
      travelArea: travelArea || undefined,
    });

    const chatName = customer.nickname || customer.displayName;
    const channel = channelLabel(customer.channel, customer.channelType);
    const venue = { venue: dto.venue || null, tambon: dto.tambon, amphoe: dto.amphoe || null, province: dto.province, zip: dto.zip || null };
    const depositManual = typeof dto.depositAmount === 'number';
    const notes = [
      `ออกโดย AI จากแชต · ตรวจและยืนยันโดย ${admin.name || '-'} · ${draft.externalRef}`,
      draft.summary ? `สรุปจาก AI: ${draft.summary}` : '',
      dto.note?.trim() ? `หมายเหตุ: ${dto.note.trim()}` : '',
      `ราคาประเมิน ${est.total.toLocaleString('th-TH')} บาท`,
      `สถานที่จัดงาน: ${bookingAddress(venue) || '-'}${dto.floor ? ` · ${dto.floor}` : ''}`,
      travelFee ? `ค่าเดินทาง: ${travelArea || '-'} ${travelFee.toLocaleString('th-TH')} บาท (รวมในราคาประเมินแล้ว)` : '',
      typeof dto.wantVat === 'boolean' ? (dto.wantVat ? 'ลูกค้าต้องการใบกำกับภาษี (VAT 7%)' : 'ลูกค้าไม่รับ VAT') : '',
      `มัดจำ: ${est.depositAmount.toLocaleString('th-TH')} บาท (${depositManual ? 'แอดมินระบุเอง' : 'ตามกติกาค่าอาหาร'})`,
      dto.billingName ? `ผู้ติดต่อ: ${dto.customerName} ${phone}` : '',
      `ช่องทาง: ${channel} · ลูกค้าแชต: ${chatName} (${customer.id})${admin.name ? ` · เซลล์: ${admin.name}` : ''}`,
    ].filter(Boolean);

    const payload = await this.bookings.buildQuotationPayload({
      ...input,
      ...venue,
      externalRef: draft.externalRef,
      internalNotes: notes,
      occasion: dto.occasion.trim(),
      eventDate: dto.eventDate,
      timeSlot: dto.timeSlot.trim(),
      floor: dto.floor || null,
      customerName: dto.customerName.trim(),
      phone,
      customerAddress: dto.billingAddress?.trim() || null,
      billingName: dto.billingName?.trim() || null,
      taxId: dto.taxId ? dto.taxId.replace(/\D/g, '') : null,
      wantVat: typeof dto.wantVat === 'boolean' ? dto.wantVat : null,
      depositAmount: depositManual ? dto.depositAmount : null,
      depositManual,
      customerId: customer.id,
      channel,
      chatCustomerName: chatName,
      salesId: admin.id || null,
      salesName: admin.name || null,
    });
    const res = await this.flowAccount.createQuotation(payload);
    const docNo: string = res.data.docNo;
    // flowaccount-app sends grandTotal as a decimal string ("21990.00")
    const total = res.data.grandTotal != null ? Number(res.data.grandTotal) : NaN;
    const grandTotal = Number.isFinite(total) ? total : null;
    await this.prisma.aiQuotationDraft.update({
      where: { id: draftId },
      data: { finalInput: dto as any, docNo, grandTotal, confirmedAt: new Date() },
    });
    await this.quotations.refreshOne(docNo).catch(() => null);
    return {
      docNo,
      editUrl: `${this.flowAccount.appUrl}/quotations/${encodeURIComponent(docNo)}/edit`,
      publicUrl: (res.data.publicUrl as string) || null,
      grandTotal: grandTotal ?? est.grandTotal,
      reused: !!res.reused,
      warnings: (res.warnings || []) as string[],
    };
  }
}
