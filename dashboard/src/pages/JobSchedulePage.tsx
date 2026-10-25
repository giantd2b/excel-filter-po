import { useCallback, useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, RefreshCw, Settings2, Plus, Trash2, X } from "lucide-react";
import { useAdmin } from "@/context/AdminContext";
import { getJobSchedule, saveJobCapacity, type JobCapacity, type JobScheduleReport } from "@/lib/api-service";
import {
  ScheduleCalendar,
  ScheduleAsk,
  DayDetail,
  TypeDot,
  TypeBreakdown,
  FoodSummary,
  aggregateDays,
  useJobScheduleLive,
  fmtTime,
  STATUS_META,
  THAI_MONTHS_FULL,
  bkkDay,
  fmtBaht,
  fmtDay,
  monthRange,
  shiftMonth,
} from "@/components/schedule/JobScheduleParts";

export default function JobSchedulePage() {
  const { isAgent } = useAdmin();
  const [month, setMonth] = useState(() => bkkDay(Date.now()).slice(0, 7));
  const [data, setData] = useState<JobScheduleReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const load = useCallback(async () => {
    const { from, to } = monthRange(month);
    setLoading(true);
    setError("");
    try {
      setData(await getJobSchedule(from, to));
    } catch (e: any) {
      setError(e?.message || "โหลดไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    load();
  }, [load]);

  // live: iris-job job changes reload the month and the open day in place
  const [dayVersion, setDayVersion] = useState(0);
  const lastLive = useJobScheduleLive(() => {
    load();
    setDayVersion((v) => v + 1);
  });

  const pickDate = (date: string) => {
    setSelected(date);
    if (date.slice(0, 7) !== month) setMonth(date.slice(0, 7));
  };

  const [y, m] = month.split("-").map(Number);
  // per-type (with food styles) and per-food totals of the month
  const monthAgg = aggregateDays(data?.days || []);
  const noCeiling = data && data.capacity.maxPerDay === null && Object.keys(data.capacity.overrides).length === 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <CalendarDays className="w-5 h-5 text-brand-600" />
          <h1 className="text-lg font-semibold text-slate-800">คิวงาน</h1>
          <span className="text-[12px] text-slate-400">ข้อมูลสดจาก iris-job (ไม่นับงานเลื่อน/ยกเลิก และนัดดู/นัดชิม)</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] text-emerald-700">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            อัปเดตอัตโนมัติ{lastLive ? ` · ล่าสุด ${fmtTime(lastLive)}` : ""}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!isAgent && (
            <button
              onClick={() => setShowSettings(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
            >
              <Settings2 className="w-4 h-4" /> ตั้งเพดานงาน
            </button>
          )}
          <button
            onClick={load}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> รีเฟรช
          </button>
        </div>
      </div>

      <ScheduleAsk onPickDate={pickDate} />

      {noCeiling && !isAgent && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          ยังไม่ได้ตั้งเพดานงานต่อวัน ระบบจึงบอกได้แค่จำนวนงาน ยังบอกไม่ได้ว่าวันไหนเต็ม — กด "ตั้งเพดานงาน" เพื่อเริ่มใช้
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
          <div className="flex items-center justify-between mb-3">
            <button onClick={() => setMonth(shiftMonth(month, -1))} className="p-1.5 rounded-lg hover:bg-slate-100" aria-label="เดือนก่อน">
              <ChevronLeft className="w-5 h-5 text-slate-500" />
            </button>
            <div className="text-[15px] font-semibold text-slate-800">
              {THAI_MONTHS_FULL[m - 1]} {y + 543}
            </div>
            <button onClick={() => setMonth(shiftMonth(month, 1))} className="p-1.5 rounded-lg hover:bg-slate-100" aria-label="เดือนถัดไป">
              <ChevronRight className="w-5 h-5 text-slate-500" />
            </button>
          </div>

          {error ? (
            <div className="text-sm text-red-600 py-8 text-center">{error}</div>
          ) : !data ? (
            <div className="flex justify-center py-16">
              <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
            </div>
          ) : (
            <>
              <ScheduleCalendar month={month} days={data.days} selected={selected} onSelect={setSelected} />
              <div className="flex flex-wrap gap-3 mt-3 text-[11px] text-slate-500">
                {(["free", "busy", "full", "closed"] as const).map((s) => (
                  <span key={s} className="inline-flex items-center gap-1">
                    <span className={`inline-block w-3 h-1.5 rounded ${STATUS_META[s].bar}`} />
                    {STATUS_META[s].label}
                  </span>
                ))}
                <span className="text-slate-400">ใกล้เต็ม = ใช้ไปตั้งแต่ 70% ของเพดาน</span>
              </div>
            </>
          )}
        </div>

        <div className="space-y-4">
          {data && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-[12px] text-slate-500">สรุปเดือนนี้</div>
              <div className="flex items-baseline gap-3 mt-1">
                <span className="text-2xl font-semibold text-slate-800">{data.totals.jobs}</span>
                <span className="text-sm text-slate-500">งาน</span>
                {data.totals.revenue !== undefined && (
                  <span className="ml-auto text-[15px] font-semibold text-slate-700">{fmtBaht(data.totals.revenue)}</span>
                )}
              </div>
              {!noCeiling && (
                <div className="text-[12px] text-slate-500 mt-0.5">
                  วันว่าง {data.totals.freeDays} · เต็ม/ปิดรับ {data.totals.fullDays}
                </div>
              )}
              {monthAgg.types.length > 0 && (
                <div className="mt-3">
                  <TypeBreakdown types={monthAgg.types} />
                  <div className="text-[11px] text-slate-400 mt-1">กดประเภทงานเพื่อดูรูปแบบอาหาร</div>
                </div>
              )}
              {monthAgg.foods.length > 0 && (
                <div className="mt-3">
                  <FoodSummary foods={monthAgg.foods} />
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            {selected ? (
              <DayDetail key={selected} date={selected} version={dayVersion} />
            ) : (
              <div className="text-[13px] text-slate-400 py-6 text-center">คลิกวันในปฏิทินเพื่อดูรายละเอียด</div>
            )}
          </div>
        </div>
      </div>

      {showSettings && data && (
        <CapacitySettings
          initial={data.capacity}
          types={data.types}
          onClose={() => setShowSettings(false)}
          onSaved={() => {
            setShowSettings(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function CapacitySettings({
  initial,
  types,
  onClose,
  onSaved,
}: {
  initial: JobCapacity;
  types: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [maxPerDay, setMaxPerDay] = useState(initial.maxPerDay?.toString() ?? "");
  const [perType, setPerType] = useState<Record<string, string>>(() =>
    Object.fromEntries(types.map((t) => [t, initial.perType[t]?.toString() ?? ""])),
  );
  const [overrides, setOverrides] = useState(() =>
    Object.entries(initial.overrides)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, o]) => ({ date, closed: !!o.closed, max: o.max?.toString() ?? "", note: o.note ?? "" })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const today = bkkDay(Date.now());

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const num = (s: string) => (s.trim() === "" ? null : Number(s));
      await saveJobCapacity({
        maxPerDay: num(maxPerDay),
        perType: Object.fromEntries(
          Object.entries(perType).filter(([, v]) => v.trim() !== "").map(([t, v]) => [t, Number(v)]),
        ),
        overrides: Object.fromEntries(
          overrides.filter((o) => o.date).map((o) => [o.date, { closed: o.closed, max: num(o.max), note: o.note }]),
        ),
      });
      onSaved();
    } catch (e: any) {
      setError(e?.message || "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  };

  const input = "w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-200";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <div className="font-semibold text-slate-800">ตั้งเพดานงาน</div>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-100">
            <X className="w-4 h-4 text-slate-500" />
          </button>
        </div>
        <div className="space-y-5 p-4">
          <div>
            <label className="text-[13px] font-medium text-slate-700">รับงานได้สูงสุดต่อวัน (รวมทุกประเภท)</label>
            <input
              type="number"
              min={0}
              value={maxPerDay}
              onChange={(e) => setMaxPerDay(e.target.value)}
              placeholder="เว้นว่าง = ไม่จำกัด"
              className={`${input} mt-1`}
            />
          </div>

          <div>
            <div className="text-[13px] font-medium text-slate-700">เพดานแยกตามประเภทงาน (ไม่บังคับ)</div>
            <div className="text-[11px] text-slate-400 mb-1.5">เช่น งานสงฆ์รับได้ไม่เกิน 3 งาน/วัน เพราะทีมพิธีมีจำกัด</div>
            <div className="space-y-1.5">
              {types.map((t) => (
                <div key={t} className="flex items-center gap-2">
                  <TypeDot type={t} />
                  <span className="flex-1 text-[13px] text-slate-600">{t}</span>
                  <input
                    type="number"
                    min={0}
                    value={perType[t] ?? ""}
                    onChange={(e) => setPerType({ ...perType, [t]: e.target.value })}
                    placeholder="-"
                    className={`${input} w-24`}
                  />
                </div>
              ))}
              {types.length === 0 && <div className="text-[12px] text-slate-400">ยังไม่พบประเภทงานในเดือนนี้</div>}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <div className="text-[13px] font-medium text-slate-700">วันพิเศษ / ปิดรับ</div>
              <button
                onClick={() => setOverrides([...overrides, { date: today, closed: true, max: "", note: "" }])}
                className="inline-flex items-center gap-1 text-[12px] text-brand-600 hover:text-brand-700"
              >
                <Plus className="w-3.5 h-3.5" /> เพิ่มวัน
              </button>
            </div>
            <div className="space-y-2 mt-1.5">
              {overrides.map((o, i) => {
                const set = (patch: Partial<typeof o>) =>
                  setOverrides(overrides.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="rounded-lg border border-slate-200 p-2 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <input type="date" value={o.date} onChange={(e) => set({ date: e.target.value })} className={`${input} w-40`} />
                      <span className="text-[12px] text-slate-400">{o.date ? fmtDay(o.date) : ""}</span>
                      <button onClick={() => setOverrides(overrides.filter((_, j) => j !== i))} className="ml-auto p-1 rounded hover:bg-slate-100">
                        <Trash2 className="w-4 h-4 text-slate-400" />
                      </button>
                    </div>
                    <div className="flex items-center gap-3 text-[13px]">
                      <label className="inline-flex items-center gap-1.5">
                        <input type="checkbox" checked={o.closed} onChange={(e) => set({ closed: e.target.checked })} />
                        ปิดรับงาน
                      </label>
                      {!o.closed && (
                        <input
                          type="number"
                          min={0}
                          value={o.max}
                          onChange={(e) => set({ max: e.target.value })}
                          placeholder="เพดานวันนี้"
                          className={`${input} w-28`}
                        />
                      )}
                    </div>
                    <input value={o.note} onChange={(e) => set({ note: e.target.value })} placeholder="หมายเหตุ เช่น หยุดสงกรานต์" className={input} />
                  </div>
                );
              })}
            </div>
          </div>

          {error && <div className="text-[13px] text-red-600">{error}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-4 py-3">
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">
            ยกเลิก
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} บันทึก
          </button>
        </div>
      </div>
    </div>
  );
}
