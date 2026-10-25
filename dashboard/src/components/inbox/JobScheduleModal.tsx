import { useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink, Loader2, X } from "lucide-react";
import { getJobSchedule, type JobScheduleReport } from "@/lib/api-service";
import {
  ScheduleCalendar,
  ScheduleAsk,
  DayDetail,
  THAI_MONTHS_FULL,
  bkkDay,
  monthRange,
  shiftMonth,
  useJobScheduleLive,
} from "@/components/schedule/JobScheduleParts";

/** "เช็คคิว" from the chat header — ask the AI or click a day while replying */
export default function JobScheduleModal({ onClose }: { onClose: () => void }) {
  const [month, setMonth] = useState(() => bkkDay(Date.now()).slice(0, 7));
  const [data, setData] = useState<JobScheduleReport | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const { from, to } = monthRange(month);
    setData(null);
    setError("");
    getJobSchedule(from, to)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e?.message || "โหลดไม่สำเร็จ"));
    return () => {
      alive = false;
    };
  }, [month]);

  // live: iris-job job changes refresh the calendar and the open day in place
  const [dayVersion, setDayVersion] = useState(0);
  useJobScheduleLive(() => {
    const { from, to } = monthRange(month);
    getJobSchedule(from, to).then(setData).catch(() => {});
    setDayVersion((v) => v + 1);
  });

  const [y, m] = month.split("-").map(Number);
  const pickDate = (date: string) => {
    setSelected(date);
    if (date.slice(0, 7) !== month) setMonth(date.slice(0, 7));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white px-4 py-3">
          <div className="flex items-center gap-2 font-semibold text-slate-800">
            <CalendarDays className="w-4 h-4 text-brand-600" /> เช็คคิวงาน
          </div>
          <div className="flex items-center gap-1">
            <a
              href="/dashboard/job-schedule"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] text-slate-500 hover:bg-slate-100"
            >
              <ExternalLink className="w-3.5 h-3.5" /> เปิดหน้าคิวงาน
            </a>
            <button onClick={onClose} className="p-1 rounded hover:bg-slate-100">
              <X className="w-4 h-4 text-slate-500" />
            </button>
          </div>
        </div>
        <div className="p-4 space-y-4">
          <ScheduleAsk onPickDate={pickDate} />
          <div className="grid gap-4 md:grid-cols-[1fr_280px]">
            <div>
              <div className="flex items-center justify-between mb-2">
                <button onClick={() => setMonth(shiftMonth(month, -1))} className="p-1 rounded hover:bg-slate-100" aria-label="เดือนก่อน">
                  <ChevronLeft className="w-4 h-4 text-slate-500" />
                </button>
                <div className="text-sm font-semibold text-slate-700">
                  {THAI_MONTHS_FULL[m - 1]} {y + 543}
                </div>
                <button onClick={() => setMonth(shiftMonth(month, 1))} className="p-1 rounded hover:bg-slate-100" aria-label="เดือนถัดไป">
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                </button>
              </div>
              {error ? (
                <div className="py-8 text-center text-sm text-red-600">{error}</div>
              ) : !data ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                </div>
              ) : (
                <ScheduleCalendar month={month} days={data.days} selected={selected} onSelect={setSelected} compact />
              )}
            </div>
            <div className="rounded-lg border border-slate-200 p-3">
              {selected ? (
                <DayDetail key={selected} date={selected} version={dayVersion} />
              ) : (
                <div className="py-6 text-center text-[13px] text-slate-400">คลิกวันเพื่อดูคิว</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
