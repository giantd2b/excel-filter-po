import { BadGatewayException, BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import { PrismaService } from '../../common/providers/prisma.service';
import { InboxGateway } from '../inbox-gateway/inbox-gateway.gateway';

const SCHEDULE_API = 'https://iris-job.vercel.app/api/external/schedule';
const CAPACITY_KEY = 'job_schedule_capacity';
const CACHE_TTL = 2 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BUSY_RATIO = 0.7;
const NO_TYPE = 'ไม่ระบุ';
const WEEKDAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

/** Daily job ceiling. null = no limit; overrides are per Bangkok date. */
export interface JobCapacity {
  maxPerDay: number | null;
  perType: Record<string, number>;
  overrides: Record<string, { max?: number | null; closed?: boolean; note?: string }>;
}

/** free < 70% · busy ≥ 70% · full ≥ max · closed by override · open = no ceiling set */
export type DayStatus = 'free' | 'busy' | 'full' | 'closed' | 'open';

/** food style (iris-job foodType) inside a job type or a day */
export interface ScheduleFoodRow {
  foodType: string;
  count: number;
  revenue: number;
  guest: number;
}

export interface ScheduleTypeRow {
  type: string;
  count: number;
  revenue: number;
  guest: number;
  monk: number;
  max: number | null;
  remaining: number | null;
  foods: ScheduleFoodRow[];
}

export interface ScheduleDay {
  date: string;
  weekday: string;
  total: number;
  revenue: number;
  guest: number;
  monk: number;
  max: number | null;
  remaining: number | null;
  status: DayStatus;
  note: string | null;
  byType: ScheduleTypeRow[];
  byFood: ScheduleFoodRow[];
}

export interface ScheduleJob {
  jobNo: string | null;
  job: string | null;
  date: string;
  eventTime: string | null;
  type: string | null;
  foodType: string | null;
  city: string | null;
  location: string | null;
  revenue: number | null;
  guest: number | null;
  monk: number | null;
}

interface RawSchedule {
  days: { date: string; type: string | null; foodType?: string | null; count: number; revenue: number; guest: number; monk: number }[];
  jobs?: ScheduleJob[];
}

const EMPTY: JobCapacity = { maxPerDay: null, perType: {}, overrides: {} };

/** Positive integer or null */
const limit = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) || n < 0 ? null : Math.floor(n);
};

/**
 * "คิวงาน" — per-day job load from iris-job vs. a configurable daily ceiling,
 * so admins can tell a customer whether a date is still open.
 */
