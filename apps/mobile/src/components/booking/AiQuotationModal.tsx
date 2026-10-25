import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Linking,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  estimateBooking,
  getBookingPricing,
  cleanPreset,
  apiErrorMessage,
  type BookingEstimate,
  type BookingPreset,
  type MonkOption,
  type MonkTransportOption,
  type PricingAddon,
  type PricingPackage,
} from '../../services/bookings';
import {
  createAiQuotation,
  draftAiQuotation,
  type AiQuoteDraft,
  type AiQuoteField,
  type AiQuoteQuestion,
  type AiQuoteResult,
} from '../../services/aiQuotation';
import { sendQuotationToChat } from '../../services/quotations';
import {
  DISH_COUNTS,
  FALLBACK_ADDONS,
  FALLBACK_MONK_OPTIONS,
  FALLBACK_MONK_TRANSPORT,
  FALLBACK_PACKAGES,
  LINES,
  fmtThaiDate,
  monkArrangementOf,
  occasionsFor,
  timeSlotsFor,
} from './bookingHelpers';
import { AreaPicker, Chips, ThaiDatePicker, parseArea, type Area } from './FormBits';
import { TH_AREAS } from '../../data/th-areas';

interface Props {
  visible: boolean;
  customer: { id: string; displayName: string };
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

const NUMERIC = new Set(['guests', 'tables', 'dishCount', 'monks']);
const FIELD_LABEL: Record<string, string> = {
  packageId: 'แพ็กเกจ',
  foodMode: 'อาหารเลี้ยงแขก',
  guests: 'จำนวนแขก',
  tables: 'จำนวนโต๊ะ',
  dishCount: 'จำนวนอย่าง',
  monks: 'จำนวนพระ',
  monkArrangement: 'นิมนต์/รับ-ส่งพระ',
  addons: 'ออปชั่นเสริม',
  occasion: 'ประเภทงาน',
  eventDate: 'วันที่จัดงาน',
  timeSlot: 'ช่วงเวลา',
  venue: 'สถานที่',
  floor: 'ชั้น',
  tambon: 'ตำบล',
  amphoe: 'อำเภอ',
  province: 'จังหวัด',
  customerName: 'ชื่อลูกค้า',
  phone: 'เบอร์โทร',
  billingName: 'ออกใบในนาม',
  taxId: 'เลขผู้เสียภาษี',
  billingAddress: 'ที่อยู่ออกใบ',
  wantVat: 'VAT',
  note: 'หมายเหตุ',
};
const EMPTY_AREA: Area = { tambon: '', amphoe: '', province: '', zip: '' };
/** chip value that reveals the free-text occasion input */
const CUSTOM_OCCASION = '__custom__';
const strip = (s: string) => s.replace(/^(ต\.|ตำบล|แขวง|อ\.|อำเภอ|เขต|จ\.|จังหวัด)\s*/, '').trim();

/** the service-area row the AI's ตำบล/อำเภอ/จังหวัด point at (exact, else the only tambon match in that province) */
function resolveArea(tambon?: string | null, amphoe?: string | null, province?: string | null): Area | null {
  const t = strip(tambon || '');
  if (!t) return null;
  const a = strip(amphoe || '');
  const p = strip(province || '').replace(/^กรุงเทพมหานคร$/, 'กรุงเทพฯ');
  const rows = TH_AREAS.map(parseArea).filter((r) => r.tambon === t && (!p || r.province === p));
  const exact = rows.filter((r) => !a || r.amphoe.replace(/^เขต/, '') === a.replace(/^เขต/, ''));
  if (exact.length === 1) return exact[0];
  return rows.length === 1 ? rows[0] : null;
}

/** form state from the AI's fields; anything unknown stays empty for the admin to fill in */
function formFromDraft(d: AiQuoteDraft): Form {
  const v = (k: string) => d.fields[k]?.value ?? null;
  const arr = (v('addons') || []) as { id: string; qty?: number }[];
  const arrangement = v('monkArrangement') || 'team';
  const area = resolveArea(v('tambon'), v('amphoe'), v('province'));
  const addonQty: Record<string, number> = {};
  for (const a of arr) if ((a.qty || 1) > 1) addonQty[a.id] = a.qty!;
  return {
    packageId: v('packageId') || '',
    foodMode: v('foodMode') === 'table' ? 'table' : 'buffet',
    guests: v('guests') ?? 0,
    tables: v('tables') ?? 0,
    dishCount: v('dishCount') ?? 6,
    monks: v('monks') ?? 0,
    selfInvite: arrangement !== 'team',
    selfTransport: arrangement === 'self',
    addons: arr.map((a) => a.id),
    addonQty,
    occasion: v('occasion') || '',
    eventDate: v('eventDate') || '',
    timeSlot: v('timeSlot') || '',
    wantVat: typeof v('wantVat') === 'boolean' ? v('wantVat') : null,
    depositAmount: null,
    amphoe: area?.amphoe || v('amphoe') || undefined,
    province: area?.province || v('province') || undefined,
    note: v('note') || '',
    customerName: v('customerName') || d.chatName || '',
    phone: v('phone') || d.chatPhone || '',
    venue: v('venue') || '',
    floor: v('floor') || '',
    area: area || EMPTY_AREA,
    billingName: v('billingName') || '',
    taxId: v('taxId') || '',
    billingAddress: v('billingAddress') || '',
  };
}

/** green = the chat says so · amber = AI guessed · red = no data · blue = the admin set it */
function ConfBadge({ f, touched }: { f?: AiQuoteField; touched?: boolean }) {
  if (touched) return <Text style={[styles.badge, { backgroundColor: '#eff6ff', color: '#1d4ed8' }]}>แอดมินกำหนด</Text>;
  if (!f) return null;
  const [bg, fg, label] =
    f.confidence === 'sure' ? ['#ecfdf5', '#047857', 'จากแชต'] : f.confidence === 'guess' ? ['#fffbeb', '#b45309', 'AI เดา'] : ['#fef2f2', '#dc2626', 'ไม่มีข้อมูล'];
  return <Text style={[styles.badge, { backgroundColor: bg, color: fg }]}>{label}</Text>;
}

/**
 * "AI ใบเสนอราคา": the AI reads this chat and fills the booking-page order form. Fields it is not
 * sure about become questions; the price is always computed live by the API (same code as the
 * booking page). The admin confirms → quotation in IRIS Quotation (AQ-…), then sends it themselves.
 * Mirrors dashboard/src/components/inbox/AiQuotationModal.tsx.
 */
export default function AiQuotationModal({ visible, customer, onClose, onCreated, onSent }: Props) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<AiQuoteDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [answered, setAnswered] = useState<Set<string>>(new Set());
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [packages, setPackages] = useState<PricingPackage[]>(FALLBACK_PACKAGES);
  const [addons, setAddons] = useState<PricingAddon[]>(FALLBACK_ADDONS);
  const [monkOptions, setMonkOptions] = useState<MonkOption[]>(FALLBACK_MONK_OPTIONS);
  const [monkTransport, setMonkTransport] = useState<MonkTransportOption[]>(FALLBACK_MONK_TRANSPORT);
  const [travelFees, setTravelFees] = useState<Record<string, number>>({});
  const [estimate, setEstimate] = useState<BookingEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<AiQuoteResult | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const [depositText, setDepositText] = useState('');

