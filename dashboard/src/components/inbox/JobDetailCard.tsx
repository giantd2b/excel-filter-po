import { useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink, Loader2, Phone, Send, UtensilsCrossed, UserRound } from "lucide-react";
import {
  getJobViewLink,
  sendMessage,
  type CustomerJobDetail,
  type JobPaymentState,
} from "@/lib/api-service";

const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const WEEKDAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const thaiDate = (d: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  return `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${THAI_MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`;
};
const baht = (n: number) => `฿${Math.round(n).toLocaleString("th-TH")}`;
const IRIS_JOB_WEB = "https://iris-job.vercel.app";

/** same wording as the customer's own job page */
function PaymentChip({ label, amount, state }: { label: string; amount: number | null; state: JobPaymentState }) {
  if (!amount || amount <= 0) return null;
  const look =
    state.status === "paid"
      ? { text: "ชำระแล้ว", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" }
      : state.status === "reviewing"
        ? { text: "กำลังตรวจสลิป", cls: "bg-amber-50 text-amber-700 border-amber-200" }
        : { text: "รอชำระ", cls: "bg-slate-50 text-slate-600 border-slate-200" };
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] ${look.cls}`}>
      {label} {baht(amount)} · <b className="font-semibold">{look.text}</b>
    </span>
  );
}

const MENU_STATUS: Record<string, { text: string; cls: string }> = {
  confirmed: { text: "ยืนยันเมนูแล้ว", cls: "text-emerald-700" },
  submitted: { text: "ลูกค้าส่งเมนูแล้ว · รอยืนยัน", cls: "text-amber-700" },
  draft: { text: "ยังไม่ได้เลือกเมนู", cls: "text-slate-500" },
};

/**
 * One iris-job job in the customer panel — read-only mirror of the staff card
 * (payment, team lead, menu) plus "send the customer their job page" in one tap.
 * Editing stays in iris-job ("เปิดใน iris-job").
 */
export default function JobDetailCard({
  job,
  customer,
  onSent,
}: {
  job: CustomerJobDetail;
  customer: { id: string; oduserId?: string; channel?: string };
  onSent?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<"link" | "send" | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const link = async () => {
    if (job.viewUrl) return job.viewUrl;
    const { url } = await getJobViewLink(customer.id, job.pk);
    job.viewUrl = url;
    return url;
  };

  const prepareSend = async () => {
    setBusy("link");
    setNote(null);
    try {
      const url = await link();
      const when = job.due ? ` วันที่ ${thaiDate(job.due)}` : "";
      setDraft(`รายละเอียดงานของคุณลูกค้า${when} ดูได้ที่ลิงก์นี้ค่ะ 🙏\n(สถานะการชำระเงิน เมนูอาหาร และเบอร์หัวหน้าทีมวันงาน)\n${url}`);
    } catch (e: any) {
      setNote({ ok: false, text: e?.message || "สร้างลิงก์ไม่สำเร็จ" });
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!draft || !customer.oduserId || !customer.channel) return;
    setBusy("send");
    try {
      await sendMessage({ oduserId: customer.oduserId, docId: customer.id, text: draft, channel: customer.channel });
      setDraft(null);
      setNote({ ok: true, text: "ส่งลิงก์เข้าแชตแล้ว" });
      onSent?.();
    } catch (e: any) {
      setNote({ ok: false, text: e?.message || "ส่งไม่สำเร็จ" });
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    setBusy("link");
    try {
      await navigator.clipboard.writeText(await link());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e: any) {
      setNote({ ok: false, text: e?.message || "คัดลอกไม่สำเร็จ" });
    } finally {
      setBusy(null);
    }
  };

  const menuStatus = job.menu ? MENU_STATUS[job.menu.status] || MENU_STATUS.draft : null;
  const place = [job.location, job.city].filter(Boolean).join(" · ");

  return (
    <div className="bg-brand-50/50 rounded-lg px-3 py-2.5 border border-brand-100/50 space-y-1.5">
      <p className="text-[12px] font-medium text-slate-700 leading-relaxed">{job.job || "งานจัดเลี้ยง"}</p>
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px]">
        {job.due && (
          <span className="text-brand-600 font-semibold">
            📅 {thaiDate(job.due)}
            {job.eventTime ? ` ${job.eventTime}` : ""}
          </span>
        )}
        {job.jobNo && <span className="text-slate-400">{job.jobNo}</span>}
      </div>
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
        {job.type && <span>{job.type}</span>}
        {job.foodType && <span>🍽 {job.foodType}</span>}
        {!!job.guest && <span>👥 {job.guest} ท่าน</span>}
        {!!job.monk && <span>พระ {job.monk} รูป</span>}
        {place && <span>📍 {place}</span>}
        {!!job.revenue && <span>{baht(job.revenue)}</span>}
      </div>

      {/* payment, as the customer's page shows it */}
      <div className="flex flex-wrap gap-1">
        <PaymentChip label="มัดจำ" amount={job.deposit} state={job.payment.deposit} />
        <PaymentChip label="คงเหลือ" amount={job.balance} state={job.payment.balance} />
      </div>

      {job.teamLead && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
          <UserRound className="w-3 h-3 text-slate-400" />
          หัวหน้าทีมวันงาน <b className="font-medium text-slate-700">{job.teamLead.name}</b>
          <a href={`tel:${job.teamLead.phone}`} className="inline-flex items-center gap-0.5 text-brand-600 hover:underline">
            <Phone className="w-3 h-3" />
            {job.teamLead.phone}
          </a>
        </div>
      )}

      {job.menu && (
        <div className="rounded-md bg-white/70 border border-slate-200/70">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="w-full flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-left"
            aria-expanded={menuOpen}
          >
            <UtensilsCrossed className="w-3 h-3 text-slate-400 shrink-0" />
            <span className="text-slate-700 font-medium">
              {job.menu.setLabel || "เมนู"}
              {job.menu.setLabel?.startsWith("บุฟเฟต์") ? ` · ${job.menu.dishCount} อย่าง` : ""}
            </span>
            {menuStatus && <span className={`ml-auto ${menuStatus.cls}`}>{menuStatus.text}</span>}
            <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform ${menuOpen ? "rotate-180" : ""}`} />
          </button>
          {menuOpen && (
            <div className="px-2 pb-2 space-y-1.5 text-[11px] text-slate-600">
              {job.menu.sections.length === 0 ? (
                <div className="text-slate-400">ยังไม่มีรายการอาหาร</div>
              ) : (
                job.menu.sections.map((s, i) => (
                  <div key={i}>
                    {s.title && <div className="text-[10px] font-semibold text-slate-500">{s.title}</div>}
                    <ul className="list-disc pl-4">
                      {s.items.map((it, j) => (
                        <li key={j}>{it}</li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
              {job.menu.note && <div className="text-slate-500">หมายเหตุ: {job.menu.note}</div>}
              <div className="text-[10px] text-slate-400">
                {job.menu.open ? "เปิดให้ลูกค้าเลือกเมนูเองอยู่" : "ปิดการเลือกเมนูของลูกค้า"}
                {job.menu.lockAt
                  ? ` · แก้ได้ถึง ${thaiDate(new Date(new Date(job.menu.lockAt).getTime() + 7 * 3600e3 - 86400e3).toISOString().slice(0, 10))}`
                  : ""}
              </div>
            </div>
          )}
        </div>
      )}

      {draft !== null ? (
        <div className="rounded-md border border-brand-200 bg-white p-2 space-y-1.5">
          <div className="text-[10px] text-slate-500">ข้อความที่จะส่งเข้าแชต</div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={4}
            className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-brand-300"
          />
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setDraft(null)} className="rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-100">
              ยกเลิก
            </button>
            <button
              onClick={send}
              disabled={busy === "send" || !draft.trim() || !customer.oduserId}
              className="inline-flex items-center gap-1 rounded bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {busy === "send" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
              ส่ง
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            onClick={prepareSend}
            disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-md bg-white border border-brand-200 px-2 py-1 text-[10px] font-medium text-brand-600 hover:bg-brand-50 disabled:opacity-50"
            title="ส่งลิงก์หน้างานของลูกค้า (ดูสถานะชำระเงิน เมนู หัวหน้าทีม) เข้าแชตนี้"
          >
            {busy === "link" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
            ส่งลิงก์หน้างาน
          </button>
          <button
            onClick={copy}
            disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] text-slate-500 hover:bg-white disabled:opacity-50"
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copied ? "คัดลอกแล้ว" : "คัดลอกลิงก์"}
          </button>
          <a
            href={`${IRIS_JOB_WEB}/jobs/${encodeURIComponent(job.id)}`}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] text-slate-500 hover:bg-white"
          >
            <ExternalLink className="w-3 h-3" /> เปิดใน iris-job
          </a>
        </div>
      )}
      {note && <div className={`text-[10px] ${note.ok ? "text-emerald-600" : "text-red-600"}`}>{note.text}</div>}
    </div>
  );
}
