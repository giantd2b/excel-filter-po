// เติมบุญ booking checkout (/booking, merit packages). Same BookingForm, calc() and submitBooking()
// as the classic Wizard — only the navigation and presentation differ:
//   imported flow (valid selection arrived in the link): รายละเอียดงาน → บริการเพิ่มเติม → ยืนยัน
//   direct flow:  รายละเอียด → แพ็กเกจ → พระและอาหาร → บริการเพิ่มเติม → ยืนยัน
import { useEffect, useRef, useState } from 'react';
import {
  DISCOUNTS,
  MAX_ADDON_QTY,
  MONK_OPTIONS,
  MONK_TRANSPORT_OPTIONS,
  PKGS,
  SERVICE_AREA_TEXT,
  addonQuantity,
  applicableAddons,
  baht,
  compareRows,
  featuresFor,
  isServiceProvince,
  monkArrangementOf,
  occasionsFor,
  pkgById,
  startPrice,
  timeOptsFor,
  type PkgKind,
} from '../data/packages';
import AreaSearch from '../components/AreaSearch';
import { FLOOR_OPTIONS } from '../components/AddressFields';
import Icon, { type IconName } from '../components/Icon';
import { calc, finalizeForm, formForPackage, summary, tentRecommendation, type BookingForm, type CalcResult } from '../lib/calc';
import { activeFeatures, addonLines, arrangementLine, includedTent, selectionLine, timeShort } from '../lib/active';
import { submitBooking } from '../lib/api';
import { daysUntil, fmtThaiDateLong, todayIso } from '../lib/date';
import type { PresetGap } from '../lib/preset';
import { PRIVACY_URL } from '../lib/site';
import type { SavedBooking } from '../App';

export type CheckoutFlow = 'imported' | 'direct';
type StepKey = 'details' | 'package' | 'config' | 'addons' | 'contact';
type Field = 'date' | 'area' | 'name' | 'phone' | 'billingName' | 'billingLine' | 'billingArea' | '';

const FLOW_STEPS: Record<CheckoutFlow, { key: StepKey; label: string }[]> = {
  imported: [
    { key: 'details', label: 'รายละเอียดงาน' },
    { key: 'addons', label: 'บริการเสริม' },
    { key: 'contact', label: 'ยืนยันข้อมูล' },
  ],
  direct: [
    { key: 'details', label: 'รายละเอียด' },
    { key: 'package', label: 'แพ็กเกจ' },
    { key: 'config', label: 'พระและอาหาร' },
    { key: 'addons', label: 'บริการเสริม' },
    { key: 'contact', label: 'ยืนยัน' },
  ],
};
const HEAD: Record<StepKey, [string, string]> = {
  details: ['รายละเอียดงานของคุณ', 'แจ้งวัน เวลา และสถานที่จัดงาน เพื่อให้ทีมงานตรวจสอบคิวและประเมินราคา'],
  package: ['เลือกแพ็กเกจที่เหมาะกับงานของคุณ', 'แตะการ์ดเพื่อเลือก ดูรายละเอียดเต็มได้ในแต่ละการ์ด'],
  config: ['พระสงฆ์และอาหาร', 'เลือกจำนวนพระ การนิมนต์ และอาหารสำหรับแขก'],
  addons: ['บริการเพิ่มเติม', 'เลือกบริการเพิ่มเติมได้ตามความเหมาะสม หรือข้ามขั้นตอนนี้ได้เลย'],
  contact: ['ข้อมูลติดต่อและยืนยัน', 'ตรวจสอบรายละเอียด แล้วส่งคำขอใบเสนอราคา'],
};
export const checkoutStepCount = (flow: CheckoutFlow) => FLOW_STEPS[flow].length;

const OCCASION_ICON: Record<string, IconName> = {
  'ทำบุญขึ้นบ้านใหม่': 'home',
  'ทำบุญบริษัท / เปิดกิจการ': 'building',
  'ทำบุญวันเกิด': 'gift',
  'ทำบุญอุทิศส่วนกุศล': 'heart',
  'ทำบุญบ้าน / ครบรอบ': 'calendar',
};
const ADDON_ICON: Record<string, IconName> = { stage: 'stage', tent: 'tent', tentSmall: 'tent', drape: 'drape', almsround: 'bowl' };
const GAP_TEXT: Record<PresetGap, string> = { food: 'รูปแบบอาหาร', count: 'จำนวนแขกหรือโต๊ะ', monks: 'จำนวนพระ' };

interface Props {
  form: BookingForm;
  setForm: (f: BookingForm) => void;
  flow: CheckoutFlow;
  /** parts of the link's selection that were missing/invalid and still need the customer's confirmation */
  gaps: PresetGap[];
  onGapsCleared: () => void;
  step: number;
  onStep: (step: number) => void;
  onBack: () => void;
  onExit: () => void;
  onDone: (saved: SavedBooking) => void;
  linkRef?: string | null;
}

type SetForm = (f: BookingForm) => void;

