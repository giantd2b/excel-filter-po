import { useEffect, useMemo, useState } from "react";
import { X, Sparkles, Loader2, Send, Check, Copy, ExternalLink, AlertTriangle, RefreshCw, HelpCircle } from "lucide-react";
import ThaiDateSelect, { fmtThaiDate } from "@/components/ThaiDateSelect";
import { AreaPicker, parseArea, type Area } from "@/components/EditBookingModal";
import { TH_AREAS } from "@/data/th-areas";
import {
  createAiQuotation,
  draftAiQuotation,
  estimateBooking,
  getBookingPricing,
  sendQuotationToChat,
  type AiQuoteDraft,
  type AiQuoteField,
  type AiQuoteQuestion,
  type AiQuoteResult,
  type BookingEstimate,
  type BookingPackageInfo,
  type BookingAddonInfo,
  type BookingMonkOption,
  type BookingMonkTransportOption,
  type BookingPreset,
} from "@/lib/api-service";
import {
  FALLBACK_PACKAGES,
  FALLBACK_ADDONS,
  FALLBACK_MONK_OPTIONS,
  FALLBACK_MONK_TRANSPORT,
  LINE_LABELS,
  OCCASIONS,
  CATERING_OCCASIONS,
  TIME_SLOTS,
  CATERING_TIME_SLOTS,
  DISH_COUNTS,
  cleanPreset,
} from "./bookingOptions";

interface Props {
  customer: { id: string; oduserId?: string; channel: string; displayName: string };
  onClose: () => void;
  /** a quotation was created (refresh the customer's quotation list) */
  onCreated?: () => void;
  /** the quotation link was sent into the chat (refresh messages) */
  onSent?: () => void;
}

/** the AI quotation form: the booking preset plus the details a web booking asks the customer for */
interface Form extends BookingPreset {
  occasion: string;
  note: string;
  customerName: string;
  phone: string;
  venue: string;
  floor: string;
  area: Area;
  billingName: string;
  taxId: string;
  billingAddress: string;
}

const NUMERIC = new Set(["guests", "tables", "dishCount", "monks"]);
const FIELD_LABEL: Record<string, string> = {
  packageId: "แพ็กเกจ",
  foodMode: "อาหารเลี้ยงแขก",
  guests: "จำนวนแขก",
  tables: "จำนวนโต๊ะ",
  dishCount: "จำนวนอย่าง",
  monks: "จำนวนพระ",
  monkArrangement: "นิมนต์/รับ-ส่งพระ",
  addons: "ออปชั่นเสริม",
  occasion: "ประเภทงาน",
  eventDate: "วันที่จัดงาน",
  timeSlot: "ช่วงเวลา",
  venue: "สถานที่",
  floor: "ชั้น",
  tambon: "ตำบล",
  amphoe: "อำเภอ",
  province: "จังหวัด",
  customerName: "ชื่อลูกค้า",
  phone: "เบอร์โทร",
  billingName: "ออกใบในนาม",
  taxId: "เลขผู้เสียภาษี",
  billingAddress: "ที่อยู่ออกใบ",
  wantVat: "VAT",
  note: "หมายเหตุ",
};
const EMPTY_AREA: Area = { tambon: "", amphoe: "", province: "", zip: "" };
const strip = (s: string) => s.replace(/^(ต\.|ตำบล|แขวง|อ\.|อำเภอ|เขต|จ\.|จังหวัด)\s*/, "").trim();

/** the service-area row the AI's ตำบล/อำเภอ/จังหวัด point at (exact, else the only tambon match in that province) */
function resolveArea(tambon?: string | null, amphoe?: string | null, province?: string | null): Area | null {
  const t = strip(tambon || "");
  if (!t) return null;
  const a = strip(amphoe || "");
  const p = strip(province || "").replace(/^กรุงเทพมหานคร$/, "กรุงเทพฯ");
  const rows = TH_AREAS.map(parseArea).filter((r) => r.tambon === t && (!p || r.province === p));
  const exact = rows.filter((r) => !a || r.amphoe.replace(/^เขต/, "") === a.replace(/^เขต/, ""));
  if (exact.length === 1) return exact[0];
  return rows.length === 1 ? rows[0] : null;
}

