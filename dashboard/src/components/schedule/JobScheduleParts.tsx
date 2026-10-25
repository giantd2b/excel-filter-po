import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { getSocket } from "@/lib/socket";
import { Bot, Copy, Check, Loader2, Send, Users, MapPin, Clock, ChevronRight, UtensilsCrossed } from "lucide-react";
import {
  askJobSchedule,
  getJobScheduleDay,
  type JobDayStatus,
  type JobScheduleDay,
  type JobScheduleFoodRow,
  type JobScheduleJob,
  type JobScheduleTypeRow,
} from "@/lib/api-service";

export const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
export const THAI_MONTHS_FULL = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const WEEK_SHORT = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

/** Bangkok calendar date (YYYY-MM-DD) of a timestamp */
export const bkkDay = (t: number) => new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10);
export const fmtDay = (d: string) => `${Number(d.slice(8))} ${THAI_MONTHS[Number(d.slice(5, 7)) - 1]}`;
export const fmtBaht = (n: number) => `฿${Math.round(n).toLocaleString("th-TH")}`;
export const fmtBahtShort = (n: number) =>
  n >= 1e6 ? `฿${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `฿${Math.round(n / 1e3)}K` : `฿${Math.round(n)}`;

/** first / last day of a YYYY-MM month */
export function monthRange(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, "0")}` };
}
export function shiftMonth(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export const STATUS_META: Record<JobDayStatus, { label: string; bar: string; chip: string }> = {
  free: { label: "ว่าง", bar: "bg-emerald-500", chip: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  busy: { label: "ใกล้เต็ม", bar: "bg-amber-500", chip: "bg-amber-50 text-amber-700 border-amber-200" },
  full: { label: "เต็ม", bar: "bg-red-500", chip: "bg-red-50 text-red-700 border-red-200" },
  closed: { label: "ปิดรับ", bar: "bg-slate-400", chip: "bg-slate-100 text-slate-600 border-slate-300" },
  open: { label: "", bar: "bg-slate-200", chip: "bg-slate-50 text-slate-600 border-slate-200" },
};

/** colour follows the job type, never its rank — known types get a fixed slot */
const PALETTE = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4"];
const OTHER_COLOR = "#94a3b8";
export function typeColor(type: string) {
  // iris-job packType labels: แพคเกจพิธีสงฆ์ / อาหารจัดเลี้ยงงานบุญ / …งานเลี้ยง / …งานแต่ง / แพคเกจงานแต่งงาน
  if (type.includes("สงฆ์")) return PALETTE[0];
  if (type.includes("จัดเลี้ยงงานบุญ")) return PALETTE[1];
  if (type.includes("จัดเลี้ยงงานเลี้ยง")) return PALETTE[2];
  if (type.includes("จัดเลี้ยงงานแต่ง")) return PALETTE[3];
  if (type.includes("แต่ง")) return PALETTE[4];
  return OTHER_COLOR;
}

export function TypeDot({ type }: { type: string }) {
  return <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: typeColor(type) }} />;
}

/** "ส. 15 พ.ย. ยังรับงานได้ค่ะ" style line for pasting into a chat */
export function customerReply(d: JobScheduleDay) {
  const day = `วัน${d.weekday}ที่ ${fmtDay(d.date)} ${Number(d.date.slice(0, 4)) + 543}`;
  if (d.status === "full" || d.status === "closed") return `${day} คิวงานเต็มแล้วค่ะ 🙏 สะดวกเป็นวันอื่นไหมคะ`;
  if (d.status === "busy") return `${day} ยังรับงานได้ค่ะ แต่คิวใกล้เต็มแล้ว แนะนำให้จองไว้ก่อนนะคะ`;
  return `${day} ยังว่าง รับงานได้ค่ะ`;
}

// ─── Live updates ────────────────────────────────────────────────────────

/**
 * Calls `onChange` when iris-job reports a job change (`job-schedule:changed`
 * over the inbox socket, sent by the CRM after each iris-job webhook). Bursts
 * are coalesced; returns the time of the last live update.
 */
export function useJobScheduleLive(onChange: () => void) {
  const ref = useRef(onChange);
  ref.current = onChange;
  const [lastLive, setLastLive] = useState<number | null>(null);

  useEffect(() => {
    let socket: Socket | null = null;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handler = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLastLive(Date.now());
        ref.current();
      }, 500);
    };
    getSocket()
      .then((s) => {
        if (cancelled) return;
        socket = s;
        s.on("job-schedule:changed", handler);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      socket?.off("job-schedule:changed", handler);
    };
  }, []);

  return lastLive;
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// ─── Month calendar ──────────────────────────────────────────────────────