@Injectable()
export class JobScheduleService {
  private readonly logger = new Logger(JobScheduleService.name);
  private readonly cache = new Map<string, { at: number; data: RawSchedule }>();
  private pendingDates = new Set<string>();
  private notifyTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: InboxGateway,
  ) {}

  /**
   * Drop cached ranges and tell open คิวงาน screens to reload — called on every
   * iris-job webhook (and capacity save) so the queue is live. Bursts (bulk edits,
   * the outbox catching up) coalesce into one `job-schedule:changed` per 2 s.
   */
  invalidate(date?: string | null) {
    this.cache.clear();
    if (date && DAY.test(date)) this.pendingDates.add(date);
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const dates = [...this.pendingDates];
      this.pendingDates.clear();
      this.gateway?.server?.to('all').emit('job-schedule:changed', { dates, at: Date.now() });
    }, 2000);
  }

  private async fetchRange(from: string, to: string, detail = false): Promise<RawSchedule> {
    const key = `${from}|${to}|${detail ? 1 : 0}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data;

    const apiKey = process.env.IRIS_JOBS_API_KEY;
    if (!apiKey) throw new BadGatewayException('IRIS_JOBS_API_KEY not configured');
    try {
      const res = await axios.get(SCHEDULE_API, {
        params: { from, to, ...(detail ? { detail: 1 } : {}) },
        headers: { 'X-API-Key': apiKey },
        timeout: 10000,
      });
      const data: RawSchedule = { days: res.data?.days || [], jobs: res.data?.jobs };
      if (this.cache.size > 200) this.cache.clear();
      this.cache.set(key, { at: Date.now(), data });
      return data;
    } catch (e: any) {
      this.logger.warn(`iris-job schedule ${from}..${to} failed: ${e?.response?.status || ''} ${e?.message || e}`);
      throw new BadGatewayException('ดึงตารางงานจาก iris-job ไม่สำเร็จ');
    }
  }

  async getCapacity(): Promise<JobCapacity> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: CAPACITY_KEY } });
    if (!row) return { ...EMPTY };
    try {
      const v = JSON.parse(row.value);
      return { maxPerDay: limit(v.maxPerDay), perType: v.perType || {}, overrides: v.overrides || {} };
    } catch {
      return { ...EMPTY };
    }
  }

  async saveCapacity(input: Partial<JobCapacity>): Promise<JobCapacity> {
    const perType: Record<string, number> = {};
    for (const [t, v] of Object.entries(input.perType || {})) {
      const n = limit(v);
      if (t.trim() && n !== null) perType[t.trim()] = n;
    }
    const overrides: JobCapacity['overrides'] = {};
    for (const [d, o] of Object.entries(input.overrides || {})) {
      if (!DAY.test(d) || !o) continue;
      const max = limit(o.max);
      const note = typeof o.note === 'string' ? o.note.trim().slice(0, 200) : '';
      if (!o.closed && max === null && !note) continue;
      overrides[d] = { ...(o.closed ? { closed: true } : {}), ...(max !== null ? { max } : {}), ...(note ? { note } : {}) };
    }
    const value: JobCapacity = { maxPerDay: limit(input.maxPerDay), perType, overrides };
    await this.prisma.systemSetting.upsert({
      where: { key: CAPACITY_KEY },
      create: { key: CAPACITY_KEY, value: JSON.stringify(value) },
      update: { value: JSON.stringify(value) },
    });
    return value;
  }

  private checkRange(from: string, to: string, maxDays: number) {
    if (!DAY.test(from || '') || !DAY.test(to || '') || from > to) {
      throw new BadRequestException('from / to ต้องเป็น YYYY-MM-DD');
    }
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > maxDays) {
      throw new BadRequestException(`ช่วงวันที่ยาวเกิน ${maxDays} วัน`);
    }
  }

  /** Every day of [from, to] with its job load, ceiling and status */
  async report(from: string, to: string) {
    this.checkRange(from, to, 400);
    const [raw, cap] = await Promise.all([this.fetchRange(from, to), this.getCapacity()]);

    const byDate = new Map<string, RawSchedule['days']>();
    const types = new Set<string>(Object.keys(cap.perType));
    for (const r of raw.days) {
      const t = r.type || NO_TYPE;
      types.add(t);
      byDate.set(r.date, [...(byDate.get(r.date) || []), { ...r, type: t }]);
    }

    const days: ScheduleDay[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10);
      const rows = byDate.get(date) || [];
      const ov = cap.overrides[date];
      const max = ov?.max ?? cap.maxPerDay;
      const total = rows.reduce((a, r) => a + r.count, 0);
      // rows arrive per (type, foodType) — merge into types with their food styles inside
      const typeMap = new Map<string, ScheduleTypeRow>();
      const foodMap = new Map<string, ScheduleFoodRow>();
      for (const r of rows) {
        const type = r.type as string;
        const food = r.foodType || NO_TYPE;
        const revenue = Number(r.revenue) || 0;
        const tmax = cap.perType[type] ?? null;
        const row = typeMap.get(type) || { type, count: 0, revenue: 0, guest: 0, monk: 0, max: tmax, remaining: tmax, foods: [] };
        row.count += r.count;
        row.revenue += revenue;
        row.guest += r.guest;
        row.monk += r.monk;
        row.remaining = tmax === null ? null : Math.max(0, tmax - row.count);
        row.foods.push({ foodType: food, count: r.count, revenue, guest: r.guest });
        typeMap.set(type, row);
        const f = foodMap.get(food) || { foodType: food, count: 0, revenue: 0, guest: 0 };
        f.count += r.count;
        f.revenue += revenue;
        f.guest += r.guest;
        foodMap.set(food, f);
      }
      // per-type ceilings with no jobs yet still show their room
      for (const [type, tmax] of Object.entries(cap.perType)) {
        if (!typeMap.has(type)) typeMap.set(type, { type, count: 0, revenue: 0, guest: 0, monk: 0, max: tmax, remaining: tmax, foods: [] });
      }
      const byCount = <T extends { count: number }>(key: (x: T) => string) => (a: T, b: T) =>
        b.count - a.count || key(a).localeCompare(key(b), 'th');
      const byType = [...typeMap.values()].sort(byCount<ScheduleTypeRow>((x) => x.type));
      for (const t of byType) t.foods.sort(byCount<ScheduleFoodRow>((x) => x.foodType));
      const byFood = [...foodMap.values()].sort(byCount<ScheduleFoodRow>((x) => x.foodType));

      let status: DayStatus;
      if (ov?.closed) status = 'closed';
      else if (max === null) status = 'open';
      else if (total >= max) status = 'full';
      else if (total >= max * BUSY_RATIO) status = 'busy';
      else status = 'free';

      days.push({
        date,
        weekday: WEEKDAYS[new Date(t).getUTCDay()],
        total,
        revenue: byType.reduce((a, b) => a + b.revenue, 0),
        guest: byType.reduce((a, b) => a + b.guest, 0),
        monk: byType.reduce((a, b) => a + b.monk, 0),
        max: ov?.closed ? 0 : max,
        remaining: ov?.closed ? 0 : max === null ? null : Math.max(0, max - total),
        status,
        note: ov?.note || null,
        byType,
        byFood,
      });
    }

    return {
      from,
      to,
      capacity: cap,
      types: [...types].sort((a, b) => a.localeCompare(b, 'th')),
      totals: {
        jobs: days.reduce((a, d) => a + d.total, 0),
        revenue: days.reduce((a, d) => a + d.revenue, 0),
        freeDays: days.filter((d) => d.status === 'free' || d.status === 'open').length,
        fullDays: days.filter((d) => d.status === 'full' || d.status === 'closed').length,
      },
      days,
    };
  }

  /** Job list of one day (drill-down) */
  async day(date: string) {
    this.checkRange(date, date, 0);
    const [{ days: [summary] }, raw] = await Promise.all([this.report(date, date), this.fetchRange(date, date, true)]);
    return { ...summary, jobs: raw.jobs || [] };
  }

  /**
   * Customer-facing shape for a future public "เช็คคิว" page: status only —
   * no counts, no values. Not exposed publicly yet.
   */
  async availability(from: string, to: string) {
    const { days } = await this.report(from, to);
    return days.map((d) => ({ date: d.date, status: d.status === 'open' ? 'free' : d.status }));
  }
}