  const runDraft = () => {
    setLoading(true);
    setError(null);
    setDraft(null);
    setF(null);
    setTouched(new Set());
    setAnswered(new Set());
    setOtherText({});
    setDepositText('');
    draftAiQuotation(customer.id)
      .then((d) => {
        setDraft(d);
        setF(formFromDraft(d));
      })
      .catch((e: any) => setError(apiErrorMessage(e, 'AI อ่านแชตไม่สำเร็จ')))
      .finally(() => setLoading(false));
  };

  // fresh AI read per open so a previous customer's form never leaks into the next one
  useEffect(() => {
    if (!visible) return;
    setResult(null);
    setSent(false);
    setCopied(false);
    runDraft();
    getBookingPricing()
      .then((d) => {
        if (d.packages.length) setPackages(d.packages);
        if (d.addons.length) setAddons(d.addons);
        if (d.monkOptions?.length) setMonkOptions(d.monkOptions);
        if (d.monkTransportOptions?.length) setMonkTransport(d.monkTransportOptions);
        if (d.travelFees) setTravelFees(d.travelFees);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, customer.id]);

  const pkg = packages.find((p) => p.id === f?.packageId);
  const line = pkg?.line || 'merit';
  const isCatering = pkg?.kind === 'catering';
  const hasFood = pkg?.kind === 'full';
  const includedAddons = pkg?.includedAddons || [];
  const lineAddons = addons.filter((a) => (!a.lines || a.lines.includes(line)) && !includedAddons.includes(a.id));
  const fields = draft?.fields || {};

  /** set a form field (marks it as decided by the admin) */
  const set = <K extends keyof Form>(k: K, v: Form[K], fieldKey: string = k as string) => {
    setF((p) => (p ? { ...p, [k]: v } : p));
    setTouched((t) => new Set(t).add(fieldKey));
    setAnswered((a) => new Set(a).add(fieldKey));
  };

  // keep the order consistent with the package (catering: no monks, food mode follows the unit, add-ons of its line)
  useEffect(() => {
    if (!pkg) return;
    setF((p) => {
      if (!p) return p;
      const ok = new Set(lineAddons.map((a) => a.id));
      const next: Form = { ...p, addons: p.addons.filter((a) => ok.has(a)) };
      if (pkg.kind === 'catering') {
        next.foodMode = pkg.unit === 'table' ? 'table' : 'buffet';
        next.monks = 0;
        next.selfInvite = false;
        next.selfTransport = false;
        if (!(next.dishCount && next.dishCount >= 5 && next.dishCount <= 8)) next.dishCount = 6;
      }
      if (next.timeSlot && !timeSlotsFor(line).some((s) => s.v === next.timeSlot)) next.timeSlot = '';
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
        .catch((e: any) => { if (!cancelled) { setEstimate(null); setEstimateError(apiErrorMessage(e, 'คำนวณราคาไม่สำเร็จ')); } })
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
    if (field === 'wantVat') v = raw === true || raw === 'true' || raw === 'รับ' ? true : raw === false || raw === 'false' ? false : null;
    switch (field) {
      case 'monkArrangement': {
        const o = monkTransport.find((x) => x.id === raw);
        if (o) setF({ ...f, selfInvite: o.selfInvite, selfTransport: o.selfTransport });
        break;
      }
      case 'addons': {
        const list = (Array.isArray(raw) ? raw : [raw]).map((a: any) => (typeof a === 'string' ? a : a?.id)).filter(Boolean);
        setF({ ...f, addons: list });
        break;
      }
      case 'tambon':
      case 'amphoe':
      case 'province': {
        const area = resolveArea(field === 'tambon' ? raw : f.area.tambon, field === 'amphoe' ? raw : f.amphoe, field === 'province' ? raw : f.province);
        if (area) setF({ ...f, area, amphoe: area.amphoe, province: area.province });
        else if (field === 'tambon') setF({ ...f, area: { ...f.area, tambon: String(raw) } });
        else setF({ ...f, [field]: String(raw) });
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
    if (!pkg) missing.push('แพ็กเกจ');
    if (line === 'merit' && pkg && !f.monks) missing.push('จำนวนพระ');
    if (!f.occasion.trim()) missing.push('ประเภทงาน');
    if (!f.eventDate) missing.push('วันที่จัดงาน');
    if (!f.timeSlot) missing.push('ช่วงเวลา');
    if (!areaResolved) missing.push('ตำบล/อำเภอ/จังหวัด (เลือกจากรายการ)');
    if (!f.customerName.trim()) missing.push('ชื่อลูกค้า');
    if (f.phone.replace(/\D/g, '').length < 9) missing.push('เบอร์โทร');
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
        phone: f.phone.replace(/\D/g, ''),
        venue: f.venue.trim() || undefined,
        floor: f.floor.trim() || undefined,
        tambon: f.area.tambon,
        zip: f.area.zip || undefined,
        billingName: f.billingName.trim() || undefined,
        taxId: f.taxId.replace(/\D/g, '') || undefined,
        billingAddress: f.billingAddress.trim() || undefined,
      });
      setResult(res);
      onCreated?.();
    } catch (e: any) {
      const msg = apiErrorMessage(e, 'สร้างใบเสนอราคาไม่สำเร็จ');
      setError(msg);
      Alert.alert('สร้างใบเสนอราคาไม่สำเร็จ', msg);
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
      const msg = apiErrorMessage(e, 'ส่งเข้าแชตไม่สำเร็จ');
      setError(msg);
      Alert.alert('ส่งไม่สำเร็จ', msg);
    } finally {
      setSending(false);
    }
  };

  const copy = async () => {
    if (!result?.publicUrl) return;
    try { await Clipboard.setStringAsync(result.publicUrl); } catch { /* clipboard unavailable */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  /** label + confidence badge of one AI field */
  const L = ({ k, label, extra }: { k: string; label: string; extra?: string[] }) => (
    <View style={styles.labelRow}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <ConfBadge f={fields[k]} touched={touched.has(k) || (extra || []).some((x) => touched.has(x))} />
    </View>
  );
  const evidence = (k: string) => (fields[k]?.evidence && !touched.has(k) ? <Text style={styles.evidence}>“{fields[k]!.evidence}”</Text> : null);

  const perTable = f?.foodMode === 'table';
  const occasionIsCustom = !!f && !occasionsFor(line).includes(f.occasion);
  const vatValue = f?.wantVat === true ? 'yes' : f?.wantVat === false ? 'no' : '';
  const travelFee = f?.area.amphoe ? travelFees[f.area.amphoe.replace(/^เขต/, '')] : 0;

  const renderForm = (form: Form, d: AiQuoteDraft) => (
    <>
      {d.summary ? (
        <View style={styles.summaryBox}>
          <Text style={styles.summaryText}><Text style={{ fontWeight: '700' }}>สรุปจากแชต:</Text> {d.summary}</Text>
        </View>
      ) : null}
      {d.warnings.length > 0 ? (
        <View style={styles.warnBox}>
          {d.warnings.map((w, i) => <Text key={i} style={styles.warnText}>⚠️ {w}</Text>)}
        </View>
      ) : null}

      {/* questions the AI could not settle from the chat */}
      {openQuestions.length > 0 ? (
        <View style={{ gap: 8 }}>
          <Text style={styles.sectionTitle}>❓ ต้องตอบก่อนออกใบ ({openQuestions.length})</Text>
          {openQuestions.map((q) => (
            <View key={q.field} style={styles.questionCard}>
              <Text style={styles.questionText}>
                {q.question} <Text style={styles.questionField}>· {FIELD_LABEL[q.field] || q.field}</Text>
              </Text>
              {evidence(q.field)}
              <View style={styles.rowWrap}>
                {q.options.map((o, i) => (
                  <TouchableOpacity key={i} style={styles.answerChip} onPress={() => applyAnswer(q, o.value)}>
                    <Text style={styles.answerChipText}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {q.field !== 'packageId' && q.field !== 'monkArrangement' ? (
                <View style={[styles.rowWrap, { alignItems: 'center' }]}>
                  <TextInput
                    style={[styles.input, { flex: 1, paddingVertical: 6 }]}
                    value={otherText[q.field] || ''}
                    onChangeText={(v) => setOtherText((t) => ({ ...t, [q.field]: v }))}
                    onSubmitEditing={() => { if (otherText[q.field]?.trim()) applyAnswer(q, otherText[q.field].trim()); }}
                    placeholder={q.field === 'eventDate' ? 'YYYY-MM-DD' : 'อื่น ๆ พิมพ์เอง'}
                    placeholderTextColor="#94a3b8"
                  />
                  <TouchableOpacity
                    style={[styles.miniBtn, !otherText[q.field]?.trim() && styles.disabled]}
                    disabled={!otherText[q.field]?.trim()}
                    onPress={() => applyAnswer(q, otherText[q.field].trim())}
                  >
                    <Text style={styles.miniBtnText}>ใช้</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              <TouchableOpacity onPress={() => skip(q.field)}>
                <Text style={styles.skipText}>แก้ในฟอร์มเอง</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}

      {/* package */}
      <View style={styles.field}>
        <L k="packageId" label="แพ็กเกจ" />
        {LINES.map((l) => {
          const list = packages.filter((p) => (p.line || 'merit') === l.id);
          if (!list.length) return null;
          return (
            <View key={l.id} style={{ gap: 4 }}>
              <Text style={styles.subLabel}>{l.label}</Text>
              <Chips options={list.map((p) => ({ value: p.id, label: p.name }))} value={form.packageId} onChange={(v) => set('packageId', v)} />
            </View>
          );
        })}
        {!pkg ? <Text style={styles.required}>เลือกแพ็กเกจ</Text> : null}
      </View>

      {hasFood ? (
        <View style={styles.field}>
          <L k="foodMode" label="อาหารเลี้ยงแขก" />
          <Chips
            options={[{ value: 'buffet', label: 'บุฟเฟต์' }, { value: 'table', label: 'โต๊ะจีน' }]}
            value={form.foodMode}
            onChange={(v) => set('foodMode', v as 'buffet' | 'table')}
          />
        </View>
      ) : null}

      {hasFood || isCatering ? (
        <View style={styles.field}>
          <L
            k={perTable ? 'tables' : 'guests'}
            label={perTable ? `จำนวนโต๊ะ${pkg?.minCount ? ` (ขั้นต่ำ ${pkg.minCount})` : ''}` : `จำนวนแขก (ท่าน)${pkg?.minCount ? ` ขั้นต่ำ ${pkg.minCount}` : ''}`}
          />
          <TextInput
            style={[styles.input, styles.numberInput]}
            keyboardType="number-pad"
            value={String((perTable ? form.tables : form.guests) || '')}
            onChangeText={(v) => set(perTable ? 'tables' : 'guests', Math.max(0, parseInt(v.replace(/\D/g, '') || '0', 10)))}
            selectTextOnFocus
          />
        </View>
      ) : null}

      {isCatering && pkg?.unit === 'guest' ? (
        <View style={styles.field}>
          <L k="dishCount" label="จำนวนอาหารคาว" />
          <Chips
            options={DISH_COUNTS.map((n) => ({ value: String(n), label: `${n} อย่าง` }))}
            value={String(form.dishCount ?? 6)}
            onChange={(v) => set('dishCount', parseInt(v, 10))}
          />
        </View>
      ) : null}

      {!isCatering ? (
        <>
          <View style={styles.field}>
            <L k="monks" label="พระสงฆ์" />
            <Chips
              options={monkOptions.map((o) => ({
                value: String(o.monks),
                label: o.discount > 0 ? `${o.monks} รูป (ลด ${o.discount.toLocaleString('th-TH')})` : `${o.monks} รูป`,
              }))}
              value={String(form.monks)}
              onChange={(v) => set('monks', parseInt(v, 10))}
            />
            {pkg && !form.monks ? <Text style={styles.required}>เลือกจำนวนพระ</Text> : null}
          </View>
          <View style={styles.field}>
            <L k="monkArrangement" label="นิมนต์ / รับ-ส่งพระ" />
            <Chips
              options={monkTransport.map((o) => ({ value: o.id, label: o.label }))}
              value={monkArrangementOf(form)}
              onChange={(v) => {
                const o = monkTransport.find((x) => x.id === v);
                if (!o) return;
                setF({ ...form, selfInvite: o.selfInvite, selfTransport: o.selfTransport });
                setTouched((t) => new Set(t).add('monkArrangement'));
                setAnswered((a) => new Set(a).add('monkArrangement'));
              }}
            />
          </View>
        </>
      ) : null}

      {pkg ? (
        <View style={styles.field}>
          <L k="addons" label="ออปชั่นเสริม" />
          <View style={styles.rowWrap}>
            {lineAddons.length === 0 ? <Text style={styles.muted}>แพ็กเกจนี้ไม่มีออปชั่นเสริม</Text> : null}
            {lineAddons.map((a) => {
              const on = form.addons.includes(a.id);
              const qty = form.addonQty?.[a.id] || 1;
              const setQty = (n: number) => {
                const next = { ...(form.addonQty || {}) };
                if (n > 1) next[a.id] = n; else delete next[a.id];
                set('addonQty', next, 'addons');
              };
              return (
                <View key={a.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <TouchableOpacity
                    style={[styles.chip, on && styles.chipActive]}
                    onPress={() => set('addons', on ? form.addons.filter((x) => x !== a.id) : [...form.addons, a.id])}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextActive]}>
                      {a.label}{a.perUnit === 'table' ? ` · ${(a.price ?? 0).toLocaleString('th-TH')}/โต๊ะ` : ''}{on && a.multi ? ` × ${qty}` : ''}
                    </Text>
                  </TouchableOpacity>
                  {on && a.multi ? (
                    <>
                      <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(Math.max(1, qty - 1))}><Text style={styles.qtyBtnText}>−</Text></TouchableOpacity>
                      <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(Math.min(10, qty + 1))}><Text style={styles.qtyBtnText}>+</Text></TouchableOpacity>
                    </>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.sectionDivider} />

      {/* event */}
      <View style={styles.field}>
        <L k="occasion" label="ประเภทงาน" />
        <Chips
          options={[...occasionsFor(line).map((o) => ({ value: o, label: o })), { value: CUSTOM_OCCASION, label: 'อื่น ๆ (ระบุเอง)' }]}
          value={occasionIsCustom ? CUSTOM_OCCASION : form.occasion}
          onChange={(v) => set('occasion', v === CUSTOM_OCCASION ? '' : v)}
        />
        {occasionIsCustom ? (
          <TextInput
            style={[styles.input, !form.occasion.trim() && styles.inputMissing]}
            value={form.occasion}
            onChangeText={(v) => set('occasion', v)}
            placeholder="เช่น ทำบุญขึ้นบ้านใหม่"
            placeholderTextColor="#94a3b8"
          />
        ) : null}
      </View>

      <View style={styles.field}>
        <L k="eventDate" label="วันที่จัดงาน" />
        {evidence('eventDate')}
        <ThaiDatePicker value={form.eventDate || ''} onChange={(v) => set('eventDate', v)} />
        {form.eventDate ? <Text style={styles.datePreview}>วันที่เลือก: {fmtThaiDate(form.eventDate)}</Text> : <Text style={styles.required}>เลือกวันที่จัดงาน</Text>}
      </View>

      <View style={styles.field}>
        <L k="timeSlot" label={isCatering ? 'ช่วงเวลาเสิร์ฟ' : 'ช่วงเวลาพิธี'} />
        <Chips
          options={timeSlotsFor(line).filter((t) => t.v).map((t) => ({ value: t.v, label: t.label }))}
          value={form.timeSlot || ''}
          onChange={(v) => set('timeSlot', v)}
        />
        {!form.timeSlot ? <Text style={styles.required}>เลือกช่วงเวลา</Text> : null}
      </View>

      <View style={styles.sectionDivider} />

      {/* venue */}
      <View style={styles.field}>
        <L k="tambon" extra={['amphoe', 'province']} label="ตำบล / อำเภอ / จังหวัด ของสถานที่จัดงาน" />
        {!areaResolved && (fields.tambon?.value || fields.amphoe?.value || fields.province?.value) ? (
          <Text style={styles.amberHint}>
            AI อ่านได้: {[fields.tambon?.value && `ต.${fields.tambon.value}`, fields.amphoe?.value && `อ.${fields.amphoe.value}`, fields.province?.value && `จ.${fields.province.value}`].filter(Boolean).join(' ')} — ค้นหาแล้วเลือกจากรายการเพื่อยืนยัน
          </Text>
        ) : null}
        <AreaPicker
          value={form.area}
          onPick={(a) => {
            setF({ ...form, area: a, amphoe: a.amphoe, province: a.province });
            setTouched((t) => new Set(t).add('tambon'));
            setAnswered((s) => { const n = new Set(s); ['tambon', 'amphoe', 'province'].forEach((k) => n.add(k)); return n; });
          }}
        />
        {travelFee ? <Text style={styles.fieldHint}>ค่าเดินทาง +{travelFee.toLocaleString('th-TH')} บาท (รวมในราคาแล้ว)</Text> : null}
      </View>

      <View style={styles.twoCol}>
        <View style={[styles.field, { flex: 1 }]}>
          <L k="venue" label="สถานที่ / บ้านเลขที่" />
          <TextInput style={styles.input} value={form.venue} onChangeText={(v) => set('venue', v)} placeholder="เช่น 99/1 หมู่บ้าน…" placeholderTextColor="#94a3b8" />
        </View>
        <View style={[styles.field, { width: 110 }]}>
          <L k="floor" label="ชั้น" />
          <TextInput style={styles.input} value={form.floor} onChangeText={(v) => set('floor', v)} placeholder="ชั้น 1" placeholderTextColor="#94a3b8" />
        </View>
      </View>

      <View style={styles.sectionDivider} />

      {/* customer / document */}
      <View style={styles.field}>
        <L k="customerName" label="ชื่อลูกค้า" />
        <TextInput style={[styles.input, !form.customerName.trim() && styles.inputMissing]} value={form.customerName} onChangeText={(v) => set('customerName', v)} />
        {fields.customerName?.confidence === 'unknown' && !touched.has('customerName') ? (
          <Text style={styles.amberHint}>ใช้ชื่อในแชต — แก้เป็นชื่อจริงถ้าทราบ</Text>
        ) : null}
      </View>
      <View style={styles.field}>
        <L k="phone" label="เบอร์โทร" />
        <TextInput
          style={[styles.input, form.phone.replace(/\D/g, '').length < 9 && styles.inputMissing]}
          value={form.phone}
          onChangeText={(v) => set('phone', v)}
          keyboardType="phone-pad"
        />
      </View>
      <View style={styles.field}>
        <L k="billingName" label="ออกใบในนาม (บริษัท) — ไม่บังคับ" />
        <TextInput style={styles.input} value={form.billingName} onChangeText={(v) => set('billingName', v)} />
      </View>
      <View style={styles.field}>
        <L k="taxId" label="เลขผู้เสียภาษี — ไม่บังคับ" />
        <TextInput style={styles.input} value={form.taxId} onChangeText={(v) => set('taxId', v)} keyboardType="number-pad" />
      </View>
      <View style={styles.field}>
        <L k="billingAddress" label="ที่อยู่ออกใบ — เว้นว่าง = ใช้ที่อยู่สถานที่จัดงาน" />
        <TextInput style={[styles.input, { minHeight: 56 }]} value={form.billingAddress} onChangeText={(v) => set('billingAddress', v)} multiline />
      </View>
      <View style={styles.field}>
        <L k="wantVat" label="ใบกำกับภาษี (VAT 7%)" />
        <Chips
          options={[
            { value: '', label: 'ตามค่าเริ่มต้น' },
            { value: 'yes', label: 'รับ VAT 7%' },
            { value: 'no', label: 'ไม่รับ VAT' },
          ]}
          value={vatValue}
          onChange={(v) => set('wantVat', v === 'yes' ? true : v === 'no' ? false : null)}
        />
      </View>
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>ยอดมัดจำ (บาท) — เว้นว่าง = ตามกติกา</Text>
        <TextInput
          style={styles.input}
          keyboardType="number-pad"
          value={depositText}
          onChangeText={(t) => {
            const digits = t.replace(/[^0-9]/g, '');
            setDepositText(digits);
            set('depositAmount', digits === '' ? null : parseInt(digits, 10) || 0);
          }}
          placeholder="ระบุเองเมื่อต้องการยอดต่างจากกติกา"
          placeholderTextColor="#94a3b8"
        />
      </View>
      <View style={styles.field}>
        <L k="note" label="หมายเหตุภายใน (ทีมงานเห็นในใบ ไม่พิมพ์ให้ลูกค้า)" />
        <TextInput style={[styles.input, { minHeight: 56 }]} value={form.note} onChangeText={(v) => set('note', v)} multiline maxLength={500} />
      </View>

      {/* price */}
      <View style={styles.estimateBox}>
        {estimate ? (
          <>
            {estimate.rows.map((r, i) => (
              <View key={`${r.k}-${i}`} style={styles.estimateRow}>
                <Text style={styles.estimateKey}>{r.k}</Text>
                <Text style={styles.estimateVal}>{r.v}</Text>
              </View>
            ))}
            <View style={styles.estimateRow}>
              <Text style={styles.estimateKey}>มัดจำ{estimate.depositManual ? ' (ระบุเอง)' : ''}</Text>
              <Text style={[styles.estimateVal, { color: '#b45309', fontWeight: '700' }]}>{estimate.depositAmount.toLocaleString('th-TH')} บาท</Text>
            </View>
            <View style={styles.estimateTotalRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={styles.estimateTotalLabel}>ราคาประเมิน</Text>
                {estimating ? <ActivityIndicator size="small" color="#7c3aed" /> : null}
              </View>
              <Text style={styles.estimateTotal}>
                ฿{(form.wantVat ? estimate.grandTotal : estimate.total).toLocaleString('th-TH')}{form.wantVat ? ' รวม VAT' : ''}
              </Text>
            </View>
          </>
        ) : estimateError && !estimating ? (
          <Text style={styles.errorText}>{estimateError}</Text>
        ) : !form.packageId ? (
          <Text style={styles.muted}>เลือกแพ็กเกจเพื่อดูราคา</Text>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <ActivityIndicator size="small" color="#94a3b8" />
            <Text style={styles.muted}>กำลังคำนวณราคา…</Text>
          </View>
        )}
      </View>

      {missing.length > 0 || openQuestions.length > 0 ? (
        <Text style={styles.fieldHint}>
          ก่อนออกใบ: {[...(openQuestions.length ? [`ตอบคำถาม ${openQuestions.length} ข้อ`] : []), ...missing].join(' · ')}
        </Text>
      ) : null}
      {error ? <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View> : null}

      <TouchableOpacity onPress={runDraft} style={{ alignSelf: 'flex-start' }}>
        <Text style={styles.rerunText}>↻ ให้ AI อ่านแชตใหม่</Text>
      </TouchableOpacity>
    </>
  );

  const renderResult = (r: AiQuoteResult) => (
    <>
      <View style={styles.successBox}>
        <Text style={styles.successTitle}>{r.reused ? 'ใบเสนอราคานี้สร้างไว้แล้ว' : 'สร้างใบเสนอราคาแล้ว'} · {r.docNo}</Text>
        <Text style={styles.successText}>
          ยอดรวม ฿{Number(r.grandTotal || 0).toLocaleString('th-TH')} · ยังไม่ได้ส่งให้ลูกค้า — ตรวจในระบบแล้วกดส่งเข้าแชต
        </Text>
      </View>
      {r.warnings.length > 0 ? (
        <View style={styles.warnBox}>
          {r.warnings.map((w, i) => <Text key={i} style={styles.warnText}>⚠️ {w}</Text>)}
        </View>
      ) : null}
      {r.publicUrl ? (
        <View style={styles.linkBox}>
          <Text style={styles.linkUrl} selectable numberOfLines={2}>{r.publicUrl}</Text>
          <TouchableOpacity style={[styles.miniBtn, { alignSelf: 'flex-start' }]} onPress={copy}>
            <Text style={[styles.miniBtnText, copied && { color: '#059669' }]}>{copied ? '✓ คัดลอกแล้ว' : '📋 คัดลอกลิงก์'}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      <TouchableOpacity style={[styles.miniBtn, { alignSelf: 'flex-start' }]} onPress={() => Linking.openURL(r.editUrl).catch(() => {})}>
        <Text style={styles.miniBtnText}>↗ เปิดแก้ใน IRIS Quotation</Text>
      </TouchableOpacity>
      {error ? <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View> : null}
    </>
  );

  return (
    <Modal visible={visible} animationType="slide" presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'} onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.root} behavior="padding">
        <View style={[styles.header, { paddingTop: Platform.OS === 'ios' ? 14 : insets.top + 8 }]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>✨ AI ใบเสนอราคา · {customer.displayName}</Text>
            <Text style={styles.subtitle}>
              AI อ่านแชตแล้วกรอกฟอร์มตามแพ็กเกจหน้าจอง ราคาคำนวณจากระบบเสมอ — ตรวจทุกช่องก่อนออกใบ ป้ายเหลือง/แดงคือ AI ไม่แน่ใจ
            </Text>
          </View>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} hitSlop={8}>
            <Text style={styles.closeText}>✕</Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="large" color="#7c3aed" />
              <Text style={styles.loadingText}>AI กำลังอ่านแชต…</Text>
              <Text style={styles.fieldHint}>ใช้เวลาประมาณ 10–30 วินาที</Text>
            </View>
          ) : result ? (
            renderResult(result)
          ) : !f || !draft ? (
            <>
              <View style={styles.errorBox}><Text style={styles.errorText}>{error || 'AI อ่านแชตไม่สำเร็จ'}</Text></View>
              <TouchableOpacity style={[styles.miniBtn, { alignSelf: 'flex-start' }]} onPress={runDraft}>
                <Text style={styles.miniBtnText}>↻ ลองใหม่</Text>
              </TouchableOpacity>
            </>
          ) : (
            renderForm(f, draft)
          )}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <TouchableOpacity style={styles.ghostBtn} onPress={onClose}>
            <Text style={styles.ghostBtnText}>{result ? 'ปิด' : 'ยกเลิก'}</Text>
          </TouchableOpacity>
          {result ? (
            <TouchableOpacity style={[styles.primaryBtn, { flex: 1 }, (sending || sent) && styles.disabled]} onPress={send} disabled={sending || sent}>
              {sending ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>{sent ? '✓ ส่งแล้ว' : '📨 ส่งเข้าแชต'}</Text>}
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={[styles.primaryBtn, { flex: 1 }, !canCreate && styles.disabled]} onPress={create} disabled={!canCreate}>
              {creating ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>✨ สร้างใบเสนอราคา</Text>}
            </TouchableOpacity>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f8fafc' },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 18,
    paddingBottom: 12,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  title: { fontSize: 16, fontWeight: '700', color: '#1e293b' },
  subtitle: { fontSize: 11, color: '#64748b', marginTop: 4, lineHeight: 16 },
  closeBtn: { padding: 4 },
  closeText: { fontSize: 18, color: '#94a3b8' },
  body: { padding: 18, paddingBottom: 24, gap: 14 },
  loadingBox: { alignItems: 'center', paddingVertical: 48, gap: 8 },
  loadingText: { fontSize: 14, color: '#475569' },
  field: { gap: 6 },
  twoCol: { flexDirection: 'row', gap: 10 },
  labelRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  fieldLabel: { fontSize: 12, fontWeight: '600', color: '#475569' },
  subLabel: { fontSize: 11, fontWeight: '600', color: '#94a3b8' },
  fieldHint: { fontSize: 11, color: '#94a3b8' },
  amberHint: { fontSize: 11, color: '#b45309', lineHeight: 16 },
  required: { fontSize: 11, color: '#dc2626' },
  muted: { fontSize: 12, color: '#94a3b8', fontStyle: 'italic' },
  evidence: { fontSize: 11, color: '#64748b', fontStyle: 'italic' },
  badge: { fontSize: 9, fontWeight: '700', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, overflow: 'hidden' },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#334155' },
  sectionDivider: { height: 1, backgroundColor: '#e2e8f0', marginVertical: 2 },
  summaryBox: { backgroundColor: '#f5f3ff', borderWidth: 1, borderColor: '#ede9fe', borderRadius: 12, padding: 10 },
  summaryText: { fontSize: 12, color: '#4c1d95', lineHeight: 18 },
  warnBox: { backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fef3c7', borderRadius: 10, padding: 10, gap: 2 },
  warnText: { fontSize: 12, color: '#92400e', lineHeight: 17 },
  questionCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#ddd6fe', borderRadius: 12, padding: 12, gap: 8 },
  questionText: { fontSize: 13, color: '#1e293b', lineHeight: 19 },
  questionField: { fontSize: 10, color: '#94a3b8' },
  answerChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#c4b5fd', backgroundColor: '#fff' },
  answerChipText: { fontSize: 12, fontWeight: '600', color: '#5b21b6' },
  skipText: { fontSize: 12, color: '#94a3b8' },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: '#1e293b',
  },
  inputMissing: { borderColor: '#fca5a5' },
  numberInput: { textAlign: 'center', fontWeight: '700', width: 120 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0' },
  chipActive: { backgroundColor: '#6366f1', borderColor: '#6366f1' },
  chipText: { fontSize: 12, color: '#475569', fontWeight: '500' },
  chipTextActive: { color: '#fff', fontWeight: '700' },
  qtyBtn: { width: 28, height: 28, borderRadius: 8, backgroundColor: '#eef2ff', justifyContent: 'center', alignItems: 'center' },
  qtyBtnText: { fontSize: 14, color: '#4f46e5', fontWeight: '700' },
  datePreview: { fontSize: 12, fontWeight: '700', color: '#6d28d9' },
  miniBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#f1f5f9' },
  miniBtnText: { fontSize: 12, color: '#475569', fontWeight: '600' },
  rerunText: { fontSize: 12, color: '#7c3aed', fontWeight: '600' },
  estimateBox: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#e2e8f0', padding: 12 },
  estimateRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2, gap: 8 },
  estimateKey: { fontSize: 12, color: '#64748b', flex: 1 },
  estimateVal: { fontSize: 12, color: '#475569', fontVariant: ['tabular-nums'] },
  estimateTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  estimateTotalLabel: { fontSize: 13, fontWeight: '600', color: '#334155' },
  estimateTotal: { fontSize: 16, fontWeight: '800', color: '#1e293b', fontVariant: ['tabular-nums'] },
  successBox: { backgroundColor: '#ecfdf5', borderWidth: 1, borderColor: '#a7f3d0', borderRadius: 12, padding: 14, gap: 4 },
  successTitle: { fontSize: 14, fontWeight: '700', color: '#065f46' },
  successText: { fontSize: 12, color: '#047857', lineHeight: 18 },
  linkBox: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#c7d2fe', padding: 12, gap: 8 },
  linkUrl: { fontSize: 12, color: '#334155', fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }) },
  errorBox: { backgroundColor: '#fef2f2', borderRadius: 10, padding: 10 },
  errorText: { fontSize: 12, color: '#dc2626' },
  primaryBtn: { backgroundColor: '#7c3aed', borderRadius: 12, paddingVertical: 13, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 10,
    backgroundColor: '#fff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  ghostBtn: { paddingHorizontal: 18, justifyContent: 'center', borderRadius: 12, backgroundColor: '#f1f5f9' },
  ghostBtnText: { fontSize: 14, color: '#475569', fontWeight: '600' },
});