/** form state from the AI's fields; anything unknown stays empty for the admin to fill in */
function formFromDraft(d: AiQuoteDraft): Form {
  const v = (k: string) => d.fields[k]?.value ?? null;
  const arr = (v("addons") || []) as { id: string; qty?: number }[];
  const arrangement = v("monkArrangement") || "team";
  const area = resolveArea(v("tambon"), v("amphoe"), v("province"));
  const addonQty: Record<string, number> = {};
  for (const a of arr) if ((a.qty || 1) > 1) addonQty[a.id] = a.qty!;
  return {
    packageId: v("packageId") || "",
    foodMode: v("foodMode") === "table" ? "table" : "buffet",
    guests: v("guests") ?? 0,
    tables: v("tables") ?? 0,
    dishCount: v("dishCount") ?? 6,
    monks: v("monks") ?? 0,
    selfInvite: arrangement !== "team",
    selfTransport: arrangement === "self",
    addons: arr.map((a) => a.id),
    addonQty,
    occasion: v("occasion") || "",
    eventDate: v("eventDate") || "",
    timeSlot: v("timeSlot") || "",
    wantVat: typeof v("wantVat") === "boolean" ? v("wantVat") : null,
    depositAmount: null,
    amphoe: area?.amphoe || v("amphoe") || undefined,
    province: area?.province || v("province") || undefined,
    note: v("note") || "",
    customerName: v("customerName") || d.chatName || "",
    phone: v("phone") || d.chatPhone || "",
    venue: v("venue") || "",
    floor: v("floor") || "",
    area: area || EMPTY_AREA,
    billingName: v("billingName") || "",
    taxId: v("taxId") || "",
    billingAddress: v("billingAddress") || "",
  };
}

/** green = the chat says so · amber = AI guessed · red = no data · blue = the admin set it */
function ConfBadge({ f, touched }: { f?: AiQuoteField; touched?: boolean }) {
  if (touched) return <span className="ml-1 inline-block rounded px-1 text-[9px] font-semibold bg-blue-50 text-blue-700">แอดมินกำหนด</span>;
  if (!f) return null;
  const style =
    f.confidence === "sure" ? "bg-emerald-50 text-emerald-700" : f.confidence === "guess" ? "bg-amber-50 text-amber-700" : "bg-red-50 text-red-600";
  const label = f.confidence === "sure" ? "จากแชต" : f.confidence === "guess" ? "AI เดา" : "ไม่มีข้อมูล";
  return (
    <span title={f.evidence || undefined} className={`ml-1 inline-block rounded px-1 text-[9px] font-semibold cursor-help ${style}`}>
      {label}
    </span>
  );
}

/**
 * "AI ใบเสนอราคา": the AI reads this chat and fills the booking-page order form. Fields it is not
 * sure about become questions; the price is always computed live by the API (same code as the
 * booking page). The admin confirms → quotation in IRIS Quotation (AQ-…), then sends it themselves.
 */
