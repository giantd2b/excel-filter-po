import { useEffect, useMemo, useState } from "react";
import { CalendarRange, ChevronLeft, ChevronRight, Loader2, Lock, LockOpen, Plus, Trash2, X } from "lucide-react";
import {
  getJobSchedule,
  saveJobCapacity,
  type JobCapacity,
  type JobScheduleReport,
  type JobWeekRow,
} from "@/lib/api-service";
import { THAI_MONTHS_FULL, TypeDot, bkkDay, fmtDay, monthRange, shiftMonth } from "./JobScheduleParts";

const WEEK = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
const TOTAL = "__total__";
const emptyWeek = (): JobWeekRow => [null, null, null, null, null, null, null];
const dowOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const num = (s: string): number | null => {
  if (s.trim() === "") return null;
  const n = Math.floor(Number(s));
  return Number.isFinite(n) && n >= 0 ? Math.min(999, n) : null;
};

/** deep copy with every optional piece present (older saved settings have no `weekly`) */
function normalise(c: JobCapacity | undefined): JobCapacity {
  return {
    maxPerDay: c?.maxPerDay ?? null,
    perType: { ...(c?.perType || {}) },
    weekly: {
      total: [...(c?.weekly?.total || emptyWeek())],
      perType: Object.fromEntries(Object.entries(c?.weekly?.perType || {}).map(([t, r]) => [t, [...r]])),
    },
    overrides: Object.fromEntries(
      Object.entries(c?.overrides || {}).map(([d, o]) => [d, { ...o, perType: o.perType ? { ...o.perType } : undefined }]),
    ),
  };
}

/** what applies on a date if it had no override of its own (shown as the cell placeholder) */
function baseType(cap: JobCapacity, type: string, date: string) {
  return cap.weekly.perType[type]?.[dowOf(date)] ?? cap.perType[type] ?? null;
}
function resolved(cap: JobCapacity, types: string[], date: string) {
  const ov = cap.overrides[date];
  const perType: Record<string, number> = {};
  for (const t of types) {
    const v = ov?.perType?.[t] ?? baseType(cap, t, date);
    if (v !== null && v !== undefined) perType[t] = v;
  }
  const explicit = ov?.max ?? cap.weekly.total[dowOf(date)] ?? cap.maxPerDay ?? null;
  const sum = Object.values(perType).reduce((a, b) => a + b, 0);
  return { max: explicit ?? (Object.keys(perType).length ? sum : null), perType, closed: !!ov?.closed };
}

/** drop empty override entries so the saved settings stay small */
function cleanOverride(cap: JobCapacity, date: string) {
  const o = cap.overrides[date];
  if (!o) return;
  if (o.perType && !Object.keys(o.perType).length) delete o.perType;
  if (o.max === null || o.max === undefined) delete o.max;
  if (!o.closed) delete o.closed;
  if (!o.note) delete o.note;
  if (!Object.keys(o).length) delete cap.overrides[date];
}

/** cell colour by how full it is (booked vs allotment) */
function fillClass(booked: number, allot: number | null, closed: boolean) {
  if (closed) return "bg-slate-100";
  if (allot === null) return "bg-white";
  if (booked >= allot) return "bg-red-50";
  if (allot > 0 && booked >= allot * 0.7) return "bg-amber-50";
  return "bg-emerald-50/60";
}

type Tab = "calendar" | "weekly" | "days";

/**
 * Allotment editor, hotel-extranet style: packages × days of the month, each cell
 * the number of jobs that package can take that day (with how many are booked).
 * Weekday defaults fill every week; a cell value overrides just that date.
 */
