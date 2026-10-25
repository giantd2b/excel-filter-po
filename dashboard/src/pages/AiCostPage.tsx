import { useEffect, useMemo, useState } from "react";
import { Coins, Loader2, RefreshCw, Info } from "lucide-react";
import { getAiUsage, type AiUsageReport } from "@/lib/api-service";

/** colour follows the feature (fixed slot per key), never its rank — validated categorical palette */
const FEATURE_COLOR: Record<string, string> = {
  quotation: "#2a78d6",
  shadow: "#eb6834",
  shadow_replay: "#1baf7a",
  slip: "#eda100",
  suggest: "#e87ba4",
  schedule: "#7c5cd6",
};
const FALLBACK_COLOR = "#94a3b8";

const DAY_MS = 86400000;
/** Bangkok calendar date (YYYY-MM-DD) of a timestamp */
const bkkDay = (t: number) => new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

type RangeKey = "7d" | "30d" | "90d" | "month" | "lastMonth";
const RANGES: { key: RangeKey; label: string }[] = [
  { key: "7d", label: "7 วัน" },
  { key: "30d", label: "30 วัน" },
  { key: "90d", label: "90 วัน" },
  { key: "month", label: "เดือนนี้" },
  { key: "lastMonth", label: "เดือนที่แล้ว" },
];
function rangeOf(key: RangeKey): { from: string; to: string } {
  const today = bkkDay(Date.now());
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  switch (key) {
    case "7d": return { from: addDays(today, -6), to: today };
    case "30d": return { from: addDays(today, -29), to: today };
    case "90d": return { from: addDays(today, -89), to: today };
    case "month": return { from: firstOfMonth, to: today };
    case "lastMonth": {
      const end = addDays(firstOfMonth, -1);
      return { from: `${end.slice(0, 7)}-01`, to: end };
    }
  }
}