export default function AiQuotationModal({ customer, onClose, onCreated, onSent }: Props) {
  const [draft, setDraft] = useState<AiQuoteDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [answered, setAnswered] = useState<Set<string>>(new Set());
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [packages, setPackages] = useState<BookingPackageInfo[]>(FALLBACK_PACKAGES);
  const [addons, setAddons] = useState<BookingAddonInfo[]>(FALLBACK_ADDONS);
  const [monkOptions, setMonkOptions] = useState<BookingMonkOption[]>(FALLBACK_MONK_OPTIONS);
  const [monkTransport, setMonkTransport] = useState<BookingMonkTransportOption[]>(FALLBACK_MONK_TRANSPORT);
  const [travelFees, setTravelFees] = useState<Record<string, number>>({});
  const [estimate, setEstimate] = useState<BookingEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<AiQuoteResult | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);

  const runDraft = () => {
    setLoading(true);
    setError(null);
    setDraft(null);
    setF(null);
    setTouched(new Set());
    setAnswered(new Set());
    draftAiQuotation(customer.id)
      .then((d) => {
        setDraft(d);
        setF(formFromDraft(d));
      })
      .catch((e: any) => setError(e?.message || "AI อ่านแชตไม่สำเร็จ"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    runDraft();
    getBookingPricing()
      .then((d) => {
        if (d.packages?.length) setPackages(d.packages);
        if (d.addons?.length) setAddons(d.addons);
        if (d.monkOptions?.length) setMonkOptions(d.monkOptions);
        if (d.monkTransportOptions?.length) setMonkTransport(d.monkTransportOptions);
        if (d.travelFees) setTravelFees(d.travelFees);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer.id]);

  const pkg = packages.find((p) => p.id === f?.packageId);
  const line = pkg?.line || "merit";
  const isCatering = pkg?.kind === "catering";
  const hasFood = pkg?.kind === "full";
  const includedAddons = pkg?.includedAddons || [];
  const lineAddons = addons.filter((a) => (!a.lines || a.lines.includes(line)) && !includedAddons.includes(a.id));
  const occasionOptions = line === "merit" ? OCCASIONS : CATERING_OCCASIONS;
  const slotOptions = (line === "merit" ? TIME_SLOTS : CATERING_TIME_SLOTS).filter((s) => s.v);
  const arrangement = f?.selfTransport ? "self" : f?.selfInvite ? "invite" : "team";
  const fields = draft?.fields || {};

  /** set a form field (marks it as decided by the admin) */
  const set = <K extends keyof Form>(k: K, v: Form[K], fieldKey: string = k as string) => {
    setF((p) => (p ? { ...p, [k]: v } : p));
    setTouched((t) => new Set(t).add(fieldKey));
    setAnswered((a) => new Set(a).add(fieldKey));
  };

  // keep the order consistent with the package (catering: no monks, food mode follows the unit, add-ons of its line)
  useEffect(() => {
    if (!pkg || !f) return;
    setF((p) => {
      if (!p) return p;
      const ok = new Set(lineAddons.map((a) => a.id));
      const next: Form = { ...p, addons: p.addons.filter((a) => ok.has(a)) };
      if (pkg.kind === "catering") {
        next.foodMode = pkg.unit === "table" ? "table" : "buffet";
        next.monks = 0;
        next.selfInvite = false;
        next.selfTransport = false;
        if (!(next.dishCount && next.dishCount >= 5 && next.dishCount <= 8)) next.dishCount = 6;
      }
      if (next.timeSlot && !(line === "merit" ? TIME_SLOTS : CATERING_TIME_SLOTS).some((s) => s.v === next.timeSlot)) next.timeSlot = "";
      return JSON.stringify(next) === JSON.stringify(p) ? p : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f?.packageId, packages, addons]);

  // only the booking-preset part of the form travels to /bookings/estimate (and leads the create body)
  const preset = useMemo<BookingPreset | null>(() => {
    if (!f) return null;
    const { customerName: _n, phone: _p, venue: _v, floor: _f, area: _a, billingName: _b, taxId: _t, billingAddress: _ba, ...rest } = f;
    return cleanPreset({ ...rest, note: undefined, addonQty: Object.keys(rest.addonQty || {}).length ? rest.addonQty : undefined }, pkg);
  }, [f, pkg]);

  // live price — the same numbers as the booking page (server-side calc)
  useEffect(() => {
    if (!preset || !preset.packageId) {
      setEstimate(null);
      setEstimateError(null);
      return;
    }
    let cancelled = false;
    setEstimating(true);
    const t = setTimeout(() => {
      estimateBooking(preset)
        .then((e) => { if (!cancelled) { setEstimate(e); setEstimateError(null); } })
        .catch((e: any) => { if (!cancelled) { setEstimate(null); setEstimateError(e?.message || "คำนวณราคาไม่สำเร็จ"); } })
        .finally(() => { if (!cancelled) setEstimating(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [preset]);

  /** put an answer (option value or typed text) into its field */
  const applyAnswer = (q: AiQuoteQuestion, raw: any) => {
    if (!f) return;
    const field = q.field;
    let v = raw;
    if (NUMERIC.has(field)) v = Math.max(0, parseInt(String(raw), 10) || 0);
    if (field === "wantVat") v = raw === true || raw === "true" || raw === "รับ" ? true : raw === false || raw === "false" ? false : null;
    switch (field) {
      case "monkArrangement": {
        const o = monkTransport.find((x) => x.id === raw);
        if (o) { setF({ ...f, selfInvite: o.selfInvite, selfTransport: o.selfTransport }); }
        break;
      }
      case "addons": {
        const list = (Array.isArray(raw) ? raw : [raw]).map((a: any) => (typeof a === "string" ? a : a?.id)).filter(Boolean);
        setF({ ...f, addons: list });
        break;
      }
      case "tambon":
      case "amphoe":
      case "province": {
        const area = resolveArea(field === "tambon" ? raw : f.area.tambon, field === "amphoe" ? raw : f.amphoe, field === "province" ? raw : f.province);
        if (area) setF({ ...f, area, amphoe: area.amphoe, province: area.province });
        else setF({ ...f, [field === "tambon" ? "area" : field]: field === "tambon" ? { ...f.area, tambon: String(raw) } : String(raw) } as Form);
        break;
      }
      default:
        if (field in f) setF({ ...f, [field]: v } as Form);
    }
    setTouched((t) => new Set(t).add(field));
    setAnswered((a) => new Set(a).add(field));
  };
  const skip = (field: string) => setAnswered((a) => new Set(a).add(field));

  const openQuestions = (draft?.questions || []).filter((q) => !answered.has(q.field));
  const areaResolved = !!(f && f.area.tambon && TH_AREAS.some((r) => { const a = parseArea(r); return a.tambon === f.area.tambon && a.amphoe === f.area.amphoe && a.province === f.area.province; }));
  const missing: string[] = [];
  if (f) {
    if (!pkg) missing.push("แพ็กเกจ");
    if (line === "merit" && pkg && !f.monks) missing.push("จำนวนพระ");
    if (!f.occasion.trim()) missing.push("ประเภทงาน");
    if (!f.eventDate) missing.push("วันที่จัดงาน");
    if (!f.timeSlot) missing.push("ช่วงเวลา");
    if (!areaResolved) missing.push("ตำบล/อำเภอ/จังหวัด (เลือกจากรายการ)");
    if (!f.customerName.trim()) missing.push("ชื่อลูกค้า");
    if (f.phone.replace(/\D/g, "").length < 9) missing.push("เบอร์โทร");
  }
  const canCreate = !!f && !!estimate && !estimating && missing.length === 0 && openQuestions.length === 0 && !creating;

  const create = async () => {
    if (!draft || !f || !preset) return;
    setCreating(true);
    setError(null);
    try {
      const res = await createAiQuotation(draft.draftId, {
        ...preset,
        note: f.note.trim() || undefined,
        amphoe: f.area.amphoe,
        province: f.area.province,
        customerName: f.customerName.trim(),
        phone: f.phone.replace(/\D/g, ""),
        venue: f.venue.trim() || undefined,
        floor: f.floor.trim() || undefined,
        tambon: f.area.tambon,
        zip: f.area.zip || undefined,
        billingName: f.billingName.trim() || undefined,
        taxId: f.taxId.replace(/\D/g, "") || undefined,
        billingAddress: f.billingAddress.trim() || undefined,
      });
      setResult(res);
      onCreated?.();
    } catch (e: any) {
      setError(e?.message || "สร้างใบเสนอราคาไม่สำเร็จ");
    } finally {
      setCreating(false);
    }
  };

  const send = async () => {
    if (!result) return;
    setSending(true);
    setError(null);
    try {
      await sendQuotationToChat(result.docNo);
      setSent(true);
      onSent?.();
    } catch (e: any) {
      setError(e?.message || "ส่งเข้าแชตไม่สำเร็จ");
    } finally {
      setSending(false);
    }
  };

  const copy = async () => {
    if (!result?.publicUrl) return;
    try {
      await navigator.clipboard.writeText(result.publicUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const field = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white";
  const lbl = "text-xs font-medium text-slate-600";
  const L = ({ k, children, extra }: { k: string; children: React.ReactNode; extra?: string[] }) => (
    <span className={lbl}>
      {children}
      <ConfBadge f={fields[k]} touched={touched.has(k) || (extra || []).some((x) => touched.has(x))} />
    </span>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-white rounded-2xl shadow-xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-violet-600" />
              AI ใบเสนอราคา · {customer.displayName}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              AI อ่านแชตแล้วกรอกฟอร์มตามแพ็กเกจหน้าจอง ราคาคำนวณจากระบบเสมอ — ตรวจทุกช่องก่อนออกใบ ช่องสีเหลือง/แดงคือ AI ไม่แน่ใจ (ชี้ที่ป้ายเพื่อดูข้อความในแชต)
            </p>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 gap-2 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin text-violet-600" />
            <span className="text-sm">AI กำลังอ่านแชต…</span>
            <span className="text-[11px] text-slate-400">ใช้เวลาประมาณ 10–30 วินาที</span>
          </div>
        ) : !f || !draft ? (
          <div className="space-y-3">
            <div className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error || "AI อ่านแชตไม่สำเร็จ"}</div>
            <button onClick={runDraft} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-slate-100 hover:bg-slate-200 text-slate-700">
              <RefreshCw className="w-4 h-4" /> ลองใหม่
            </button>
          </div>
        ) : result ? (
          <div className="space-y-3">
            <div className="rounded-xl bg-emerald-50 ring-1 ring-emerald-200 p-4">
              <div className="text-sm font-semibold text-emerald-800">
                {result.reused ? "ใบเสนอราคานี้สร้างไว้แล้ว" : "สร้างใบเสนอราคาแล้ว"} · {result.docNo}
              </div>
              <div className="text-xs text-emerald-700 mt-1">
                ยอดรวม ฿{Number(result.grandTotal || 0).toLocaleString("th-TH")} · ยังไม่ได้ส่งให้ลูกค้า — ตรวจในระบบแล้วกดส่งเข้าแชต
              </div>
            </div>
            {result.warnings.length > 0 && (
              <div className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2 space-y-0.5">
                {result.warnings.map((w, i) => <div key={i}>⚠️ {w}</div>)}
              </div>
            )}
            {result.publicUrl && (
              <div className="flex items-center gap-2">
                <input readOnly value={result.publicUrl} onFocus={(e) => e.currentTarget.select()} className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-700" />
                <button onClick={copy} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700">
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? "คัดลอกแล้ว" : "คัดลอกลิงก์"}
                </button>
              </div>
            )}
            {error && <div className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}
            <div className="flex items-center justify-between gap-2 pt-1">
              <a href={result.editUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand-600">
                <ExternalLink className="w-3.5 h-3.5" /> เปิดแก้ใน IRIS Quotation
              </a>
              <div className="flex items-center gap-2">
                <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">ปิด</button>
                <button
                  onClick={send}
                  disabled={sending || sent}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : sent ? <Check className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                  {sent ? "ส่งแล้ว" : "ส่งเข้าแชต"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {draft.summary && (
              <div className="rounded-xl bg-violet-50 ring-1 ring-violet-100 px-3 py-2 text-xs text-violet-900 leading-relaxed">
                <span className="font-semibold">สรุปจากแชต:</span> {draft.summary}
              </div>
            )}
            {draft.warnings.length > 0 && (
              <div className="text-xs text-amber-800 bg-amber-50 ring-1 ring-amber-100 rounded-lg px-3 py-2 space-y-0.5">
                {draft.warnings.map((w, i) => <div key={i} className="flex gap-1"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {w}</div>)}
              </div>
            )}

            {openQuestions.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-700 flex items-center gap-1">
                  <HelpCircle className="w-3.5 h-3.5 text-violet-600" /> ต้องตอบก่อนออกใบ ({openQuestions.length})
                </div>
                {openQuestions.map((q) => (
                  <div key={q.field} className="rounded-xl ring-1 ring-violet-200 bg-white p-3">
                    <div className="text-sm text-slate-800">
                      {q.question} <span className="text-[10px] text-slate-400">· {FIELD_LABEL[q.field] || q.field}</span>
                    </div>
                    {fields[q.field]?.evidence && <div className="text-[11px] text-slate-500 mt-0.5 italic">“{fields[q.field].evidence}”</div>}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {q.options.map((o, i) => (
                        <button key={i} onClick={() => applyAnswer(q, o.value)} className="px-2.5 py-1 rounded-full text-xs font-medium ring-1 ring-violet-300 text-violet-800 hover:bg-violet-50">
                          {o.label}
                        </button>
                      ))}
                      {q.field !== "packageId" && q.field !== "monkArrangement" && (
                        <span className="inline-flex items-center gap-1">
                          <input
                            value={otherText[q.field] || ""}
                            onChange={(e) => setOtherText((t) => ({ ...t, [q.field]: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === "Enter" && otherText[q.field]?.trim()) applyAnswer(q, otherText[q.field].trim()); }}
                            placeholder={q.field === "eventDate" ? "YYYY-MM-DD" : "อื่น ๆ พิมพ์เอง"}
                            className="w-32 rounded-full border border-slate-200 px-2.5 py-1 text-xs"
                          />
                          <button
                            disabled={!otherText[q.field]?.trim()}
                            onClick={() => applyAnswer(q, otherText[q.field].trim())}
                            className="px-2 py-1 rounded-full text-xs bg-slate-100 text-slate-600 disabled:opacity-40"
                          >
                            ใช้
                          </button>
                        </span>
                      )}
                      <button onClick={() => skip(q.field)} className="px-2.5 py-1 rounded-full text-xs text-slate-400 hover:text-slate-600">
                        แก้ในฟอร์มเอง
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* package */}
            <div className="grid grid-cols-2 gap-3">
              <label className="block col-span-2">
                <L k="packageId">แพ็กเกจ</L>
                <select value={f.packageId} onChange={(e) => set("packageId", e.target.value)} className={field}>
                  <option value="">— เลือกแพ็กเกจ —</option>
                  {(["merit", "buffet", "chinese"] as const).map((l) => (
                    <optgroup key={l} label={LINE_LABELS[l]}>
                      {packages.filter((p) => (p.line || "merit") === l).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </optgroup>
                  ))}
                </select>
              </label>
              {hasFood && (
                <label className="block">
                  <L k="foodMode">อาหารเลี้ยงแขก</L>
                  <select value={f.foodMode} onChange={(e) => set("foodMode", e.target.value as "buffet" | "table")} className={field}>
                    <option value="buffet">บุฟเฟต์</option>
                    <option value="table">โต๊ะจีน</option>
                  </select>
                </label>
              )}
              {(hasFood || isCatering) && (
                <label className="block">
                  {f.foodMode === "table" ? <L k="tables">จำนวนโต๊ะ{pkg?.minCount ? ` (ขั้นต่ำ ${pkg.minCount})` : ""}</L> : <L k="guests">จำนวนแขก (ท่าน){pkg?.minCount ? ` ขั้นต่ำ ${pkg.minCount}` : ""}</L>}
                  <input
                    type="number"
                    min={0}
                    value={(f.foodMode === "table" ? f.tables : f.guests) || ""}
                    onChange={(e) => set(f.foodMode === "table" ? "tables" : "guests", Math.max(0, parseInt(e.target.value || "0", 10)))}
                    className={field}
                  />
                </label>
              )}
              {isCatering && pkg?.unit === "guest" && (
                <label className="block">
                  <L k="dishCount">จำนวนอาหารคาว</L>
                  <select value={f.dishCount ?? 6} onChange={(e) => set("dishCount", parseInt(e.target.value, 10))} className={field}>
                    {DISH_COUNTS.map((n) => <option key={n} value={n}>{n} อย่าง</option>)}
                  </select>
                </label>
              )}
              {!isCatering && (
                <>
                  <label className="block">
                    <L k="monks">พระสงฆ์</L>
                    <select value={f.monks} onChange={(e) => set("monks", parseInt(e.target.value, 10))} className={`${field} ${pkg && !f.monks ? "border-red-300" : ""}`}>
                      <option value={0}>— เลือก —</option>
                      {monkOptions.map((o) => (
                        <option key={o.monks} value={o.monks}>{o.monks} รูป{o.discount > 0 ? ` (ลด ${o.discount.toLocaleString("th-TH")})` : ""}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <L k="monkArrangement">นิมนต์ / รับ-ส่งพระ</L>
                    <select
                      value={arrangement}
                      onChange={(e) => {
                        const o = monkTransport.find((x) => x.id === e.target.value);
                        if (o) { setF({ ...f, selfInvite: o.selfInvite, selfTransport: o.selfTransport }); setTouched((t) => new Set(t).add("monkArrangement")); setAnswered((a) => new Set(a).add("monkArrangement")); }
                      }}
                      className={field}
                    >
                      {monkTransport.map((o) => <option key={o.id} value={o.id} title={o.sub}>{o.label}</option>)}
                    </select>
                  </label>
                </>
              )}
              {pkg && (
                <div className="col-span-2">
                  <L k="addons">ออปชั่นเสริม</L>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {lineAddons.length === 0 && <span className="text-xs text-slate-400 italic">แพ็กเกจนี้ไม่มีออปชั่นเสริม</span>}
                    {lineAddons.map((a) => {
                      const on = f.addons.includes(a.id);
                      const qty = f.addonQty?.[a.id] || 1;
                      return (
                        <span key={a.id} className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => set("addons", on ? f.addons.filter((x) => x !== a.id) : [...f.addons, a.id])}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium ring-1 transition-colors ${on ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"}`}
                          >
                            {a.label}{a.perUnit === "table" ? ` · ${(a.price ?? 0).toLocaleString("th-TH")}/โต๊ะ` : ""}
                          </button>
                          {on && a.multi && (
                            <input
                              type="number"
                              min={1}
                              max={10}
                              value={qty}
                              onChange={(e) => set("addonQty", { ...(f.addonQty || {}), [a.id]: Math.max(1, Math.min(10, parseInt(e.target.value || "1", 10))) }, "addons")}
                              className="w-14 rounded-lg border border-slate-200 px-2 py-1 text-xs"
                              title="จำนวนหลัง"
                            />
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* event */}
            <div className="border-t border-slate-100 pt-3 grid grid-cols-2 gap-3">
              <label className="block col-span-2">
                <L k="occasion">ประเภทงาน</L>
                <input list="ai-quote-occasions" value={f.occasion} onChange={(e) => set("occasion", e.target.value)} className={`${field} ${!f.occasion.trim() ? "border-red-300" : ""}`} placeholder="เช่น ทำบุญขึ้นบ้านใหม่" />
                <datalist id="ai-quote-occasions">
                  {occasionOptions.map((o) => <option key={o} value={o} />)}
                </datalist>
              </label>
              <label className="block">
                <L k="eventDate">วันที่จัดงาน</L>
                <ThaiDateSelect value={f.eventDate || ""} onChange={(v) => set("eventDate", v)} className="mt-1" />
                {f.eventDate && <span className="block mt-1 text-[11px] font-semibold text-violet-700">{fmtThaiDate(f.eventDate)}</span>}
              </label>
              <label className="block">
                <L k="timeSlot">{isCatering ? "ช่วงเวลาเสิร์ฟ" : "ช่วงเวลาพิธี"}</L>
                <select value={f.timeSlot || ""} onChange={(e) => set("timeSlot", e.target.value)} className={`${field} ${!f.timeSlot ? "border-red-300" : ""}`}>
                  <option value="">— เลือก —</option>
                  {slotOptions.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                </select>
              </label>
            </div>

            {/* venue */}
            <div className="border-t border-slate-100 pt-3 grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <L k="tambon" extra={["amphoe", "province"]}>ตำบล / อำเภอ / จังหวัด ของสถานที่จัดงาน</L>
                {!areaResolved && (fields.tambon?.value || fields.amphoe?.value || fields.province?.value) && (
                  <div className="text-[11px] text-amber-700 mt-0.5">
                    AI อ่านได้: {[fields.tambon?.value && `ต.${fields.tambon.value}`, fields.amphoe?.value && `อ.${fields.amphoe.value}`, fields.province?.value && `จ.${fields.province.value}`].filter(Boolean).join(" ")} — ค้นหาแล้วเลือกจากรายการเพื่อยืนยัน
                  </div>
                )}
                <div className="mt-1">
                  <AreaPicker
                    value={f.area}
                    onPick={(a) => { setF({ ...f, area: a, amphoe: a.amphoe, province: a.province }); setTouched((t) => new Set(t).add("tambon")); ["tambon", "amphoe", "province"].forEach((k) => setAnswered((s) => new Set(s).add(k))); }}
                  />
                </div>
                {f.area.amphoe && travelFees[f.area.amphoe.replace(/^เขต/, "")] ? (
                  <span className="text-[11px] text-slate-500">ค่าเดินทาง +{travelFees[f.area.amphoe.replace(/^เขต/, "")].toLocaleString("th-TH")} บาท (รวมในราคาแล้ว)</span>
                ) : null}
              </div>
              <label className="block">
                <L k="venue">สถานที่ / บ้านเลขที่</L>
                <input value={f.venue} onChange={(e) => set("venue", e.target.value)} className={field} placeholder="เช่น 99/1 หมู่บ้าน…" />
              </label>
              <label className="block">
                <L k="floor">ชั้น</L>
                <input value={f.floor} onChange={(e) => set("floor", e.target.value)} className={field} placeholder="เช่น ชั้น 1" />
              </label>
            </div>

            {/* customer / document */}
            <div className="border-t border-slate-100 pt-3 grid grid-cols-2 gap-3">
              <label className="block">
                <L k="customerName">ชื่อลูกค้า</L>
                <input value={f.customerName} onChange={(e) => set("customerName", e.target.value)} className={field} />
                {fields.customerName?.confidence === "unknown" && !touched.has("customerName") && <span className="text-[10px] text-amber-700">ใช้ชื่อในแชต — แก้เป็นชื่อจริงถ้าทราบ</span>}
              </label>
              <label className="block">
                <L k="phone">เบอร์โทร</L>
                <input value={f.phone} onChange={(e) => set("phone", e.target.value)} className={`${field} ${f.phone.replace(/\D/g, "").length < 9 ? "border-red-300" : ""}`} inputMode="tel" />
              </label>
              <label className="block">
                <L k="billingName">ออกใบในนาม (บริษัท) — ไม่บังคับ</L>
                <input value={f.billingName} onChange={(e) => set("billingName", e.target.value)} className={field} />
              </label>
              <label className="block">
                <L k="taxId">เลขผู้เสียภาษี — ไม่บังคับ</L>
                <input value={f.taxId} onChange={(e) => set("taxId", e.target.value)} className={field} inputMode="numeric" />
              </label>
              <label className="block col-span-2">
                <L k="billingAddress">ที่อยู่ออกใบ — เว้นว่าง = ใช้ที่อยู่สถานที่จัดงาน</L>
                <input value={f.billingAddress} onChange={(e) => set("billingAddress", e.target.value)} className={field} />
              </label>
              <label className="block">
                <L k="wantVat">ใบกำกับภาษี (VAT 7%)</L>
                <select
                  value={f.wantVat === true ? "yes" : f.wantVat === false ? "no" : ""}
                  onChange={(e) => set("wantVat", e.target.value === "yes" ? true : e.target.value === "no" ? false : null)}
                  className={field}
                >
                  <option value="">ตามค่าเริ่มต้นของแพ็กเกจ</option>
                  <option value="yes">รับ VAT 7%</option>
                  <option value="no">ไม่รับ VAT</option>
                </select>
              </label>
              <label className="block">
                <span className={lbl}>ยอดมัดจำ (บาท) — เว้นว่าง = ตามกติกา</span>
                <input
                  type="number"
                  min={0}
                  value={f.depositAmount ?? ""}
                  onChange={(e) => set("depositAmount", e.target.value === "" ? null : Math.max(0, parseInt(e.target.value, 10) || 0))}
                  className={field}
                />
              </label>
              <label className="block col-span-2">
                <L k="note">หมายเหตุภายใน (ทีมงานเห็นในใบ ไม่พิมพ์ให้ลูกค้า)</L>
                <textarea value={f.note || ""} onChange={(e) => set("note", e.target.value)} rows={2} className={field} />
              </label>
            </div>

            {/* price */}
            <div className="rounded-xl bg-slate-50 ring-1 ring-slate-100 p-3 text-sm">
              {estimate ? (
                <>
                  {estimate.rows.map((r) => (
                    <div key={r.k} className="flex justify-between text-xs text-slate-600 py-0.5">
                      <span>{r.k}</span>
                      <span className="tabular-nums">{r.v}</span>
                    </div>
                  ))}
                  <div className="flex justify-between text-xs text-slate-600 py-0.5">
                    <span>มัดจำ{estimate.depositManual ? " (ระบุเอง)" : ""}</span>
                    <span className="tabular-nums font-semibold text-amber-700">{estimate.depositAmount.toLocaleString("th-TH")} บาท</span>
                  </div>
                  <div className="flex justify-between items-baseline mt-1 pt-1.5 border-t border-slate-200">
                    <span className="font-semibold text-slate-700">ราคาประเมิน {estimating && <Loader2 className="inline w-3 h-3 animate-spin ml-1" />}</span>
                    <span className="font-bold text-slate-800 tabular-nums">฿{(f.wantVat ? estimate.grandTotal : estimate.total).toLocaleString("th-TH")}{f.wantVat ? " รวม VAT" : ""}</span>
                  </div>
                </>
              ) : estimateError && !estimating ? (
                <div className="text-xs text-red-600">{estimateError}</div>
              ) : !f.packageId ? (
                <div className="text-xs text-slate-400">เลือกแพ็กเกจเพื่อดูราคา</div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="w-3.5 h-3.5 animate-spin" /> กำลังคำนวณราคา…</div>
              )}
            </div>

            {(missing.length > 0 || openQuestions.length > 0) && (
              <div className="text-[11px] text-slate-500">
                ก่อนออกใบ: {[...(openQuestions.length ? [`ตอบคำถาม ${openQuestions.length} ข้อ`] : []), ...missing].join(" · ")}
              </div>
            )}
            {error && <div className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}

            <div className="flex items-center justify-between gap-2">
              <button onClick={runDraft} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-violet-700">
                <RefreshCw className="w-3.5 h-3.5" /> ให้ AI อ่านแชตใหม่
              </button>
              <div className="flex items-center gap-2">
                <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">ยกเลิก</button>
                <button
                  onClick={create}
                  disabled={!canCreate}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  สร้างใบเสนอราคา
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