/** − n + with a typed value; commits on blur/Enter and clamps to [min, max] */
function Qty({ value, onChange, min, max, step = 1, label, unit, small }: { value: number; onChange: (n: number) => void; min: number; max: number; step?: number; label: string; unit?: string; small?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const commit = () => {
    if (draft !== null) {
      const n = Number(draft);
      if (draft.trim() !== '' && Number.isFinite(n)) onChange(clamp(n));
      setDraft(null);
    }
  };
  return (
    <div className={`tb-qty${small ? ' tb-qty--sm' : ''}`} role="group" aria-label={label}>
      <button type="button" aria-label={`ลด${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>
        <Icon name="minus" size={18} stroke={2.5} />
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        enterKeyHint="done"
        aria-label={unit ? `${label} (${unit})` : label}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <button type="button" aria-label={`เพิ่ม${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>
        <Icon name="plus" size={18} stroke={2.5} />
      </button>
    </div>
  );
}

function PriceRows({ c, f }: { c: CalcResult; f: BookingForm }) {
  return (
    <>
      <div className="tb-rows">
        {c.rows.map((r, i) => (
          <div key={r.k} className={r.v.startsWith('−') ? 'is-off' : undefined}>
            <span>{i === 0 && r.k.startsWith('ราคาแพ็กเกจ') ? r.k.replace('ราคาแพ็กเกจ', c.pkg.name) : r.k}</span>
            <span>{r.v}</span>
          </div>
        ))}
        {f.wantVat && (
          <div>
            <span>ภาษีมูลค่าเพิ่ม 7%</span>
            <span>+{baht(c.vat)}</span>
          </div>
        )}
      </div>
      <div className="tb-total">
        <span style={{ fontWeight: 600 }}>{f.wantVat ? 'รวมทั้งสิ้น (รวม VAT 7%)' : 'ราคาประเมิน (ยังไม่รวม VAT)'}</span>
        <span className="tb-price">
          {baht(f.wantVat ? c.grandTotal : c.total)} <small>บาท</small>
        </span>
      </div>
    </>
  );
}

/** package cards + comparison — the direct flow's step and the top of the edit sheet */
function PackagePicker({ f, setForm }: { f: BookingForm; setForm: SetForm }) {
  const pkg = pkgById(f.pkg);
  const kind: PkgKind = pkg.kind === 'ceremony' ? 'ceremony' : 'full';
  const list = PKGS.filter((p) => p.line === 'merit' && p.kind === kind);
  const pickKind = (k: PkgKind) => {
    if (k === kind) return;
    const of = PKGS.filter((p) => p.line === 'merit' && p.kind === k);
    setForm(formForPackage(f, (k === 'ceremony' ? of[1] : of[0]).id));
  };
  const rows = compareRows(kind);
  return (
    <div className="tb-stack" style={{ gap: 12 }}>
      <div className="tb-seg" role="group" aria-label="ประเภทแพ็กเกจ">
        {(
          [
            ['full', 'พิธีสงฆ์พร้อมเลี้ยงแขก'],
            ['ceremony', 'พิธีสงฆ์อย่างเดียว'],
          ] as [PkgKind, string][]
        ).map(([k, label]) => (
          <button type="button" key={k} className="tb-opt tb-opt--center" aria-pressed={kind === k} onClick={() => pickKind(k)}>
            {label}
          </button>
        ))}
      </div>
      {list.map((p) => {
        const on = p.id === f.pkg;
        const est = calc(formForPackage(f, p.id)).total;
        return (
          <div key={p.id} className={`tb-pkg${on ? ' is-on' : ''}`}>
            <button type="button" className="tb-pkg-pick" aria-pressed={on} onClick={() => setForm(formForPackage(f, p.id))}>
              <div className="tb-pkg-top">
                <span className="tb-radio">
                  <Icon name="check" size={14} stroke={3} />
                </span>
                <div style={{ flex: 1 }}>
                  <div className="tb-pkg-name">
                    {p.name}
                    {p.badge && <span className="tb-badge">{p.badge}</span>}
                  </div>
                  <div className="tb-sum-line">{p.fit}</div>
                </div>
              </div>
              <div className="tb-pkg-price">
                <span className="tb-sum-line">{p.kind === 'full' ? `เริ่มต้น ${baht(startPrice(p))} บาท` : 'ราคาแพ็กเกจ'}</span>
                <span>
                  <span className="tb-sum-line">{p.kind === 'full' ? 'ประเมินตามที่เลือก ' : ''}</span>
                  <b>{baht(p.kind === 'full' ? est : startPrice(p))}</b> <span className="tb-sum-line">บาท</span>
                </span>
              </div>
              <ul className="tb-ticks">
                {p.diff.map((d) => (
                  <li key={d}>
                    <Icon name="check" size={14} stroke={3} />
                    <span>{d}</span>
                  </li>
                ))}
              </ul>
            </button>
            <details className="tb-acc">
              <summary>
                ดูสิ่งที่ได้รับทั้งหมด
                <Icon name="down" size={18} />
              </summary>
              <div className="tb-acc-body">
                <dl className="tb-dl">
                  {featuresFor(p, f.monks).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
                {p.kind === 'full' && (
                  <p className="tb-hint">
                    บุฟเฟต์: {p.buffet!.tiers.map((t) => `${t[0]} ท่าน ${baht(t[1])}`).join(' · ')} · เพิ่มท่านละ {baht(p.buffet!.extra)}
                    <br />
                    โต๊ะจีน: {p.table!.tiers.map((t) => `${t[0]} โต๊ะ ${baht(t[1])}`).join(' · ')} · เพิ่มโต๊ะละ {baht(p.table!.extra)}
                  </p>
                )}
              </div>
            </details>
          </div>
        );
      })}
      <details className="tb-acc tb-acc--box">
        <summary>
          เปรียบเทียบแพ็กเกจ
          <Icon name="down" size={18} />
        </summary>
        <div className="tb-acc-body">
          <div className="tb-compare" role="region" aria-label="ตารางเปรียบเทียบแพ็กเกจ" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">รายการ</th>
                  {list.map((p) => (
                    <th scope="col" key={p.id}>
                      {p.short}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    {r.values.map((v, i) => (
                      <td key={i}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="tb-hint">เลื่อนตารางไปทางขวาเพื่อดูครบทุกแพ็กเกจ</p>
        </div>
      </details>
    </div>
  );
}

/** monks, who invites/brings them, food type and party size — the direct flow's step and the edit sheet */
function MonkFood({ f, setForm, gaps }: { f: BookingForm; setForm: SetForm; gaps: PresetGap[] }) {
  const pkg = pkgById(f.pkg);
  const hasFood = pkg.kind === 'full';
  const table = f.foodMode === 'table';
  const arrangement = monkArrangementOf(f);
  const flag = (g: PresetGap) => (gaps.includes(g) ? <span className="tb-badge">กรุณาตรวจสอบ</span> : null);
  const tentTip = tentRecommendation(f);
  return (
    <div className="tb-stack">
      <div>
        <span className="tb-label" id="co-monks">
          จำนวนพระสงฆ์ {flag('monks')}
        </span>
        <div className="tb-opts tb-opts--2" role="radiogroup" aria-labelledby="co-monks">
          {[...MONK_OPTIONS]
            .sort((a, b) => b.monks - a.monks)
            .map((o) => (
              <button type="button" key={o.monks} role="radio" aria-checked={f.monks === o.monks} className="tb-opt" onClick={() => setForm({ ...f, monks: o.monks })}>
                <span>
                  {o.monks} รูป
                  <small>{o.discount > 0 ? `ลด ${baht(o.discount)} บาท` : o.note || 'ราคาแพ็กเกจ'}</small>
                </span>
                <span className="tick">
                  <Icon name="check" size={12} stroke={3.5} />
                </span>
              </button>
            ))}
        </div>
      </div>
      <div>
        <span className="tb-label" id="co-arr">
          การนิมนต์และรับ-ส่งพระ
        </span>
        <div className="tb-opts" role="radiogroup" aria-labelledby="co-arr">
          {MONK_TRANSPORT_OPTIONS.map((o) => (
            <button
              type="button"
              key={o.id}
              role="radio"
              aria-checked={arrangement === o.id}
              className="tb-opt"
              onClick={() => setForm({ ...f, selfInvite: o.selfInvite, selfTransport: o.selfTransport })}
            >
              <span style={{ flex: 1 }}>
                {o.label}
                <small>{o.sub}</small>
              </span>
              {o.selfTransport && <span className="off">ลด {baht(DISCOUNTS.selfTransport)}</span>}
              <span className="tick" style={{ marginLeft: o.selfTransport ? 0 : 'auto' }}>
                <Icon name="check" size={12} stroke={3.5} />
              </span>
            </button>
          ))}
        </div>
      </div>
      {hasFood ? (
        <>
          <div>
            <span className="tb-label" id="co-food">
              อาหารสำหรับแขก {flag('food')}
            </span>
            <div className="tb-opts tb-opts--2" role="radiogroup" aria-labelledby="co-food">
              {(
                [
                  ['buffet', 'บุฟเฟต์', 'คิดตามจำนวนแขก', 'utensils'],
                  ['table', 'โต๊ะจีน', 'คิดตามจำนวนโต๊ะ', 'table'],
                ] as ['buffet' | 'table', string, string, IconName][]
              ).map(([id, label, sub, icon]) => (
                <button type="button" key={id} role="radio" aria-checked={f.foodMode === id} className="tb-opt" onClick={() => setForm({ ...f, foodMode: id })}>
                  <span className="ico">
                    <Icon name={icon} size={22} />
                  </span>
                  <span>
                    {label}
                    <small>{sub}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="tb-label">
              {table ? 'จำนวนโต๊ะจีน' : 'จำนวนแขก'} {flag('count')}
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {table ? (
                <Qty label="จำนวนโต๊ะ" unit="โต๊ะ" value={f.tables} min={8} max={200} onChange={(n) => setForm({ ...f, tables: n })} />
              ) : (
                <Qty label="จำนวนแขก" unit="ท่าน" value={f.guests} min={20} max={1000} step={10} onChange={(n) => setForm({ ...f, guests: n })} />
              )}
              <div className="tb-presets" role="group" aria-label={table ? 'จำนวนโต๊ะที่เลือกบ่อย' : 'จำนวนแขกที่เลือกบ่อย'} style={{ minWidth: 168 }}>
                {(table ? [8, 10, 15, 20] : [20, 30, 40, 50]).map((n) => (
                  <button type="button" key={n} aria-pressed={(table ? f.tables : f.guests) === n} onClick={() => setForm(table ? { ...f, tables: n } : { ...f, guests: n })}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="tb-hint">
              {table ? 'หน่วยเป็นโต๊ะ · เริ่มต้น 8 โต๊ะ สำหรับแขก 60 ท่านขึ้นไป' : 'หน่วยเป็นท่าน · เริ่มต้น 20 ท่าน'} · รวมโต๊ะ เก้าอี้ และ{includedTent(f)}
            </div>
            {tentTip && (
              <div className="tb-note tb-note--warn" style={{ marginTop: 8 }}>
                {tentTip} (เลือกได้ในขั้นตอนบริการเพิ่มเติม)
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="tb-note">แพ็กเกจนี้เป็นพิธีสงฆ์พร้อมอาหารถวายพระ ไม่รวมอาหารเลี้ยงแขก หากต้องการเลี้ยงแขกด้วย เลือกแพ็กเกจ "พิธีสงฆ์พร้อมเลี้ยงแขก"</div>
      )}
    </div>
  );
}

export default function Checkout({ form: f, setForm, flow, gaps, onGapsCleared, step, onStep, onBack, onExit, onDone, linkRef }: Props) {
  const steps = FLOW_STEPS[flow];
  const idx = Math.min(step, steps.length - 1);
  const key = steps[idx].key;
  const last = idx === steps.length - 1;
  const pkg = pkgById(f.pkg);
  const c = calc(f);
  const shown = f.wantVat ? c.grandTotal : c.total;

  const [err, setErr] = useState<{ msg: string; field: Field }>({ msg: '', field: '' });
  const [submitting, setSubmitting] = useState(false);
  // state alone lags a render behind — two taps in the same frame would both pass the check
  const sending = useRef(false);
  const [barOpen, setBarOpen] = useState(false);
  const [sumOpen, setSumOpen] = useState(false);
  // billing details stay folded while they are the defaults (individual, no VAT, same address)
  const [billOpen, setBillOpen] = useState(() => !f.sameName || !f.sameAddress || f.wantVat);
  const [sheet, setSheet] = useState<BookingForm | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const patch = (p: Partial<BookingForm>) => {
    setForm({ ...f, ...p });
    if (err.msg) setErr({ msg: '', field: '' });
  };
  const fail = (msg: string, field: Field) => {
    setErr({ msg, field });
    if (field) {
      // after the message renders: move focus to the field and bring it clear of the action bar
      setTimeout(() => {
        const el = document.getElementById(`co-${field}`);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 0);
    }
  };
  const errOf = (field: Field) =>
    err.field === field && err.msg ? (
      <div className="tb-err" role="alert" id={`co-${field}-err`}>
        {err.msg}
      </div>
    ) : null;
  const inv = (field: Field) => (err.field === field ? { 'aria-invalid': true as const, 'aria-describedby': `co-${field}-err` } : {});

  // each step opens at the top, with its bar/summary panels closed
  useEffect(() => {
    setBarOpen(false);
    setSumOpen(false);
    setErr({ msg: '', field: '' });
  }, [idx]);

  // edit sheet: lock the page behind it, Escape closes, focus returns to the opener
  useEffect(() => {
    if (!sheet) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheet(null);
    };
    window.addEventListener('keydown', onKey);
    sheetRef.current?.focus();
    return () => {
      document.documentElement.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
      openerRef.current?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!sheet]);
  const openSheet = (e?: { currentTarget: HTMLElement }) => {
    openerRef.current = e?.currentTarget ?? null;
    setSheet(f);
  };
  const saveSheet = () => {
    if (!sheet) return;
    setForm(sheet);
    onGapsCleared();
    setSheet(null);
    setErr({ msg: '', field: '' });
  };

  const outOfArea = `สถานที่จัดงานอยู่นอกพื้นที่บริการ — เรารับจัดงานใน ${SERVICE_AREA_TEXT} กรุณาเลือกตำบลจากรายการ หรือติดต่อทีมงานทาง LINE`;
  const next = async () => {
    if (key === 'details') {
      if (!f.date) return fail('กรุณาเลือกวันที่จัดงาน', 'date');
      if (f.date < todayIso()) return fail('วันที่จัดงานผ่านมาแล้ว กรุณาเลือกวันที่ใหม่', 'date');
      if (!f.tambon || !f.province) return fail(f.areaQuery.trim() ? 'กรุณาเลือกตำบลจากรายการที่แนะนำ' : 'กรุณาพิมพ์ชื่อตำบลของสถานที่จัดงาน แล้วเลือกจากรายการ', 'area');
      if (!isServiceProvince(f.province)) return fail(outOfArea, 'area');
      if (gaps.length) {
        setErr({ msg: `กรุณาตรวจสอบ${gaps.map((g) => GAP_TEXT[g]).join(' และ')}ก่อนดำเนินการต่อ`, field: '' });
        return openSheet();
      }
    }
    if (key === 'contact') {
      if (!f.name.trim()) return fail('กรุณากรอกชื่อผู้ติดต่อ', 'name');
      if (!/[0-9]{9,}/.test(f.phone.replace(/[^0-9]/g, ''))) return fail('กรุณาตรวจสอบหมายเลขโทรศัพท์ (9-10 หลัก)', 'phone');
      if (!f.sameName || !f.sameAddress) setBillOpen(true);
      if (!f.sameName && !f.billingName.trim()) return fail('กรุณากรอกชื่อที่ต้องการให้ระบุในใบเสนอราคา', 'billingName');
      if (!f.sameAddress && !f.billingLine.trim()) return fail('กรุณากรอกที่อยู่สำหรับออกใบเสนอราคา (บ้านเลขที่ / หมู่ / ถนน)', 'billingLine');
      if (!f.sameAddress && (!f.billingTambon || !f.billingProvince)) return fail('กรุณาเลือกตำบลของที่อยู่ออกใบเสนอราคาจากรายการที่แนะนำ', 'billingArea');
      if (sending.current) return;
      sending.current = true;
      setSubmitting(true);
      setErr({ msg: '', field: '' });
      try {
        const final = finalizeForm(f, 'event');
        const result = await submitBooking(final, linkRef);
        onDone({
          code: result.code,
          total: result.grandTotal ?? result.estimatedTotal,
          quotationUrl: result.quotationUrl || null,
          quotationDocNo: result.quotationDocNo || null,
          rows: summary(final),
          f: final,
        });
      } catch (e) {
        setErr({ msg: `${e instanceof Error ? e.message : 'ส่งข้อมูลไม่สำเร็จ'} — ข้อมูลที่กรอกยังอยู่ครบ กดส่งอีกครั้งได้เลย`, field: '' });
      } finally {
        sending.current = false;
        setSubmitting(false);
      }
      return;
    }
    setErr({ msg: '', field: '' });
    onStep(idx + 1);
    window.scrollTo(0, 0);
  };
  const back = () => (idx === 0 ? onExit() : onBack());

  const days = f.date ? daysUntil(f.date) : null;
  const addons = applicableAddons(f.pkg);
  const picked = addonLines(f);
  const tentReason = tentRecommendation(f);
  const placeLine = [f.venue, f.tambon && (f.province === 'กรุงเทพฯ' ? 'แขวง' : 'ต.') + f.tambon, f.amphoe && (f.province === 'กรุงเทพฯ' ? f.amphoe : 'อ.' + f.amphoe), f.province && 'จ.' + f.province, f.zip]
    .filter(Boolean)
    .join(' ');
  const floorPreset = FLOOR_OPTIONS.includes(f.floor);
  const showPrice = !(flow === 'direct' && key === 'details');
  const act = activeFeatures(f);

  const summaryCard = (expanded: boolean, collapsible: boolean) => (
    <section className="tb-sum" aria-label="แพ็กเกจที่คุณเลือก">
      {collapsible && !expanded ? (
        <button type="button" className="tb-sum-toggle" aria-expanded={false} onClick={() => setSumOpen(true)}>
          <span style={{ flex: 1 }}>
            <span className="tb-eyebrow">แพ็กเกจที่คุณเลือก</span>
            <span className="tb-sum-name" style={{ display: 'block', fontSize: 16.5 }}>
              {pkg.name}
            </span>
            <span className="tb-sum-line" style={{ display: 'block' }}>
              {selectionLine(f)}
            </span>
          </span>
          <Icon name="down" size={20} />
        </button>
      ) : (
        <>
          <div className="tb-sum-head">
            <img src={pkg.img} alt="" loading="lazy" />
            <div style={{ flex: 1 }}>
              <div className="tb-eyebrow">แพ็กเกจที่คุณเลือก</div>
              <div className="tb-sum-name">{pkg.name}</div>
              <div className="tb-sum-line">{selectionLine(f)}</div>
              <div className="tb-sum-line">{arrangementLine(f)}</div>
              {picked.length > 0 && <div className="tb-sum-line">เพิ่ม: {picked.join(' · ')}</div>}
            </div>
          </div>
          <div className="tb-sum-foot">
            <div>
              <div className="tb-sum-line">ราคาประเมินเบื้องต้น{f.wantVat ? ' (รวม VAT)' : ''}</div>
              <div className="tb-price">
                {baht(shown)} <small>บาท</small>
              </div>
            </div>
            <button type="button" className="tb-link" onClick={openSheet}>
              <Icon name="edit" size={15} />
              แก้ไขแพ็กเกจ
            </button>
          </div>
        </>
      )}
    </section>
  );

  return (
    <div className="tb">
      <nav aria-label="ขั้นตอนการขอใบเสนอราคา">
        <ol className="tb-steps">
          {steps.map((s, i) => {
            const state = i < idx ? 'is-done' : i === idx ? 'is-now' : '';
            return (
              <li key={s.key} className={state}>
                <button
                  type="button"
                  className="tb-step"
                  disabled={i >= idx}
                  aria-current={i === idx ? 'step' : undefined}
                  aria-label={`ขั้นตอนที่ ${i + 1} ${s.label}${i < idx ? ' (เสร็จแล้ว แตะเพื่อกลับไปแก้ไข)' : i === idx ? ' (ขั้นตอนปัจจุบัน)' : ''}`}
                  onClick={() => onStep(i)}
                >
                  <span className="dot">{i < idx ? <Icon name="check" size={14} stroke={3} /> : i + 1}</span>
                  {s.label}
                </button>
              </li>
            );
          })}
        </ol>
        <div className="tb-stepcount">
          ขั้นตอนที่ {idx + 1} จาก {steps.length}
        </div>
      </nav>

      <div className="tb-wrap">
        <div className="tb-grid">
          <div>
            {key !== 'contact' && (flow === 'imported' || key === 'addons') && <div className="tb-only-mobile">{summaryCard(key === 'details' || sumOpen, key !== 'details')}</div>}

            <h1 className="tb-title">{HEAD[key][0]}</h1>
            {key === 'contact' ? <div style={{ height: 12 }} /> : <p className="tb-lead">{HEAD[key][1]}</p>}

            {key === 'details' && (
              <div className="tb-stack">
                {gaps.length > 0 && (
                  <div className="tb-note tb-note--warn" role="status">
                    ลิงก์ที่เปิดมายังไม่ได้ระบุ{gaps.map((g) => GAP_TEXT[g]).join(' และ')}ให้ครบ{' '}
                    <button type="button" className="tb-link" onClick={openSheet}>
                      ตรวจสอบตอนนี้
                    </button>
                  </div>
                )}
                <div>
                  <span className="tb-label" id="co-occ">
                    ประเภทงานบุญ
                  </span>
                  <div className="tb-opts tb-opts--2" role="radiogroup" aria-labelledby="co-occ">
                    {occasionsFor('merit').map((o) => (
                      <button type="button" key={o} role="radio" aria-checked={f.occasion === o} className="tb-opt" onClick={() => patch({ occasion: o })}>
                        <span className="ico">
                          <Icon name={OCCASION_ICON[o] ?? 'spark'} size={20} />
                        </span>
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="tb-label" htmlFor="co-date">
                    วันที่จัดงาน
                  </label>
                  <input id="co-date" className="tb-input" type="date" min={todayIso()} value={f.date} onChange={(e) => patch({ date: e.target.value })} {...inv('date')} />
                  {f.date && !errOf('date') && (
                    <div className="tb-hint" style={{ color: 'var(--tb-ink)', fontWeight: 500 }}>
                      {fmtThaiDateLong(f.date)}
                    </div>
                  )}
                  {errOf('date')}
                  {days !== null && days >= 0 && days <= 3 && (
                    <div className="tb-note tb-note--warn" style={{ marginTop: 8 }}>
                      งานอีก {days === 0 ? 'ไม่ถึง 1' : days} วัน — ส่งคำขอได้ตามปกติ แต่คิวพระและทีมงานอาจเต็ม แนะนำทัก LINE หรือโทรหาทีมงานเพื่อเช็กคิวด่วน
                    </div>
                  )}
                </div>
                <div>
                  <span className="tb-label" id="co-time">
                    ช่วงเวลาพิธี
                  </span>
                  <div className="tb-opts tb-opts--2" role="radiogroup" aria-labelledby="co-time">
                    {timeOptsFor('merit').map((t, i) => (
                      <button type="button" key={t.v} role="radio" aria-checked={f.time === t.v} className="tb-opt" style={{ alignItems: 'flex-start' }} onClick={() => patch({ time: t.v })}>
                        <span className="ico" style={{ marginTop: 2 }}>
                          <Icon name={i === 0 ? 'sunrise' : 'sun'} size={20} />
                        </span>
                        <span>
                          {t.label}
                          {t.sub.split(' · ').map((line) => (
                            <small key={line}>{line}</small>
                          ))}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div id={f.tambon ? 'co-area' : undefined} tabIndex={f.tambon ? -1 : undefined}>
                  <AreaSearch
                    form={f}
                    setForm={(nf) => {
                      setForm(nf);
                      setErr({ msg: '', field: '' });
                    }}
                    scope="event"
                    variant="compact"
                    label="สถานที่จัดงาน"
                    inputId="co-area"
                    invalid={err.field === 'area'}
                  />
                  {errOf('area')}
                </div>
              </div>
            )}

            {key === 'package' && <PackagePicker f={f} setForm={(nf) => setForm(nf)} />}
            {key === 'config' && <MonkFood f={f} setForm={(nf) => setForm(nf)} gaps={[]} />}

            {key === 'addons' && (
              <div className="tb-stack" style={{ gap: 10 }}>
                {addons.length === 0 && <div className="tb-note">แพ็กเกจนี้รวมทุกอย่างที่จำเป็นไว้แล้ว หากต้องการรายการพิเศษ ระบุในช่องรายละเอียดเพิ่มเติมขั้นตอนถัดไป ทีมงานจะเสนอราคาให้</div>}
                {addons.map((a) => {
                  const on = f.addons.includes(a.id);
                  const qty = addonQuantity(a, f);
                  const tip = a.id === 'tent' ? tentReason : null;
                  return (
                    <div key={a.id} className={`tb-addon${on ? ' is-on' : ''}`}>
                      <div className="tb-addon-ico">
                        <Icon name={ADDON_ICON[a.id] ?? 'spark'} size={26} stroke={1.8} />
                      </div>
                      <div>
                        <div className="tb-addon-name">
                          {a.label}
                          {tip && <span className="tb-badge">แนะนำ</span>}
                        </div>
                        <div className="tb-addon-sub">{a.sub.replace(/ · หลังละ$/, '')}</div>
                        <div className="tb-addon-price">
                          +{baht(a.price)} บาท{a.multi ? ' / หลัง' : ''}
                          {a.multi && on && qty > 1 ? ` · รวม ${baht(a.price * qty)}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="tb-switch"
                        aria-pressed={on}
                        aria-label={`${on ? 'นำออก' : 'เพิ่ม'} ${a.label}`}
                        onClick={() => patch({ addons: on ? f.addons.filter((x) => x !== a.id) : [...f.addons, a.id] })}
                      >
                        {on ? (
                          <>
                            <Icon name="check" size={15} stroke={3} />
                            เลือกแล้ว
                          </>
                        ) : (
                          'เพิ่ม'
                        )}
                      </button>
                      {(tip || (a.multi && on)) && (
                        <div style={{ gridColumn: '1 / -1' }}>
                          {a.multi && on && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span className="tb-sum-line">จำนวน</span>
                              <Qty small label={`จำนวน${a.label}`} unit="หลัง" value={qty} min={1} max={MAX_ADDON_QTY} onChange={(n) => patch({ addonQty: { ...f.addonQty, [a.id]: n } })} />
                              <span className="tb-sum-line">หลัง</span>
                            </div>
                          )}
                          {tip && <div className="tb-hint">{tip}</div>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {key === 'contact' && (
              <div className="tb-stack" style={{ gap: 20 }}>
                <section className="tb-stack" style={{ gap: 14 }} aria-labelledby="co-s-a">
                  <h2 className="tb-h3" id="co-s-a">
                    ข้อมูลผู้ติดต่อ
                  </h2>
                  <div>
                    <label className="tb-label" htmlFor="co-name">
                      ชื่อผู้ติดต่อ
                    </label>
                    <input id="co-name" className="tb-input" type="text" autoComplete="name" placeholder="ชื่อ - นามสกุล" value={f.name} onChange={(e) => patch({ name: e.target.value })} {...inv('name')} />
                    {errOf('name')}
                  </div>
                  <div>
                    <label className="tb-label" htmlFor="co-phone">
                      เบอร์โทรศัพท์
                    </label>
                    <input id="co-phone" className="tb-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="08X-XXX-XXXX" value={f.phone} onChange={(e) => patch({ phone: e.target.value })} {...inv('phone')} />
                    {errOf('phone')}
                  </div>
                </section>

                <section className="tb-stack" style={{ gap: 14 }} aria-labelledby="co-s-b">
                  <h2 className="tb-h3" id="co-s-b">
                    สถานที่จัดงาน
                  </h2>
                  <div className="tb-place">
                    <Icon name="pin" size={18} />
                    <div style={{ flex: 1 }}>
                      <b>{(f.province === 'กรุงเทพฯ' ? 'แขวง' : 'ต.') + f.tambon}</b>
                      <span>{[f.amphoe && (f.province === 'กรุงเทพฯ' ? f.amphoe : 'อ.' + f.amphoe), f.province && 'จ.' + f.province, f.zip].filter(Boolean).join(' · ')}</span>
                    </div>
                    <button type="button" className="tb-link" onClick={() => onStep(0)}>
                      แก้ไข
                    </button>
                  </div>
                  <div>
                    <label className="tb-label" htmlFor="co-venue">
                      บ้านเลขที่ / หมู่ / ถนน หรือชื่อสถานที่จัดงาน
                    </label>
                    <input id="co-venue" className="tb-input" type="text" autoComplete="address-line1" placeholder="เช่น 99/1 ม.5 ถ.สุขุมวิท หรือ ศาลาวัด" value={f.venue} onChange={(e) => patch({ venue: e.target.value })} />
                  </div>
                  <div>
                    <span className="tb-label" id="co-floor">
                      ชั้นที่จัดงาน
                    </span>
                    <div className="tb-presets" role="radiogroup" aria-labelledby="co-floor">
                      {FLOOR_OPTIONS.map((o) => (
                        <button type="button" key={o} role="radio" aria-checked={f.floor === o} aria-pressed={f.floor === o} aria-label={o} style={{ padding: 0 }} onClick={() => patch({ floor: o })}>
                          {o.replace(' ขึ้นไป', '+')}
                        </button>
                      ))}
                      <button type="button" role="radio" aria-checked={!floorPreset} aria-pressed={!floorPreset} style={{ padding: 0 }} onClick={() => patch({ floor: floorPreset ? '' : f.floor })}>
                        ระบุเอง
                      </button>
                    </div>
                    {!floorPreset && <input className="tb-input" style={{ marginTop: 8 }} type="text" aria-label="ระบุชั้นที่จัดงาน" placeholder="เช่น ชั้น 5 อาคาร A มีลิฟต์" value={f.floor} onChange={(e) => patch({ floor: e.target.value })} />}
                    {f.floor !== 'ชั้น 1' && <div className="tb-hint">ชั้นที่จัดงานมีผลต่อการขนอุปกรณ์และการประเมินราคา ทีมงานจะยืนยันราคาอีกครั้ง</div>}
                  </div>
                </section>

                <section aria-labelledby="co-s-c">
                  <h2 className="tb-h3" id="co-s-c" style={{ marginBottom: 12 }}>
                    ข้อมูลสำหรับออกใบเสนอราคา
                  </h2>
                  {!billOpen ? (
                    <div className="tb-place">
                      <Icon name="info" size={18} />
                      <div style={{ flex: 1 }}>
                        <b>ออกในนามผู้ติดต่อ</b>
                        <span>ไม่รวม VAT · ที่อยู่เดียวกับสถานที่จัดงาน</span>
                      </div>
                      <button type="button" className="tb-link" aria-expanded={false} onClick={() => setBillOpen(true)}>
                        เปลี่ยน
                      </button>
                    </div>
                  ) : (
                    <div className="tb-stack" style={{ gap: 12 }}>
                      <div className="tb-opts tb-opts--2" role="radiogroup" aria-label="ออกใบเสนอราคาในนาม">
                        <button type="button" role="radio" aria-checked={f.sameName} className="tb-opt" onClick={() => !f.sameName && patch({ sameName: true })}>
                          <span>
                            บุคคลธรรมดา
                            <small>ใช้ชื่อผู้ติดต่อ</small>
                          </span>
                        </button>
                        <button type="button" role="radio" aria-checked={!f.sameName} className="tb-opt" onClick={() => f.sameName && patch({ sameName: false, wantVat: true })}>
                          <span>
                            บริษัท / นิติบุคคล
                            <small>ระบุชื่อในใบเสนอราคา</small>
                          </span>
                        </button>
                      </div>
                      {!f.sameName && (
                        <>
                          <div>
                            <label className="tb-label" htmlFor="co-billingName">
                              ชื่อบริษัท / ชื่อในใบเสนอราคา
                            </label>
                            <input id="co-billingName" className="tb-input" type="text" autoComplete="organization" placeholder="เช่น บริษัท ตัวอย่าง จำกัด" value={f.billingName} onChange={(e) => patch({ billingName: e.target.value })} {...inv('billingName')} />
                            {errOf('billingName')}
                          </div>
                          <div>
                            <label className="tb-label" htmlFor="co-taxId">
                              เลขประจำตัวผู้เสียภาษี (ไม่บังคับ)
                            </label>
                            <input id="co-taxId" className="tb-input" type="text" inputMode="numeric" placeholder="13 หลัก" value={f.taxId} onChange={(e) => patch({ taxId: e.target.value })} />
                          </div>
                        </>
                      )}
                      <div>
                        <label className="tb-check">
                          <input type="checkbox" checked={f.wantVat} onChange={(e) => patch({ wantVat: e.target.checked })} />
                          <span>
                            ต้องการใบกำกับภาษี (คิด VAT 7%)
                            <small>{f.wantVat ? 'ราคาบวกภาษีมูลค่าเพิ่ม 7% และใบเสนอราคาแสดง VAT' : 'ไม่เลือก = ราคาไม่รวม VAT และไม่ออกใบกำกับภาษี'}</small>
                          </span>
                        </label>
                        <label className="tb-check">
                          <input type="checkbox" checked={f.sameAddress} onChange={(e) => patch({ sameAddress: e.target.checked })} />
                          <span>
                            ที่อยู่ในใบเสนอราคาเดียวกับสถานที่จัดงาน
                            <small>นำออกหากต้องการระบุที่อยู่อื่น</small>
                          </span>
                        </label>
                      </div>
                      {!f.sameAddress && (
                        <>
                          <div>
                            <label className="tb-label" htmlFor="co-billingLine">
                              ที่อยู่ออกใบเสนอราคา (บ้านเลขที่ / หมู่ / ถนน)
                            </label>
                            <input id="co-billingLine" className="tb-input" type="text" placeholder="เช่น 99/1 ม.5 ถ.สุขุมวิท" value={f.billingLine} onChange={(e) => patch({ billingLine: e.target.value })} {...inv('billingLine')} />
                            {errOf('billingLine')}
                          </div>
                          <div id={f.billingTambon ? 'co-billingArea' : undefined} tabIndex={f.billingTambon ? -1 : undefined}>
                            <AreaSearch
                              form={f}
                              setForm={(nf) => {
                                setForm(nf);
                                setErr({ msg: '', field: '' });
                              }}
                              scope="billing"
                              variant="compact"
                              label="ตำบล / แขวง ของที่อยู่ออกใบเสนอราคา"
                              inputId="co-billingArea"
                              invalid={err.field === 'billingArea'}
                            />
                            {errOf('billingArea')}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </section>

                <details className="tb-acc tb-acc--box" open={!!(f.budget || f.note) || undefined}>
                  <summary>
                    ข้อมูลเพิ่มเติม (ไม่บังคับ)
                    <Icon name="down" size={18} />
                  </summary>
                  <div className="tb-acc-body tb-stack" style={{ gap: 14 }}>
                    <div>
                      <label className="tb-label" htmlFor="co-budget">
                        งบประมาณที่ตั้งไว้
                      </label>
                      <input id="co-budget" className="tb-input" type="text" placeholder="เช่น 30,000 บาท" value={f.budget} onChange={(e) => patch({ budget: e.target.value })} />
                    </div>
                    <div>
                      <label className="tb-label" htmlFor="co-note">
                        รายละเอียดเพิ่มเติม
                      </label>
                      <textarea id="co-note" className="tb-input" rows={3} placeholder="เช่น ต้องการโต๊ะหมู่สีทอง มีผู้สูงอายุต้องการเก้าอี้เพิ่ม" value={f.note} onChange={(e) => patch({ note: e.target.value })} />
                    </div>
                  </div>
                </details>

                <section className="tb-card" aria-labelledby="co-s-sum">
                  <h2 className="tb-h3" id="co-s-sum">
                    สรุปรายละเอียดงานของคุณ
                  </h2>
                  <div className="tb-group">
                    <div className="tb-group-head">
                      <b>งานของคุณ</b>
                      <button type="button" className="tb-link" onClick={() => onStep(0)}>
                        แก้ไข
                      </button>
                    </div>
                    <p>
                      {f.occasion}
                      <br />
                      {fmtThaiDateLong(f.date)} · {timeShort(f)}
                      <br />
                      {placeLine}
                      {f.floor ? ` (${f.floor})` : ''}
                    </p>
                  </div>
                  <div className="tb-group">
                    <div className="tb-group-head">
                      <b>แพ็กเกจ</b>
                      <button type="button" className="tb-link" onClick={openSheet}>
                        แก้ไข
                      </button>
                    </div>
                    <p>
                      <span style={{ fontWeight: 600 }}>{pkg.name}</span>
                      <br />
                      {selectionLine(f)}
                      <br />
                      {arrangementLine(f)}
                    </p>
                  </div>
                  <div className="tb-group" style={{ marginBottom: 12 }}>
                    <div className="tb-group-head" style={{ alignItems: 'flex-start' }}>
                      <p>
                        <b style={{ fontSize: 13, fontWeight: 600, color: 'var(--tb-soft)' }}>บริการเพิ่มเติม</b>
                        <br />
                        {picked.length ? picked.join(' · ') : 'ไม่ได้เลือก'}
                      </p>
                      <button type="button" className="tb-link" onClick={() => onStep(steps.findIndex((s) => s.key === 'addons'))}>
                        แก้ไข
                      </button>
                    </div>
                  </div>
                  <PriceRows c={c} f={f} />
                  <div className="tb-rows" style={{ marginTop: 8 }}>
                    <div>
                      <span>มัดจำ (ชำระหลังทีมงานยืนยันคิว)</span>
                      <span>{baht(c.deposit)} บาท</span>
                    </div>
                  </div>
                  <p className="tb-fine" style={{ margin: '6px 0 0' }}>
                    มัดจำเป็นส่วนหนึ่งของราคาทั้งหมด ไม่ใช่ค่าใช้จ่ายเพิ่ม
                  </p>
                </section>

                <details className="tb-acc tb-acc--box">
                  <summary>
                    ดูรายละเอียดสิ่งที่ได้รับในแพ็กเกจ
                    <Icon name="down" size={18} />
                  </summary>
                  <div className="tb-acc-body">
                    <dl className="tb-dl">
                      {act.included.map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {act.host.length > 0 && (
                      <p className="tb-hint">
                        <b>เจ้าภาพดูแลเอง:</b> {act.host.join(' · ')}
                      </p>
                    )}
                    {act.excluded.length > 0 && (
                      <p className="tb-hint">
                        <b>ไม่รวมในแพ็กเกจ:</b> {act.excluded.join(' · ')}
                      </p>
                    )}
                  </div>
                </details>

                <p className="tb-fine" style={{ margin: 0 }}>
                  ขอใบเสนอราคาไม่มีค่าใช้จ่ายและยังไม่ใช่การยืนยันการจอง ทีมงานจะตรวจสอบคิวและติดต่อกลับ ข้อมูลที่กรอกใช้เพื่อจัดทำใบเสนอราคาและให้บริการงานนี้เท่านั้น การกด "ขอใบเสนอราคาฟรี" ถือว่ายินยอมตาม{' '}
                  <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
                    นโยบายความเป็นส่วนตัว
                  </a>
                </p>
              </div>
            )}

            <div className="tb-bar">
              {err.msg && !err.field && (
                <div className="tb-err" role="alert" style={{ margin: '0 0 8px' }}>
                  {err.msg}
                </div>
              )}
              {showPrice && (
                <div className="tb-only-mobile">
                  {barOpen && (
                    <div className="tb-bar-detail" id="co-bar-detail">
                      <PriceRows c={c} f={f} />
                    </div>
                  )}
                  <button type="button" className="tb-bar-price" aria-expanded={barOpen} aria-controls="co-bar-detail" onClick={() => setBarOpen(!barOpen)}>
                    <span className="lbl">
                      ราคาประเมิน{f.wantVat ? ' (รวม VAT)' : ''}
                      <b>มัดจำ {baht(c.deposit)} บาท · แตะดูรายละเอียด</b>
                    </span>
                    <span className="amt" aria-live="polite">
                      ฿{baht(shown)}
                      <Icon name="down" size={18} />
                    </span>
                  </button>
                </div>
              )}
              <div className="tb-bar-nav">
                <button type="button" className="tb-btn tb-btn--line" onClick={back}>
                  {idx === 0 ? 'กลับ' : 'ก่อนหน้า'}
                </button>
                <button type="button" className="tb-btn tb-btn--gold" onClick={next} disabled={submitting} aria-busy={submitting || undefined}>
                  {last ? (submitting ? 'กำลังส่งข้อมูล…' : 'ขอใบเสนอราคาฟรี') : key === 'addons' && picked.length === 0 && addons.length > 0 ? 'ข้ามและดำเนินการต่อ' : 'ถัดไป'}
                  {!last && <Icon name="right" size={18} />}
                </button>
              </div>
            </div>
          </div>

          <aside className="tb-aside" aria-label="สรุปการจอง">
            {summaryCard(true, false)}
            <div className="tb-card">
              <PriceRows c={c} f={f} />
              <div className="tb-rows" style={{ marginTop: 8 }}>
                <div>
                  <span>มัดจำเพื่อยืนยันคิว</span>
                  <span>{baht(c.deposit)} บาท</span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>

      {sheet && (
        <div className="tb-sheet-back" onClick={(e) => e.target === e.currentTarget && setSheet(null)}>
          <div className="tb-sheet" role="dialog" aria-modal="true" aria-labelledby="co-sheet-title" tabIndex={-1} ref={sheetRef}>
            <div className="tb-sheet-head">
              <h2 id="co-sheet-title">แก้ไขแพ็กเกจ</h2>
              <button type="button" className="tb-iconbtn" aria-label="ปิดโดยไม่บันทึก" onClick={() => setSheet(null)}>
                <Icon name="x" size={22} />
              </button>
            </div>
            <div className="tb-sheet-body tb-stack">
              {gaps.length > 0 && <div className="tb-note tb-note--warn">กรุณาตรวจสอบ{gaps.map((g) => GAP_TEXT[g]).join(' และ')} แล้วกดบันทึก</div>}
              <PackagePicker f={sheet} setForm={setSheet} />
              <MonkFood f={sheet} setForm={setSheet} gaps={gaps} />
            </div>
            <div className="tb-sheet-foot">
              <div>
                <div className="tb-sum-line">ราคาประเมิน</div>
                <div className="tb-price" style={{ fontSize: 22 }} aria-live="polite">
                  ฿{baht(sheet.wantVat ? calc(sheet).grandTotal : calc(sheet).total)}
                </div>
              </div>
              <button type="button" className="tb-btn tb-btn--gold" onClick={saveSheet}>
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
