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

/** 7 slots, Sunday first (JS getUTCDay order); null = fall back to the plain default */
export type WeekRow = (number | null)[];

/**
 * Allotment, hotel-style. For a date, a package (iris-job job type) gets the
 * first of: that date's override → its weekday default → the plain default.
 * Total per day works the same way; with no total set anywhere, the day's
 * ceiling is the sum of its package allotments. null = no limit.
 */
export interface JobCapacity {
  maxPerDay: number | null;
  perType: Record<string, number>;
  weekly: { total: WeekRow; perType: Record<string, WeekRow> };
  overrides: Record<
    string,
    { max?: number | null; closed?: boolean; note?: string; perType?: Record<string, number> }
  >;
}

/** The allotment that applies on one date */
export function resolveAllotment(cap: JobCapacity, date: string) {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const ov = cap.overrides[date];
  const types = new Set([
    ...Object.keys(cap.perType),
    ...Object.keys(cap.weekly.perType),
    ...Object.keys(ov?.perType || {}),
  ]);
  const perType: Record<string, number> = {};
  for (const t of types) {
    const v = ov?.perType?.[t] ?? cap.weekly.perType[t]?.[dow] ?? cap.perType[t] ?? null;
    if (v !== null && v !== undefined) perType[t] = v;
  }
  const explicit = ov?.max ?? cap.weekly.total[dow] ?? cap.maxPerDay ?? null;
  const sum = Object.values(perType).reduce((a, b) => a + b, 0);
  return {
    closed: !!ov?.closed,
    note: ov?.note || null,
    max: explicit ?? (Object.keys(perType).length ? sum : null),
    perType,
  };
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

const emptyWeek = (): WeekRow => [null, null, null, null, null, null, null];
const EMPTY = (): JobCapacity => ({ maxPerDay: null, perType: {}, weekly: { total: emptyWeek(), perType: {} }, overrides: {} });

/** Positive integer or null */
const limit = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) || n < 0 ? null : Math.min(999, Math.floor(n));
};
const weekRow = (v: unknown): WeekRow => {
  const arr = Array.isArray(v) ? v : [];
  return Array.from({ length: 7 }, (_, i) => limit(arr[i]));
};
/** { type: n } with blanks dropped */
const typeCounts = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [t, n] of Object.entries((v && typeof v === 'object' ? v : {}) as Record<string, unknown>)) {
    const x = limit(n);
    if (t.trim() && x !== null) out[t.trim().slice(0, 100)] = x;
  }
  return out;
};

/** Validates and normalises a stored or submitted capacity (older shapes have no `weekly`) */
function normaliseCapacity(v: any): JobCapacity {
  const weeklyPerType: Record<string, WeekRow> = {};
  for (const [t, row] of Object.entries((v?.weekly?.perType || {}) as Record<string, unknown>)) {
    const r = weekRow(row);
    if (t.trim() && r.some((x) => x !== null)) weeklyPerType[t.trim().slice(0, 100)] = r;
  }
  const overrides: JobCapacity['overrides'] = {};
  for (const [d, o] of Object.entries((v?.overrides || {}) as Record<string, any>)) {
    if (!DAY.test(d) || !o) continue;
    const max = limit(o.max);
    const note = typeof o.note === 'string' ? o.note.trim().slice(0, 200) : '';
    const perType = typeCounts(o.perType);
    if (!o.closed && max === null && !note && !Object.keys(perType).length) continue;
    overrides[d] = {
      ...(o.closed ? { closed: true } : {}),
      ...(max !== null ? { max } : {}),
      ...(note ? { note } : {}),
      ...(Object.keys(perType).length ? { perType } : {}),
    };
  }
  return {
    maxPerDay: limit(v?.maxPerDay),
    perType: typeCounts(v?.perType),
    weekly: { total: weekRow(v?.weekly?.total), perType: weeklyPerType },
    overrides,
  };
}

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
    if (!row) return EMPTY();
    try {
      return normaliseCapacity(JSON.parse(row.value));
    } catch {
      return EMPTY();
    }
  }

  async saveCapacity(input: Partial<JobCapacity>): Promise<JobCapacity> {
    const value = normaliseCapacity(input);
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
    const types = new Set<string>([...Object.keys(cap.perType), ...Object.keys(cap.weekly.perType)]);
    for (const o of Object.values(cap.overrides)) for (const t of Object.keys(o.perType || {})) types.add(t);
    for (const r of raw.days) {
      const t = r.type || NO_TYPE;
      types.add(t);
      byDate.set(r.date, [...(byDate.get(r.date) || []), { ...r, type: t }]);
    }

    const days: ScheduleDay[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10);
      const rows = byDate.get(date) || [];
      const allot = resolveAllotment(cap, date);
      const max = allot.max;
      const total = rows.reduce((a, r) => a + r.count, 0);
      // rows arrive per (type, foodType) — merge into types with their food styles inside
      const typeMap = new Map<string, ScheduleTypeRow>();
      const foodMap = new Map<string, ScheduleFoodRow>();
      for (const r of rows) {
        const type = r.type as string;
        const food = r.foodType || NO_TYPE;
        const revenue = Number(r.revenue) || 0;
        const tmax = allot.closed ? 0 : allot.perType[type] ?? null;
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
      // packages with an allotment but no jobs yet still show their room
      for (const [type, a] of Object.entries(allot.perType)) {
        const tmax = allot.closed ? 0 : a;
        if (!typeMap.has(type)) typeMap.set(type, { type, count: 0, revenue: 0, guest: 0, monk: 0, max: tmax, remaining: tmax, foods: [] });
      }
      const byCount = <T extends { count: number }>(key: (x: T) => string) => (a: T, b: T) =>
        b.count - a.count || key(a).localeCompare(key(b), 'th');
      const byType = [...typeMap.values()].sort(byCount<ScheduleTypeRow>((x) => x.type));
      for (const t of byType) t.foods.sort(byCount<ScheduleFoodRow>((x) => x.foodType));
      const byFood = [...foodMap.values()].sort(byCount<ScheduleFoodRow>((x) => x.foodType));

      let status: DayStatus;
      if (allot.closed) status = 'closed';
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
        max: allot.closed ? 0 : max,
        remaining: allot.closed ? 0 : max === null ? null : Math.max(0, max - total),
        status,
        note: allot.note,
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
