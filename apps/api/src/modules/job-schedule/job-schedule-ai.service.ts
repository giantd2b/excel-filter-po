import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { JobScheduleService, ScheduleDay } from './job-schedule.service';

const MODEL = process.env.JOB_SCHEDULE_AI_MODEL || 'claude-sonnet-5-5';
const MAX_ROUNDS = 5;
const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const STATUS_TH: Record<string, string> = { free: 'ว่าง', busy: 'ใกล้เต็ม', full: 'เต็ม', closed: 'ปิดรับ', open: 'ไม่ได้ตั้งเพดาน' };

const GET_SCHEDULE: Anthropic.Tool = {
  name: 'get_schedule',
  description:
    'ดึงคิวงานรายวันจากระบบตารางงาน (iris-job) ช่วง from..to (รวมทั้งสองวัน, ปี ค.ศ. YYYY-MM-DD, ไม่เกิน 400 วัน). ' +
    'คืนแต่ละวัน: จำนวนงาน/เพดาน/ที่เหลือ/สถานะ และแยกตามประเภทงาน (จำนวน, แขก, พระ, มูลค่าถ้ามีสิทธิ์, รูปแบบอาหารในวงเล็บปีกกา). ' +
    'วันที่ไม่ได้อยู่ในผลลัพธ์ = ไม่มีงาน.',
  input_schema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'YYYY-MM-DD' },
      to: { type: 'string', description: 'YYYY-MM-DD' },
    },
    required: ['from', 'to'],
  },
};

const baht = (n: number) => `฿${Math.round(n).toLocaleString('en-US')}`;

/** Compact one-line-per-day text — cheaper for the model than JSON */
function describeDays(days: ScheduleDay[], withRevenue: boolean) {
  const lines = days
    .filter((d) => d.total > 0 || d.status !== 'open' || d.note)
    .map((d) => {
      const cap = d.max === null ? `${d.total} งาน` : `${d.total}/${d.max} งาน เหลือ ${d.remaining}`;
      const types = d.byType
        .map((t) => {
          const parts = [`${t.count}${t.max !== null ? `/${t.max}` : ''}`];
          if (t.guest) parts.push(`แขก ${t.guest}`);
          if (t.monk) parts.push(`พระ ${t.monk}`);
          if (withRevenue && t.revenue) parts.push(baht(t.revenue));
          const foods = t.foods.length ? ` {อาหาร: ${t.foods.map((f) => `${f.foodType} ${f.count}`).join(', ')}}` : '';
          return `${t.type} ${parts.join(' ')}${foods}`;
        })
        .join('; ');
      const rev = withRevenue && d.revenue ? ` มูลค่า ${baht(d.revenue)}` : '';
      return `${d.date} (${d.weekday}) [${STATUS_TH[d.status]}] ${cap}${rev}${types ? ` — ${types}` : ''}${d.note ? ` หมายเหตุ: ${d.note}` : ''}`;
    });
  return lines.length ? lines.join('\n') : '(ไม่มีงานในช่วงนี้)';
}

/** ผู้ช่วยคิวงาน — answers admins' plain-Thai questions about the job queue */
@Injectable()
export class JobScheduleAiService {
  private readonly logger = new Logger(JobScheduleAiService.name);

  constructor(
    private readonly schedule: JobScheduleService,
    private readonly aiUsage: AiUsageService,
  ) {}

