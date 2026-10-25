import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/providers/prisma.service';

/** USD per 1M tokens (Anthropic first-party list prices). Unknown models fall back to Sonnet pricing. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};
const priceOf = (model: string) => PRICES[model.replace(/-\d{8}$/, '')] || PRICES['claude-sonnet-5-5'];

/** the features shown on the AI cost page, in display order */
export const AI_FEATURES = [
  { key: 'quotation', label: 'AI ใบเสนอราคา' },
  { key: 'shadow', label: 'AI ทดสอบ (แชตจริง)' },
  { key: 'shadow_replay', label: 'AI ทดสอบ (รันซ้ำ)' },
  { key: 'slip', label: 'ตรวจสลิป' },
  { key: 'suggest', label: 'แนะนำคำตอบ' },
  { key: 'schedule', label: 'ผู้ช่วยคิวงาน' },
] as const;

interface Row {
  day: string;
  feature: string;
  model: string;
  calls: number;
  errors: number;
  input: bigint;
  output: bigint;
  cache_read: bigint;
  cache_write: bigint;
  cache_unknown: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BKK_MS = 7 * 3600 * 1000;

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Log one Claude call (fire-and-forget: never fails the caller). `usage` is the response's usage object. */
  record(feature: string, model: string, usage: any, latencyMs: number, error?: string | null) {
    this.prisma.aiUsageLog
      .create({
        data: {
          feature,
          model,
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          cacheReadTokens: usage?.cache_read_input_tokens ?? null,
          cacheWriteTokens: usage?.cache_creation_input_tokens ?? null,
          latencyMs,
          error: error ? String(error).slice(0, 500) : null,
        },
      })
      .catch((e) => this.logger.warn(`ai usage log failed: ${e?.message || e}`));
  }

  /** Cost per Bangkok day and feature between two Bangkok dates (inclusive). */
  async report(fromDay: string, toDay: string) {
    if (!DAY.test(fromDay) || !DAY.test(toDay) || fromDay > toDay) throw new BadRequestException('from / to ต้องเป็น YYYY-MM-DD');
    const from = new Date(Date.parse(`${fromDay}T00:00:00Z`) - BKK_MS);
    const to = new Date(Date.parse(`${toDay}T00:00:00Z`) - BKK_MS + 86400000);
    if (to.getTime() - from.getTime() > 400 * 86400000) throw new BadRequestException('ช่วงวันที่ยาวเกิน 400 วัน');

    const day = `to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD')`;
    const sums = `count(*)::int AS calls,
      count(*) FILTER (WHERE error IS NOT NULL)::int AS errors,
      coalesce(sum(input_tokens), 0)::bigint AS input,
      coalesce(sum(output_tokens), 0)::bigint AS output,
      coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read,
      coalesce(sum(cache_write_tokens), 0)::bigint AS cache_write,
      count(*) FILTER (WHERE input_tokens IS NOT NULL AND cache_write_tokens IS NULL)::int AS cache_unknown`;
    const [quotation, shadow, logs] = await Promise.all([
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT ${day} AS day, 'quotation' AS feature, model, ${sums} FROM ai_quotation_drafts
         WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 3`,
        from, to,
      ),
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT ${day} AS day, CASE WHEN mode = 'replay' THEN 'shadow_replay' ELSE 'shadow' END AS feature, model, ${sums} FROM ai_shadow_replies
         WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2, 3`,
        from, to,
      ),
      this.prisma.$queryRawUnsafe<Row[]>(
        `SELECT ${day} AS day, feature, model, ${sums} FROM ai_usage_logs
         WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2, 3`,
        from, to,
      ),
    ]);

    const usdToThb = Number(process.env.AI_USD_THB) || 35;
    const features = new Map<string, any>();
    const daily = new Map<string, Record<string, number>>();
    for (const r of [...quotation, ...shadow, ...logs]) {
      const p = priceOf(r.model);
      const t = { input: Number(r.input), output: Number(r.output), cacheRead: Number(r.cache_read), cacheWrite: Number(r.cache_write) };
      const usd = (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1e6;
      const f = features.get(r.feature) || {
        key: r.feature,
        label: AI_FEATURES.find((x) => x.key === r.feature)?.label || r.feature,
        models: [] as string[],
        calls: 0, errors: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheUnknown: 0, costUsd: 0,
      };
      if (!f.models.includes(r.model)) f.models.push(r.model);
      f.calls += r.calls;
      f.errors += r.errors;
      f.input += t.input;
      f.output += t.output;
      f.cacheRead += t.cacheRead;
      f.cacheWrite += t.cacheWrite;
      f.cacheUnknown += r.cache_unknown;
      f.costUsd += usd;
      features.set(r.feature, f);
      const d = daily.get(r.day) || {};
      d[r.feature] = (d[r.feature] || 0) + usd;
      daily.set(r.day, d);
    }

    // every day of the range, so the chart has no gaps
    const days: { date: string; byFeature: Record<string, number>; costUsd: number }[] = [];
    for (let t = Date.parse(`${fromDay}T00:00:00Z`); t <= Date.parse(`${toDay}T00:00:00Z`); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10);
      const byFeature = daily.get(date) || {};
      days.push({ date, byFeature, costUsd: Object.values(byFeature).reduce((a, b) => a + b, 0) });
    }

    const order = (k: string) => { const i = AI_FEATURES.findIndex((x) => x.key === k); return i < 0 ? 99 : i; };
    const list = [...features.values()].sort((a, b) => order(a.key) - order(b.key));
    const totalUsd = list.reduce((a, f) => a + f.costUsd, 0);
    const calls = list.reduce((a, f) => a + f.calls, 0);
    return {
      from: fromDay,
      to: toDay,
      usdToThb,
      totals: { costUsd: totalUsd, calls, cacheUnknown: list.reduce((a, f) => a + f.cacheUnknown, 0) },
      features: list,
      daily: days,
      featureLabels: AI_FEATURES,
    };
  }
}