export function ScheduleCalendar({
  month,
  days,
  selected,
  onSelect,
  compact = false,
}: {
  month: string;
  days: JobScheduleDay[];
  selected?: string | null;
  onSelect?: (date: string) => void;
  compact?: boolean;
}) {
  const today = bkkDay(Date.now());
  const byDate = new Map(days.map((d) => [d.date, d]));
  const { from, to } = monthRange(month);
  const lead = new Date(`${from}T00:00:00Z`).getUTCDay();
  const count = Number(to.slice(8));
  const cells: (string | null)[] = [
    ...Array(lead).fill(null),
    ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
  ];
  while (cells.length % 7) cells.push(null);

  return (
    <div>
      <div className="grid grid-cols-7 gap-1 mb-1">
        {WEEK_SHORT.map((w, i) => (
          <div key={w} className={`text-center text-[11px] font-medium ${i === 0 || i === 6 ? "text-slate-500" : "text-slate-400"}`}>
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((date, i) => {
          if (!date) return <div key={i} />;
          const d = byDate.get(date);
          const past = date < today;
          const meta = d ? STATUS_META[d.status] : STATUS_META.open;
          const isSel = selected === date;
          return (
            <button
              key={date}
              type="button"
              onClick={() => onSelect?.(date)}
              className={`relative text-left rounded-lg border transition-colors overflow-hidden ${
                compact ? "h-14 p-1" : "min-h-[88px] p-1.5"
              } ${isSel ? "border-brand-500 ring-2 ring-brand-200" : "border-slate-200 hover:border-slate-300"} ${
                past ? "bg-slate-50 opacity-60" : "bg-white"
              }`}
              title={d ? `${d.total}${d.max !== null ? `/${d.max}` : ""} งาน${meta.label ? ` · ${meta.label}` : ""}` : undefined}
            >
              <div className="flex items-center justify-between">
                <span className={`text-[12px] font-semibold ${date === today ? "text-brand-600" : "text-slate-700"}`}>
                  {Number(date.slice(8))}
                </span>
                {d && d.status !== "open" && !compact && (
                  <span className={`text-[10px] px-1 rounded border ${meta.chip}`}>{meta.label}</span>
                )}
              </div>
              {d && (d.total > 0 || d.max !== null) && (
                <div className={`font-semibold text-slate-800 ${compact ? "text-[11px]" : "text-[13px] mt-0.5"}`}>
                  {d.total}
                  {d.max !== null && <span className="text-slate-400 font-normal">/{d.max}</span>}
                  {!compact && <span className="text-[10px] text-slate-400 font-normal"> งาน</span>}
                </div>
              )}
              {!compact && d && d.byType.some((t) => t.count) && (
                <div className="flex flex-wrap gap-x-1.5 gap-y-0.5 mt-0.5">
                  {d.byType.filter((t) => t.count).slice(0, 3).map((t) => (
                    <span key={t.type} className="inline-flex items-center gap-0.5 text-[10px] text-slate-500">
                      <TypeDot type={t.type} />
                      {t.count}
                    </span>
                  ))}
                </div>
              )}
              {!compact && d && d.byFood?.some((f) => f.count) && (
                <div
                  className="text-[10px] text-slate-500 mt-0.5 truncate"
                  title={d.byFood.map((f) => `${f.foodType} ${f.count}`).join(" · ")}
                >
                  🍽 {d.byFood.slice(0, 2).map((f) => `${f.foodType} ${f.count}`).join(" · ")}
                  {d.byFood.length > 2 ? " …" : ""}
                </div>
              )}
              {!compact && d?.revenue ? (
                <div className="text-[10px] text-slate-400 mt-0.5">{fmtBahtShort(d.revenue)}</div>
              ) : null}
              {d && d.status !== "open" && <span className={`absolute left-0 right-0 bottom-0 h-1 ${meta.bar}`} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── AI ask box ──────────────────────────────────────────────────────────

const EXAMPLES = ["เสาร์หน้ารับงานบุญได้อีกกี่งาน", "เดือนหน้าวันไหนยังว่างบ้าง", "อาทิตย์ที่ 30 พ.ย. มีงานอะไรบ้าง"];

export function ScheduleAsk({ onPickDate }: { onPickDate?: (date: string) => void }) {
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ answer: string; days: JobScheduleDay[] } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const ask = async (question: string) => {
    if (!question.trim() || loading) return;
    setQ(question);
    setLoading(true);
    setError("");
    setResult(null);
    try {
      setResult(await askJobSchedule(question.trim()));
    } catch (e: any) {
      setError(e?.message || "ถามไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3">
      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-violet-700 mb-2">
        <Bot className="w-4 h-4" /> ถามผู้ช่วยคิวงาน
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(q);
        }}
        className="flex gap-2"
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="เช่น เสาร์ 15 พ.ย. รับงานบุญ 9 รูปเพิ่มได้ไหม"
          className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-200"
        />
        <button
          type="submit"
          disabled={loading || !q.trim()}
          className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          ถาม
        </button>
      </form>
      {!result && !loading && !error && (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => ask(ex)}
              className="text-[11px] rounded-full border border-violet-200 bg-white px-2 py-0.5 text-violet-600 hover:bg-violet-50"
            >
              {ex}
            </button>
          ))}
        </div>
      )}
      {loading && <div className="mt-3 text-[12px] text-slate-500">AI กำลังดูตารางงาน…</div>}
      {error && <div className="mt-3 text-[12px] text-red-600">{error}</div>}
      {result && (
        <div className="mt-3 rounded-lg bg-white border border-slate-200 p-3">
          <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-800">{result.answer}</div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {result.days.map((d) => (
              <button
                key={d.date}
                type="button"
                onClick={() => onPickDate?.(d.date)}
                className={`text-[11px] rounded-full border px-2 py-0.5 ${STATUS_META[d.status].chip}`}
              >
                {fmtDay(d.date)} · {d.total}
                {d.max !== null ? `/${d.max}` : ""} งาน
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(result.answer);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="ml-auto inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-700"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} คัดลอก
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Day detail ──────────────────────────────────────────────────────────

/** `version` bumps on a live update — re-fetch in place without the loading flash */
export function DayDetail({ date, version = 0 }: { date: string; version?: number }) {
  const [data, setData] = useState<(JobScheduleDay & { jobs: JobScheduleJob[] }) | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError("");
    getJobScheduleDay(date)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e?.message || "โหลดไม่สำเร็จ"));
    return () => {
      alive = false;
    };
  }, [date]);

  useEffect(() => {
    if (!version) return;
    let alive = true;
    getJobScheduleDay(date)
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  if (error) return <div className="text-sm text-red-600">{error}</div>;
  if (!data) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" /> กำลังโหลด…
      </div>
    );
  }
  const meta = STATUS_META[data.status];
  const reply = customerReply(data);

  return (
    <div className="space-y-3">
      <div>
        <div className="text-[15px] font-semibold text-slate-800">
          วัน{data.weekday}ที่ {fmtDay(data.date)} {Number(data.date.slice(0, 4)) + 543}
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-1 text-[13px] text-slate-600">
          <span>
            <b className="text-slate-800">{data.total}</b>
            {data.max !== null && `/${data.max}`} งาน
          </span>
          {data.remaining !== null && <span>เหลือ {data.remaining}</span>}
          {meta.label && <span className={`text-[11px] px-1.5 rounded border ${meta.chip}`}>{meta.label}</span>}
          {data.revenue !== undefined && data.revenue > 0 && <span>มูลค่า {fmtBaht(data.revenue)}</span>}
        </div>
        {data.note && <div className="mt-1 text-[12px] text-amber-700">หมายเหตุ: {data.note}</div>}
      </div>

      {data.byType.length > 0 && <TypeBreakdown types={data.byType} />}
      {data.byFood?.length > 0 && <FoodSummary foods={data.byFood} />}

      <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
        <div className="text-[11px] text-slate-500 mb-1">ข้อความตอบลูกค้า</div>
        <div className="text-[13px] text-slate-800">{reply}</div>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(reply);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-brand-600 hover:text-brand-700"
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? "คัดลอกแล้ว" : "คัดลอกข้อความ"}
        </button>
      </div>

      <div>
        <div className="text-[12px] font-medium text-slate-500 mb-1.5">งานในวันนี้ ({data.jobs.length})</div>
        {data.jobs.length === 0 ? (
          <div className="text-[13px] text-slate-400">ยังไม่มีงาน</div>
        ) : (
          <div className="space-y-1.5">
            {data.jobs.map((j, i) => (
              <div key={j.jobNo || i} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div className="flex items-start gap-2">
                  {j.type && <span className="mt-1.5"><TypeDot type={j.type} /></span>}
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-slate-800 break-words">{j.job || "-"}</div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5 text-[11px] text-slate-500">
                      {j.jobNo && <span>{j.jobNo}</span>}
                      <span className="inline-flex items-center gap-0.5"><Clock className="w-3 h-3" />{j.eventTime || "07:00"}</span>
                      {j.type && <span>{j.type}</span>}
                      {(j.guest || 0) > 0 && <span className="inline-flex items-center gap-0.5"><Users className="w-3 h-3" />แขก {j.guest}</span>}
                      {(j.monk || 0) > 0 && <span>พระ {j.monk}</span>}
                      {(j.city || j.location) && (
                        <span className="inline-flex items-center gap-0.5"><MapPin className="w-3 h-3" />{[j.location, j.city].filter(Boolean).join(" · ")}</span>
                      )}
                    </div>
                  </div>
                  {j.revenue !== undefined && j.revenue !== null && j.revenue > 0 && (
                    <span className="text-[12px] text-slate-600 whitespace-nowrap">{fmtBaht(j.revenue)}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Type → food-style breakdown ─────────────────────────────────────────

/** job types; click one to drill down into its food styles (iris-job foodType) */
export function TypeBreakdown({ types }: { types: JobScheduleTypeRow[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (t: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });

  return (
    <div className="rounded-lg border border-slate-200 divide-y divide-slate-100">
      {types.map((t) => {
        const canOpen = (t.foods?.length || 0) > 0;
        const isOpen = open.has(t.type);
        return (
          <div key={t.type}>
            <button
              type="button"
              disabled={!canOpen}
              onClick={() => toggle(t.type)}
              aria-expanded={canOpen ? isOpen : undefined}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-[13px] text-left hover:bg-slate-50 disabled:hover:bg-transparent disabled:cursor-default"
            >
              <ChevronRight
                className={`w-3.5 h-3.5 shrink-0 transition-transform ${canOpen ? "text-slate-400" : "text-transparent"} ${isOpen ? "rotate-90" : ""}`}
              />
              <TypeDot type={t.type} />
              <span className="flex-1 text-slate-700">{t.type}</span>
              <span className="font-medium text-slate-800">
                {t.count}
                {t.max !== null && <span className="text-slate-400 font-normal">/{t.max}</span>}
              </span>
              {t.revenue !== undefined && <span className="w-20 text-right text-slate-500">{fmtBaht(t.revenue)}</span>}
            </button>
            {isOpen && (
              <div className="bg-slate-50/70 pb-1">
                {t.foods.map((f) => (
                  <div key={f.foodType} className="flex items-center gap-2 pl-11 pr-3 py-1 text-[12px]">
                    <span className="flex-1 text-slate-600">{f.foodType}</span>
                    {f.guest > 0 && <span className="text-slate-400">แขก {f.guest}</span>}
                    <span className="w-6 text-right font-medium text-slate-700">{f.count}</span>
                    {f.revenue !== undefined && <span className="w-20 text-right text-slate-500">{fmtBaht(f.revenue)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** food styles across all job types */
export function FoodSummary({ foods }: { foods: JobScheduleFoodRow[] }) {
  return (
    <div>
      <div className="flex items-center gap-1 text-[12px] font-medium text-slate-500 mb-1.5">
        <UtensilsCrossed className="w-3.5 h-3.5" /> รูปแบบอาหาร
      </div>
      <div className="flex flex-wrap gap-1.5">
        {foods.map((f) => (
          <span key={f.foodType} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[12px] text-slate-700">
            {f.foodType} <b className="font-semibold">{f.count}</b>
            {f.guest > 0 && <span className="text-slate-400"> · แขก {f.guest}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/** sum a range of days into type rows (with their food styles) and food totals */
export function aggregateDays(days: JobScheduleDay[]) {
  const addFood = (map: Map<string, JobScheduleFoodRow>, f: JobScheduleFoodRow) => {
    const cur = map.get(f.foodType) || { foodType: f.foodType, count: 0, guest: 0 };
    cur.count += f.count;
    cur.guest += f.guest;
    if (f.revenue !== undefined) cur.revenue = (cur.revenue || 0) + f.revenue;
    map.set(f.foodType, cur);
  };
  const types = new Map<string, JobScheduleTypeRow>();
  const typeFoods = new Map<string, Map<string, JobScheduleFoodRow>>();
  const foods = new Map<string, JobScheduleFoodRow>();
  for (const d of days) {
    for (const t of d.byType) {
      if (!t.count) continue;
      const cur = types.get(t.type) || { type: t.type, count: 0, guest: 0, monk: 0, max: null, remaining: null, foods: [] };
      cur.count += t.count;
      cur.guest += t.guest;
      cur.monk += t.monk;
      if (t.revenue !== undefined) cur.revenue = (cur.revenue || 0) + t.revenue;
      types.set(t.type, cur);
      const fm = typeFoods.get(t.type) || new Map<string, JobScheduleFoodRow>();
      for (const f of t.foods || []) {
        addFood(fm, f);
        addFood(foods, f);
      }
      typeFoods.set(t.type, fm);
    }
  }
  const byCount = <T extends { count: number }>(a: T, b: T) => b.count - a.count;
  const typeList = [...types.values()].sort(byCount);
  for (const t of typeList) t.foods = [...(typeFoods.get(t.type)?.values() || [])].sort(byCount);
  return { types: typeList, foods: [...foods.values()].sort(byCount) };
}
