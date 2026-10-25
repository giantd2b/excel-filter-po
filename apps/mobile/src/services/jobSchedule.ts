import api from './api';

// ─── คิวงาน (per-day job load from iris-job vs. the daily ceiling) ─────────
// Mirrors dashboard/src/lib/api-service.ts. revenue fields come back for admins only.

export type JobDayStatus = 'free' | 'busy' | 'full' | 'closed' | 'open';
export interface JobScheduleTypeRow {
  type: string;
  count: number;
  revenue?: number;
  guest: number;
  monk: number;
  max: number | null;
  remaining: number | null;
  foods: JobScheduleFoodRow[];
}
/** food style (iris-job foodType) */
export interface JobScheduleFoodRow {
  foodType: string;
  count: number;
  revenue?: number;
  guest: number;
}
export interface JobScheduleDay {
  date: string;
  weekday: string;
  total: number;
  revenue?: number;
  guest: number;
  monk: number;
  max: number | null;
  remaining: number | null;
  status: JobDayStatus;
  note: string | null;
  byType: JobScheduleTypeRow[];
  byFood: JobScheduleFoodRow[];
}
export interface JobScheduleReport {
  from: string;
  to: string;
  capacity: { maxPerDay: number | null; perType: Record<string, number>; overrides: Record<string, unknown> };
  types: string[];
  totals: { jobs: number; revenue?: number; freeDays: number; fullDays: number };
  days: JobScheduleDay[];
}
export interface JobScheduleJob {
  jobNo: string | null;
  job: string | null;
  date: string;
  eventTime: string | null;
  type: string | null;
  foodType: string | null;
  city: string | null;
  location: string | null;
  revenue?: number | null;
  guest: number | null;
  monk: number | null;
}

/** from / to are Bangkok dates (YYYY-MM-DD, inclusive) */
export async function getJobSchedule(from: string, to: string): Promise<JobScheduleReport> {
  const { data } = await api.get('/job-schedule', { params: { from, to } });
  return data;
}
export async function getJobScheduleDay(date: string): Promise<JobScheduleDay & { jobs: JobScheduleJob[] }> {
  const { data } = await api.get(`/job-schedule/day/${date}`);
  return data;
}
export async function askJobSchedule(question: string): Promise<{ answer: string; days: JobScheduleDay[] }> {
  const { data } = await api.post('/job-schedule/ask', { question }, { timeout: 60000 });
  return data;
}