  async ask(question: string, withRevenue: boolean) {
    const q = String(question || '').trim();
    if (!q) throw new BadRequestException('กรุณาพิมพ์คำถาม');
    if (q.length > 1000) throw new BadRequestException('คำถามยาวเกินไป');

    const now = new Date(Date.now() + 7 * 3600 * 1000);
    const todayIso = now.toISOString().slice(0, 10);
    const weekday = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'][now.getUTCDay()];
    const todayTh = `วัน${weekday}ที่ ${now.getUTCDate()} ${THAI_MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear() + 543}`;
    const cap = await this.schedule.getCapacity();
    const capText = [
      `เพดานรวมต่อวัน: ${cap.maxPerDay ?? 'ยังไม่ได้ตั้ง'}`,
      Object.keys(cap.perType).length
        ? `เพดานตามประเภท: ${Object.entries(cap.perType).map(([t, n]) => `${t} ${n}`).join(', ')}`
        : '',
    ].filter(Boolean).join('\n');

    const system = `คุณคือผู้ช่วยคิวงานของ IRIS (รับจัดงานบุญ/พิธีสงฆ์ บุฟเฟต์ โต๊ะจีน จัดเลี้ยง) ช่วยแอดมินตัดสินใจรับคิวลูกค้า
วันนี้: ${todayTh} (${todayIso}) เวลาไทย
${capText}

กติกา:
- ใช้ get_schedule ดึงข้อมูลจริงก่อนตอบทุกครั้ง ห้ามเดาตัวเลข ถ้าคำถามกว้าง ดึงช่วงที่ครอบคลุม (เช่น "เดือนหน้า" = ทั้งเดือน)
- ตีความวันแบบไทย: "เสาร์นี้/เสาร์หน้า", "สิ้นเดือน", ปี พ.ศ. → ค.ศ. (ลบ 543); ถ้ากำกวมให้บอกว่าตีความเป็นวันไหน
- ตอบภาษาไทย สั้น กระชับ เป็นข้อ ๆ ได้ ระบุวันที่แบบไทย (เช่น ส. 15 พ.ย.) พร้อมจำนวนงาน/เพดาน/ที่เหลือ
- สถานะ: ว่าง / ใกล้เต็ม (≥70% ของเพดาน) / เต็ม / ปิดรับ; ถ้ายังไม่ได้ตั้งเพดาน ให้บอกจำนวนงานแล้วให้แอดมินตัดสินใจเอง
- ประเภทงานที่มีเพดานแยก ให้ดูที่เหลือของประเภทนั้นด้วย
${withRevenue ? '- ตอบมูลค่างานได้เมื่อถูกถาม (บาท)' : '- ผู้ถามไม่มีสิทธิ์ดูมูลค่างาน ถ้าถูกถามให้บอกว่าต้องเป็นแอดมิน'}
- ไม่มีข้อมูลชื่อลูกค้าหรือรายละเอียดงานรายตัวในเครื่องมือนี้`;

    const anthropic = new Anthropic();
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: q }];
    const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const referenced = new Map<string, ScheduleDay>();
    const started = Date.now();

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const res = await anthropic.messages.create({
          model: MODEL,
          max_tokens: 2000,
          system,
          tools: [GET_SCHEDULE],
          messages,
        });
        const u: any = res.usage || {};
        usage.input_tokens += u.input_tokens || 0;
        usage.output_tokens += u.output_tokens || 0;
        usage.cache_read_input_tokens += u.cache_read_input_tokens || 0;
        usage.cache_creation_input_tokens += u.cache_creation_input_tokens || 0;

        const calls = res.content.filter((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !calls.length) {
          const answer = res.content
            .filter((c): c is Anthropic.TextBlock => c.type === 'text')
            .map((c) => c.text)
            .join('\n')
            .trim();
          this.aiUsage.record('schedule', MODEL, usage, Date.now() - started);
          // chips: fetched days the answer mentions ("15 พ.ย." or ISO date)
          // digit boundary so "5 พ.ย." doesn't match inside "15 พ.ย."
          const mentions = (d: ScheduleDay) =>
            answer.includes(d.date) ||
            new RegExp(`(^|[^0-9])${Number(d.date.slice(8))} ${THAI_MONTHS[Number(d.date.slice(5, 7)) - 1].replace(/\./g, '\\.')}`).test(answer);
          const days = [...referenced.values()].filter(mentions).sort((a, b) => a.date.localeCompare(b.date));
          return { answer: answer || 'ไม่ได้คำตอบจาก AI', days: days.slice(0, 14), model: MODEL };
        }

        messages.push({ role: 'assistant', content: res.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const call of calls) {
          const { from, to } = (call.input || {}) as { from?: string; to?: string };
          try {
            const r = await this.schedule.report(String(from), String(to));
            for (const d of r.days) if (d.total > 0 || d.status !== 'open') referenced.set(d.date, d);
            results.push({ type: 'tool_result', tool_use_id: call.id, content: describeDays(r.days, withRevenue) });
          } catch (e: any) {
            results.push({ type: 'tool_result', tool_use_id: call.id, content: `ผิดพลาด: ${e?.message || e}`, is_error: true });
          }
        }
        messages.push({ role: 'user', content: results });
      }
      throw new Error('AI ใช้เครื่องมือเกินจำนวนรอบ');
    } catch (e: any) {
      this.aiUsage.record('schedule', MODEL, usage, Date.now() - started, e?.message || String(e));
      this.logger.warn(`job schedule ask failed: ${e?.message || e}`);
      throw new BadRequestException(`ผู้ช่วยคิวงานตอบไม่สำเร็จ: ${e?.message || e}`);
    }
  }
}