const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const fmtDay = (d: string) => `${Number(d.slice(8))} ${THAI_MONTHS[Number(d.slice(5, 7)) - 1]}`;
const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const fmtBaht = (usd: number, rate: number, digits?: number) => {
  const thb = usd * rate;
  const d = digits ?? (thb < 10 ? 2 : 0);
  return `฿${thb.toLocaleString("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};
const fmtUsd = (usd: number) => `$${usd.toFixed(usd < 1 ? 3 : 2)}`;

/** a round axis maximum (1/2/5 × 10ⁿ) at or above v */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export default function AiCostPage() {
  const [range, setRange] = useState<RangeKey>("30d");
  const [data, setData] = useState<AiUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  const load = () => {
    const { from, to } = rangeOf(range);
    setLoading(true);
    setError(null);
    getAiUsage(from, to)
      .then(setData)
      .catch((e: any) => setError(e?.message || "โหลดข้อมูลไม่สำเร็จ"))
      .finally(() => setLoading(false));
  };
  useEffect(load, [range]); // eslint-disable-line react-hooks/exhaustive-deps

  const rate = data?.usdToThb || 35;
  const days = data?.daily || [];
  const dayCount = days.length || 1;
  // stack order and legend follow the fixed feature order; only features with spend this range
  const keys = useMemo(() => (data?.featureLabels || []).map((f) => f.key).filter((k) => days.some((d) => (d.byFeature[k] || 0) > 0)), [data, days]);
  const labelOf = (k: string) => data?.featureLabels.find((f) => f.key === k)?.label || k;
  const maxThb = niceMax(Math.max(0, ...days.map((d) => d.costUsd * rate)));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxThb);
  const total = data?.totals.costUsd || 0;
  const calls = data?.totals.calls || 0;
  const labelEvery = Math.ceil(days.length / 10);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 grid place-items-center">
          <Coins className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-[200px]">
          <h1 className="text-xl font-semibold text-slate-800">ค่าใช้จ่าย AI</h1>
          <p className="text-sm text-slate-500">ค่า Claude API ของทุกฟีเจอร์ คำนวณจากจำนวน token ที่ใช้จริงตามราคาของแต่ละโมเดล</p>
        </div>
        <button onClick={load} disabled={loading} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-50" title="รีเฟรช">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* range filter */}
      <div className="flex flex-wrap gap-1.5">
        {RANGES.map((r) => (
          <button
            key={r.key}
            onClick={() => setRange(r.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium ring-1 transition-colors ${
              range === r.key ? "bg-slate-800 text-white ring-slate-800" : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"
            }`}
          >
            {r.label}
          </button>
        ))}
        {data && <span className="self-center ml-2 text-xs text-slate-400">{fmtDay(data.from)} – {fmtDay(data.to)} {Number(data.to.slice(0, 4)) + 543}</span>}
      </div>

      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}

      {!data && loading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
      ) : data ? (
        <>
          {/* headline numbers */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: "ค่าใช้จ่ายรวม", value: fmtBaht(total, rate), sub: fmtUsd(total) },
              { label: "เรียก AI", value: `${calls.toLocaleString("th-TH")} ครั้ง`, sub: `${data.features.reduce((a, f) => a + f.errors, 0)} ครั้งผิดพลาด` },
              { label: "เฉลี่ยต่อครั้ง", value: calls ? fmtBaht(total / calls, rate, 2) : "–", sub: calls ? fmtUsd(total / calls) : "" },
              { label: "เฉลี่ยต่อวัน", value: fmtBaht(total / dayCount, rate), sub: `≈ ${fmtBaht((total / dayCount) * 30, rate)} / 30 วัน` },
            ].map((t) => (
              <div key={t.label} className="bg-white rounded-xl ring-1 ring-slate-200 p-4">
                <div className="text-xs text-slate-500">{t.label}</div>
                <div className="text-2xl font-bold text-slate-800 tabular-nums mt-1">{t.value}</div>
                <div className="text-xs text-slate-400 tabular-nums mt-0.5">{t.sub}</div>
              </div>
            ))}
          </div>

          {/* daily cost, stacked by feature */}
          <div className="bg-white rounded-xl ring-1 ring-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-semibold text-slate-700">ค่าใช้จ่ายรายวัน (บาท)</h2>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {keys.map((k) => (
                  <span key={k} className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ background: FEATURE_COLOR[k] || FALLBACK_COLOR }} />
                    {labelOf(k)}
                  </span>
                ))}
              </div>
            </div>
            {total === 0 ? (
              <div className="py-12 text-center text-sm text-slate-400">ยังไม่มีการใช้ AI ในช่วงนี้</div>
            ) : (
              <div className="flex gap-2">
                {/* y axis */}
                <div className="relative w-12 h-56 shrink-0 text-[10px] text-slate-400 tabular-nums">
                  {ticks.map((t) => (
                    <span key={t} className="absolute right-0" style={{ bottom: `${(t / maxThb) * 100}%`, transform: "translateY(50%)" }}>
                      {t.toLocaleString("th-TH", { maximumFractionDigits: maxThb < 4 ? 1 : 0 })}
                    </span>
                  ))}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="relative h-56">
                    {ticks.map((t) => (
                      <div key={t} className={`absolute inset-x-0 border-t ${t === 0 ? "border-slate-300" : "border-slate-100"}`} style={{ bottom: `${(t / maxThb) * 100}%` }} />
                    ))}
                    <div className="absolute inset-0 flex items-end gap-px" onMouseLeave={() => setHover(null)}>
                      {days.map((d, i) => {
                        const segs = keys.map((k) => ({ k, thb: (d.byFeature[k] || 0) * rate })).filter((s) => s.thb > 0);
                        return (
                          // the whole column is the hit target, not just the bar
                          <div key={d.date} className="relative flex-1 h-full flex flex-col justify-end" onMouseEnter={() => setHover(i)}>
                            {hover === i && <div className="absolute inset-0 bg-slate-100/70 rounded-sm" />}
                            <div className="relative flex flex-col-reverse gap-[2px] mx-[12%]">
                              {segs.map((s, j) => (
                                <div
                                  key={s.k}
                                  className={j === segs.length - 1 ? "rounded-t" : ""}
                                  style={{ height: `${Math.max(1, (s.thb / maxThb) * 224 - 2)}px`, background: FEATURE_COLOR[s.k] || FALLBACK_COLOR }}
                                />
                              ))}
                            </div>
                            {hover === i && (
                              <div
                                className={`absolute z-10 bottom-full mb-1 w-48 bg-white rounded-lg shadow-lg ring-1 ring-slate-200 p-2.5 text-xs pointer-events-none ${
                                  i > days.length / 2 ? "right-0" : "left-0"
                                }`}
                              >
                                <div className="font-semibold text-slate-700 mb-1">{fmtDay(d.date)}</div>
                                {segs.length === 0 ? (
                                  <div className="text-slate-400">ไม่มีการใช้ AI</div>
                                ) : (
                                  segs.map((s) => (
                                    <div key={s.k} className="flex items-center justify-between gap-2 py-0.5">
                                      <span className="inline-flex items-center gap-1.5 text-slate-600">
                                        <span className="w-2 h-2 rounded-sm" style={{ background: FEATURE_COLOR[s.k] || FALLBACK_COLOR }} />
                                        {labelOf(s.k)}
                                      </span>
                                      <span className="tabular-nums text-slate-700">{fmtBaht(s.thb / rate, rate, 2)}</span>
                                    </div>
                                  ))
                                )}
                                <div className="flex justify-between border-t border-slate-100 mt-1 pt-1 font-semibold text-slate-800">
                                  <span>รวม</span>
                                  <span className="tabular-nums">{fmtBaht(d.costUsd, rate, 2)}</span>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {/* x axis */}
                  <div className="flex gap-px mt-1 text-[10px] text-slate-400">
                    {days.map((d, i) => (
                      <div key={d.date} className="flex-1 text-center overflow-visible whitespace-nowrap">
                        {i % labelEvery === 0 ? fmtDay(d.date) : ""}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* per feature — also the table view of the chart */}
          <div className="bg-white rounded-xl ring-1 ring-slate-200 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-slate-500 border-b border-slate-100">
                  <th className="text-left font-medium px-4 py-2.5">ฟีเจอร์</th>
                  <th className="text-right font-medium px-3 py-2.5">ครั้ง</th>
                  <th className="text-right font-medium px-3 py-2.5">Input</th>
                  <th className="text-right font-medium px-3 py-2.5">Output</th>
                  <th className="text-right font-medium px-3 py-2.5">Cache อ่าน / เขียน</th>
                  <th className="text-right font-medium px-3 py-2.5">ต่อครั้ง</th>
                  <th className="text-right font-medium px-4 py-2.5">รวม</th>
                </tr>
              </thead>
              <tbody>
                {data.features.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">ยังไม่มีข้อมูล</td></tr>
                )}
                {data.features.map((f) => (
                  <tr key={f.key} className="border-b border-slate-50 last:border-0">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: FEATURE_COLOR[f.key] || FALLBACK_COLOR }} />
                        <span className="font-medium text-slate-700">{f.label}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 ml-[18px]">{f.models.join(", ")}</div>
                    </td>
                    <td className="text-right px-3 py-2.5 tabular-nums text-slate-700">
                      {f.calls.toLocaleString("th-TH")}
                      {f.errors > 0 && <div className="text-[11px] text-red-500">{f.errors} ผิดพลาด</div>}
                    </td>
                    <td className="text-right px-3 py-2.5 tabular-nums text-slate-600">{fmtTok(f.input)}</td>
                    <td className="text-right px-3 py-2.5 tabular-nums text-slate-600">{fmtTok(f.output)}</td>
                    <td className="text-right px-3 py-2.5 tabular-nums text-slate-600">
                      {fmtTok(f.cacheRead)} / {fmtTok(f.cacheWrite)}
                      {f.cacheUnknown > 0 && <div className="text-[11px] text-amber-600">{f.cacheUnknown} ครั้งไม่มีข้อมูล cache</div>}
                    </td>
                    <td className="text-right px-3 py-2.5 tabular-nums text-slate-600">{f.calls ? fmtBaht(f.costUsd / f.calls, rate, 2) : "–"}</td>
                    <td className="text-right px-4 py-2.5 tabular-nums">
                      <div className="font-semibold text-slate-800">{fmtBaht(f.costUsd, rate)}</div>
                      <div className="text-[11px] text-slate-400">{total ? `${Math.round((f.costUsd / total) * 100)}%` : ""}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* how the numbers are made */}
          <div className="flex gap-2 text-xs text-slate-500 leading-relaxed">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
            <div className="space-y-1">
              <p>
                คิดตามราคา Anthropic ต่อ 1 ล้าน token: Sonnet 5.5 — input $2 · output $10 · cache อ่าน $0.20 · cache เขียน $2.50 /
                Haiku 4.5 — input $1 · output $5 · cache อ่าน $0.10 · cache เขียน $1.25 · แปลงเป็นบาทที่ {rate} บาท/ดอลลาร์ (ประมาณ)
              </p>
              <p>ตรวจสลิปและแนะนำคำตอบเริ่มบันทึกตั้งแต่ 25 ต.ค. 2569 — ก่อนหน้านั้นยังไม่ได้เก็บข้อมูลจึงไม่รวมในยอด</p>
              {data.totals.cacheUnknown > 0 && (
                <p className="text-amber-700">
                  มี {data.totals.cacheUnknown} ครั้งที่บันทึกก่อนเริ่มเก็บข้อมูล cache — ยอดของครั้งเหล่านั้นไม่รวมค่า cache บางส่วน จึงต่ำกว่าจริงเล็กน้อย
                </p>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