export default function AllotmentEditor({
  initial,
  types: initialTypes,
  startMonth,
  onClose,
  onSaved,
}: {
  initial: JobCapacity;
  types: string[];
  startMonth: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [cap, setCap] = useState<JobCapacity>(() => normalise(initial));
  const [tab, setTab] = useState<Tab>("calendar");
  const [month, setMonth] = useState(startMonth);
  const [report, setReport] = useState<JobScheduleReport | null>(null);
  const [extraTypes, setExtraTypes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);

  // booked counts of the month shown
  useEffect(() => {
    let alive = true;
    setReport(null);
    const { from, to } = monthRange(month);
    getJobSchedule(from, to)
      .then((r) => alive && setReport(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [month]);

  // packages seen over the past/next 6 months, so rows don't depend on the month shown
  useEffect(() => {
    const today = bkkDay(Date.now());
    const from = monthRange(shiftMonth(today.slice(0, 7), -6)).from;
    const to = monthRange(shiftMonth(today.slice(0, 7), 6)).to;
    getJobSchedule(from, to)
      .then((r) => setExtraTypes(r.types))
      .catch(() => {});
  }, []);

  const types = useMemo(() => {
    const set = new Set([
      ...initialTypes,
      ...extraTypes,
      ...(report?.types || []),
      ...Object.keys(cap.perType),
      ...Object.keys(cap.weekly.perType),
    ]);
    set.delete("ไม่ระบุ");
    return [...set].sort((a, b) => a.localeCompare(b, "th"));
  }, [initialTypes, extraTypes, report, cap]);

  const update = (fn: (c: JobCapacity) => void) => {
    setCap((cur) => {
      const next = normalise(cur);
      fn(next);
      return next;
    });
    setDirty(true);
  };

  const { from, to } = monthRange(month);
  const dates = useMemo(() => {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
      out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
  }, [from, to]);
  const bookedOf = (date: string, type: string | typeof TOTAL) => {
    const d = report?.days.find((x) => x.date === date);
    if (!d) return 0;
    return type === TOTAL ? d.total : d.byType.find((b) => b.type === type)?.count ?? 0;
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await saveJobCapacity(cap);
      setDirty(false);
      onSaved();
    } catch (e: any) {
      setError(e?.message || "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (dirty && !window.confirm("ยังไม่ได้บันทึก — ปิดหน้าต่างและทิ้งการแก้ไข?")) return;
    onClose();
  };

  const [y, m] = month.split("-").map(Number);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 p-2 sm:p-4 flex" onClick={close}>
      <div
        className="flex flex-col w-full h-full max-w-[1600px] mx-auto rounded-2xl bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-5 py-3">
          <CalendarRange className="w-5 h-5 text-brand-600" />
          <div className="mr-auto">
            <div className="text-lg font-semibold text-slate-800">ตั้งค่า Allotment — โควตารับงานต่อวัน</div>
            <div className="text-[12px] text-slate-500">
              แต่ละวันรับแพ็กเกจไหนได้กี่งาน · ช่องว่าง = ใช้ค่าเริ่มต้นตามวันในสัปดาห์ (ตัวเลขจาง) · ใส่ 0 = ไม่รับแพ็กเกจนั้น
            </div>
          </div>
          <div className="flex rounded-lg border border-slate-200 p-0.5 text-sm">
            {(
              [
                ["calendar", "รายวัน (ทั้งเดือน)"],
                ["weekly", "ค่าเริ่มต้นตามวันในสัปดาห์"],
                ["days", "วันปิดรับ / หมายเหตุ"],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`rounded-md px-3 py-1.5 ${tab === k ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <button onClick={close} className="p-1.5 rounded-lg hover:bg-slate-100" aria-label="ปิด">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        {/* body */}
        <div className="flex-1 min-h-0 overflow-auto">
          {tab === "calendar" && (
            <CalendarGrid
              cap={cap}
              types={types}
              dates={dates}
              month={month}
              title={`${THAI_MONTHS_FULL[m - 1]} ${y + 543}`}
              loading={!report}
              onMonth={(n) => setMonth(shiftMonth(month, n))}
              bookedOf={bookedOf}
              update={update}
            />
          )}
          {tab === "weekly" && <WeeklyDefaults cap={cap} types={types} update={update} />}
          {tab === "days" && <SpecialDays cap={cap} update={update} />}
        </div>

        {/* footer */}
        <div className="flex items-center gap-3 border-t border-slate-200 px-5 py-3 bg-slate-50">
          <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
            <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-emerald-100 border border-emerald-200" /> ยังว่าง</span>
            <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-amber-100 border border-amber-200" /> ใกล้เต็ม (≥70%)</span>
            <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-100 border border-red-200" /> เต็ม</span>
            <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-slate-200" /> ปิดรับ</span>
          </div>
          {error && <span className="text-sm text-red-600">{error}</span>}
          <div className="ml-auto flex items-center gap-2">
            {dirty && <span className="text-[12px] text-amber-700">ยังไม่ได้บันทึก</span>}
            <button onClick={close} className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-slate-200">
              ปิด
            </button>
            <button
              onClick={save}
              disabled={saving || !dirty}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-6 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />} บันทึก
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Month grid (packages × days) ───────────────────────────────────────

function CalendarGrid({
  cap,
  types,
  dates,
  month,
  title,
  loading,
  onMonth,
  bookedOf,
  update,
}: {
  cap: JobCapacity;
  types: string[];
  dates: string[];
  month: string;
  title: string;
  loading: boolean;
  onMonth: (n: number) => void;
  bookedOf: (date: string, type: string) => number;
  update: (fn: (c: JobCapacity) => void) => void;
}) {
  const today = bkkDay(Date.now());

  const setCell = (date: string, type: string, value: number | null) =>
    update((c) => {
      const o = (c.overrides[date] ||= {});
      if (type === TOTAL) o.max = value;
      else {
        o.perType ||= {};
        if (value === null) delete o.perType[type];
        else o.perType[type] = value;
      }
      cleanOverride(c, date);
    });

  const toggleClosed = (date: string) =>
    update((c) => {
      const o = (c.overrides[date] ||= {});
      o.closed = !o.closed;
      cleanOverride(c, date);
    });

  return (
    <div className="p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <button onClick={() => onMonth(-1)} className="p-2 rounded-lg hover:bg-slate-100" aria-label="เดือนก่อน">
            <ChevronLeft className="w-5 h-5 text-slate-500" />
          </button>
          <div className="w-40 text-center text-base font-semibold text-slate-800">{title}</div>
          <button onClick={() => onMonth(1)} className="p-2 rounded-lg hover:bg-slate-100" aria-label="เดือนถัดไป">
            <ChevronRight className="w-5 h-5 text-slate-500" />
          </button>
        </div>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
        <span className="text-[12px] text-slate-500">
          ในแต่ละช่อง: ตัวเลขบน = โควตา (แก้ได้) · "รับ n" = งานที่จองแล้ว · กด 🔒 หัวคอลัมน์เพื่อปิดรับทั้งวัน
        </span>
      </div>

      <BulkFill types={types} month={month} update={update} />

      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-20 bg-slate-50 border-b border-r border-slate-200 px-3 py-2 text-left text-[12px] font-semibold text-slate-600 min-w-[220px]">
                แพ็กเกจ / วันที่
              </th>
              {dates.map((d) => {
                const dow = dowOf(d);
                const closed = !!cap.overrides[d]?.closed;
                const weekend = dow === 0 || dow === 6;
                return (
                  <th
                    key={d}
                    className={`border-b border-r border-slate-200 px-1 py-1.5 min-w-[64px] ${weekend ? "bg-orange-50/70" : "bg-slate-50"} ${d === today ? "ring-2 ring-inset ring-brand-400" : ""}`}
                  >
                    <div className={`text-[11px] ${weekend ? "text-orange-700" : "text-slate-500"}`}>{WEEK[dow]}</div>
                    <div className="text-[15px] font-semibold text-slate-800">{Number(d.slice(8))}</div>
                    <button
                      onClick={() => toggleClosed(d)}
                      title={closed ? "เปิดรับวันนี้" : "ปิดรับทั้งวัน"}
                      className={`mt-0.5 inline-flex items-center justify-center rounded px-1 py-0.5 ${closed ? "bg-slate-700 text-white" : "text-slate-400 hover:bg-slate-200"}`}
                    >
                      {closed ? <Lock className="w-3 h-3" /> : <LockOpen className="w-3 h-3" />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {[TOTAL, ...types].map((type) => (
              <tr key={type}>
                <th
                  className={`sticky left-0 z-10 border-b border-r border-slate-200 px-3 py-2 text-left font-medium ${type === TOTAL ? "bg-slate-100 text-slate-800" : "bg-white text-slate-700"}`}
                >
                  {type === TOTAL ? (
                    <div>
                      รวมทั้งวัน
                      <div className="text-[11px] font-normal text-slate-500">ว่าง = รวมโควตาทุกแพ็กเกจ</div>
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <TypeDot type={type} />
                      {type}
                    </span>
                  )}
                </th>
                {dates.map((d) => {
                  const ov = cap.overrides[d];
                  const closed = !!ov?.closed;
                  const own = type === TOTAL ? ov?.max ?? null : ov?.perType?.[type] ?? null;
                  const r = resolved(cap, types, d);
                  const effective = type === TOTAL ? r.max : r.perType[type] ?? null;
                  // placeholder = what applies without this date's own value
                  const fallback =
                    type === TOTAL
                      ? cap.weekly.total[dowOf(d)] ?? cap.maxPerDay ?? null
                      : baseType(cap, type, d);
                  const booked = bookedOf(d, type);
                  return (
                    <td
                      key={d}
                      className={`border-b border-r border-slate-200 p-1 align-top ${fillClass(booked, closed ? 0 : effective, closed)}`}
                    >
                      <input
                        inputMode="numeric"
                        value={own ?? ""}
                        onChange={(e) => setCell(d, type, num(e.target.value))}
                        placeholder={fallback === null ? (type === TOTAL && effective !== null ? String(effective) : "–") : String(fallback)}
                        disabled={closed}
                        className={`w-full rounded-md border px-1 py-1 text-center text-[15px] tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-300 disabled:bg-transparent disabled:border-transparent ${
                          own !== null ? "border-brand-400 bg-white font-semibold text-brand-700" : "border-slate-200 bg-white/70 text-slate-700 placeholder:text-slate-400"
                        }`}
                        aria-label={`${type === TOTAL ? "รวมทั้งวัน" : type} ${fmtDay(d)}`}
                      />
                      <div className={`mt-0.5 text-center text-[11px] ${booked ? "text-slate-700 font-medium" : "text-slate-400"}`}>
                        {closed ? "ปิด" : `รับ ${booked}`}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-[12px] text-slate-500">
        ช่องที่มีกรอบสีน้ำตาล = ตั้งเฉพาะวันนั้น · ลบตัวเลขออกเพื่อกลับไปใช้ค่าเริ่มต้น
      </div>
    </div>
  );
}

// ─── Bulk fill ───────────────────────────────────────────────────────────

function BulkFill({ types, month, update }: { types: string[]; month: string; update: (fn: (c: JobCapacity) => void) => void }) {
  const range = monthRange(month);
  const [type, setType] = useState<string>(TOTAL);
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [value, setValue] = useState("");

  useEffect(() => {
    const r = monthRange(month);
    setFrom(r.from);
    setTo(r.to);
  }, [month]);

  const apply = (v: number | null) =>
    update((c) => {
      if (!from || !to || from > to) return;
      for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
        const d = new Date(t).toISOString().slice(0, 10);
        if (!days.includes(new Date(t).getUTCDay())) continue;
        const o = (c.overrides[d] ||= {});
        if (type === TOTAL) o.max = v;
        else {
          o.perType ||= {};
          if (v === null) delete o.perType[type];
          else o.perType[type] = v;
        }
        cleanOverride(c, d);
      }
    });

  const field = "rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-200";
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="text-sm font-semibold text-slate-700 self-center mr-1">ใส่ทีละหลายวัน</div>
      <label className="text-[12px] text-slate-500">
        แพ็กเกจ
        <select value={type} onChange={(e) => setType(e.target.value)} className={`${field} block mt-0.5 min-w-[200px]`}>
          <option value={TOTAL}>รวมทั้งวัน</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <label className="text-[12px] text-slate-500">
        ตั้งแต่
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${field} block mt-0.5`} />
      </label>
      <label className="text-[12px] text-slate-500">
        ถึง
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${field} block mt-0.5`} />
      </label>
      <div className="text-[12px] text-slate-500">
        เฉพาะวัน
        <div className="mt-0.5 flex gap-1">
          {WEEK.map((w, i) => (
            <button
              key={w}
              type="button"
              onClick={() => setDays((cur) => (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]))}
              className={`w-9 rounded-lg border py-2 text-sm ${days.includes(i) ? "border-brand-500 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-500"}`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>
      <label className="text-[12px] text-slate-500">
        จำนวน
        <input
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="เช่น 3"
          className={`${field} block mt-0.5 w-24 text-center`}
        />
      </label>
      <button
        onClick={() => apply(num(value))}
        disabled={num(value) === null || !days.length}
        className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
      >
        ใส่ค่า
      </button>
      <button
        onClick={() => apply(null)}
        disabled={!days.length}
        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-100"
        title="ลบค่าที่ตั้งเฉพาะวันในช่วงนี้ กลับไปใช้ค่าเริ่มต้น"
      >
        ล้างค่าเฉพาะวัน
      </button>
    </div>
  );
}

// ─── Weekday defaults ────────────────────────────────────────────────────

function WeeklyDefaults({ cap, types, update }: { cap: JobCapacity; types: string[]; update: (fn: (c: JobCapacity) => void) => void }) {
  const setWeek = (type: string, dow: number, v: number | null) =>
    update((c) => {
      if (type === TOTAL) c.weekly.total[dow] = v;
      else {
        const row = (c.weekly.perType[type] ||= emptyWeek());
        row[dow] = v;
        if (row.every((x) => x === null)) delete c.weekly.perType[type];
      }
    });
  const setPlain = (type: string, v: number | null) =>
    update((c) => {
      if (type === TOTAL) c.maxPerDay = v;
      else if (v === null) delete c.perType[type];
      else c.perType[type] = v;
    });

  const cell = "w-full rounded-lg border px-2 py-2.5 text-center text-base tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-300";
  return (
    <div className="p-5 space-y-3">
      <div className="text-sm text-slate-600">
        ค่าที่ใช้ทุกสัปดาห์ เช่น เสาร์-อาทิตย์รับพิธีสงฆ์ 6 งาน วันธรรมดา 3 งาน · คอลัมน์ "ทุกวัน" ใช้กับวันที่ไม่ได้ใส่ค่า ·
        ถ้าตั้งเฉพาะวันในแท็บ "รายวัน" ค่านั้นจะมาก่อน
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="bg-slate-50">
              <th className="border-b border-r border-slate-200 px-4 py-3 text-left font-semibold text-slate-600 min-w-[240px]">แพ็กเกจ</th>
              <th className="border-b border-r border-slate-200 px-2 py-3 font-semibold text-slate-600 w-28">ทุกวัน</th>
              {WEEK.map((w, i) => (
                <th
                  key={w}
                  className={`border-b border-r border-slate-200 px-2 py-3 font-semibold w-24 ${i === 0 || i === 6 ? "bg-orange-50/70 text-orange-700" : "text-slate-600"}`}
                >
                  {w}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[TOTAL, ...types].map((type) => {
              const plain = type === TOTAL ? cap.maxPerDay : cap.perType[type] ?? null;
              const week = type === TOTAL ? cap.weekly.total : cap.weekly.perType[type] || emptyWeek();
              return (
                <tr key={type}>
                  <th className={`border-b border-r border-slate-200 px-4 py-2 text-left font-medium ${type === TOTAL ? "bg-slate-100" : "bg-white"}`}>
                    {type === TOTAL ? (
                      <div>
                        รวมทั้งวัน
                        <div className="text-[11px] font-normal text-slate-500">ว่าง = รวมโควตาทุกแพ็กเกจ</div>
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-2 text-slate-700">
                        <TypeDot type={type} />
                        {type}
                      </span>
                    )}
                  </th>
                  <td className="border-b border-r border-slate-200 p-1.5 bg-slate-50">
                    <input
                      inputMode="numeric"
                      value={plain ?? ""}
                      onChange={(e) => setPlain(type, num(e.target.value))}
                      placeholder="ไม่จำกัด"
                      className={`${cell} border-slate-300 bg-white placeholder:text-[12px]`}
                    />
                  </td>
                  {WEEK.map((w, i) => (
                    <td key={w} className="border-b border-r border-slate-200 p-1.5">
                      <input
                        inputMode="numeric"
                        value={week[i] ?? ""}
                        onChange={(e) => setWeek(type, i, num(e.target.value))}
                        placeholder={plain === null ? "–" : String(plain)}
                        className={`${cell} ${week[i] !== null ? "border-brand-400 font-semibold text-brand-700" : "border-slate-200 placeholder:text-slate-400"}`}
                        aria-label={`${type === TOTAL ? "รวมทั้งวัน" : type} วัน${w}`}
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Closed days / notes ─────────────────────────────────────────────────

function SpecialDays({ cap, update }: { cap: JobCapacity; update: (fn: (c: JobCapacity) => void) => void }) {
  const today = bkkDay(Date.now());
  const [newDate, setNewDate] = useState(today);
  const rows = Object.entries(cap.overrides)
    .filter(([, o]) => o.closed || o.note)
    .sort(([a], [b]) => a.localeCompare(b));

  const patch = (date: string, p: { closed?: boolean; note?: string }) =>
    update((c) => {
      const o = (c.overrides[date] ||= {});
      Object.assign(o, p);
      cleanOverride(c, date);
    });

  const field = "rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-200";
  return (
    <div className="p-5 space-y-4 max-w-3xl">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[12px] text-slate-500">
          วันที่
          <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className={`${field} block mt-0.5`} />
        </label>
        <button
          onClick={() => newDate && patch(newDate, { closed: true })}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-700 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          <Plus className="w-4 h-4" /> ปิดรับวันนี้
        </button>
      </div>
      {rows.length === 0 ? (
        <div className="text-sm text-slate-400">ยังไม่มีวันปิดรับหรือหมายเหตุ</div>
      ) : (
        <div className="space-y-2">
          {rows.map(([date, o]) => (
            <div key={date} className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-3">
              <div className="w-32 font-semibold text-slate-800">
                {fmtDay(date)} {Number(date.slice(0, 4)) + 543}
                <div className="text-[11px] font-normal text-slate-500">วัน{WEEK[dowOf(date)]}</div>
              </div>
              <label className="inline-flex items-center gap-2 text-sm">
                <input type="checkbox" checked={!!o.closed} onChange={(e) => patch(date, { closed: e.target.checked })} className="w-4 h-4" />
                ปิดรับงาน
              </label>
              <input
                value={o.note || ""}
                onChange={(e) => patch(date, { note: e.target.value })}
                placeholder="หมายเหตุ เช่น หยุดสงกรานต์"
                className={`${field} flex-1 min-w-[200px]`}
              />
              <button
                onClick={() => patch(date, { closed: false, note: "" })}
                className="p-2 rounded-lg hover:bg-slate-100"
                aria-label="ลบ"
              >
                <Trash2 className="w-4 h-4 text-slate-400" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
