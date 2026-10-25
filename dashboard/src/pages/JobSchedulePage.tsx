import { useCallback, useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, RefreshCw, Settings2 } from "lucide-react";
import AllotmentEditor from "@/components/schedule/AllotmentEditor";
import { useAdmin } from "@/context/AdminContext";
import { getJobSchedule, type JobScheduleReport } from "@/lib/api-service";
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
  // no ceiling anywhere in the month → statuses can't say "full"
  const noCeiling = !!data && data.days.every((d) => d.max === null && d.status !== "closed");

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
              <Settings2 className="w-4 h-4" /> ตั้งค่า Allotment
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
          ยังไม่ได้ตั้ง Allotment (โควตารับงานต่อวัน) ระบบจึงบอกได้แค่จำนวนงาน ยังบอกไม่ได้ว่าวันไหนเต็ม — กด "ตั้งค่า Allotment" เพื่อเริ่มใช้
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
        <AllotmentEditor
          initial={data.capacity}
          types={data.types}
          startMonth={month}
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
