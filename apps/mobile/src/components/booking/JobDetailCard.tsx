import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { apiErrorMessage, sendChatMessage } from '../../services/bookings';
import { getJobViewLink, type CustomerJobDetail, type JobPaymentState } from '../../services/customerJobs';

const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const WEEKDAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const thaiDate = (d: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  return `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${THAI_MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`;
};
const baht = (n: number) => `฿${Math.round(n).toLocaleString('th-TH')}`;
const IRIS_JOB_WEB = 'https://iris-job.vercel.app';

/** same wording as the customer's own job page */
function PaymentChip({ label, amount, state }: { label: string; amount: number | null; state: JobPaymentState }) {
  if (!amount || amount <= 0) return null;
  const look =
    state.status === 'paid'
      ? { text: 'ชำระแล้ว', bg: '#ecfdf5', fg: '#047857' }
      : state.status === 'reviewing'
        ? { text: 'กำลังตรวจสลิป', bg: '#fffbeb', fg: '#b45309' }
        : { text: 'รอชำระ', bg: '#f1f5f9', fg: '#475569' };
  return (
    <View style={[styles.chip, { backgroundColor: look.bg }]}>
      <Text style={[styles.chipText, { color: look.fg }]}>
        {label} {baht(amount)} · <Text style={{ fontWeight: '700' }}>{look.text}</Text>
      </Text>
    </View>
  );
}

const MENU_STATUS: Record<string, { text: string; color: string }> = {
  confirmed: { text: 'ยืนยันเมนูแล้ว', color: '#047857' },
  submitted: { text: 'ลูกค้าส่งเมนูแล้ว · รอยืนยัน', color: '#b45309' },
  draft: { text: 'ยังไม่ได้เลือกเมนู', color: '#64748b' },
};

/**
 * One iris-job job on the customer screen — read-only mirror of the staff card
 * (payment, team lead, menu) plus "send the customer their job page" into the chat.
 * Editing stays in iris-job. Mirrors dashboard components/inbox/JobDetailCard.tsx.
 */
export default function JobDetailCard({
  job,
  customer,
}: {
  job: CustomerJobDetail;
  customer: { id: string; oduserId?: string; channel?: string };
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<'link' | 'send' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [url, setUrl] = useState<string | null>(job.viewUrl);

  const link = async () => {
    if (url) return url;
    const u = await getJobViewLink(customer.id, job.pk);
    setUrl(u);
    return u;
  };

  const prepareSend = async () => {
    setBusy('link');
    setNote(null);
    try {
      const u = await link();
      const when = job.due ? ` วันที่ ${thaiDate(job.due)}` : '';
      setDraft(`รายละเอียดงานของคุณลูกค้า${when} ดูได้ที่ลิงก์นี้ค่ะ 🙏\n(สถานะการชำระเงิน เมนูอาหาร และเบอร์หัวหน้าทีมวันงาน)\n${u}`);
    } catch (e) {
      setNote({ ok: false, text: apiErrorMessage(e, 'สร้างลิงก์ไม่สำเร็จ') });
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!draft?.trim() || !customer.oduserId || !customer.channel) return;
    setBusy('send');
    try {
      await sendChatMessage({ oduserId: customer.oduserId, docId: customer.id, text: draft, channel: customer.channel });
      setDraft(null);
      setNote({ ok: true, text: 'ส่งลิงก์เข้าแชตแล้ว' });
    } catch (e) {
      setNote({ ok: false, text: apiErrorMessage(e, 'ส่งไม่สำเร็จ') });
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    setBusy('link');
    try {
      await Clipboard.setStringAsync(await link());
      setNote({ ok: true, text: 'คัดลอกลิงก์แล้ว' });
    } catch (e) {
      setNote({ ok: false, text: apiErrorMessage(e, 'คัดลอกไม่สำเร็จ') });
    } finally {
      setBusy(null);
    }
  };

  const menuStatus = job.menu ? MENU_STATUS[job.menu.status] || MENU_STATUS.draft : null;
  const place = [job.location, job.city].filter(Boolean).join(' · ');
  const facts = [
    job.type,
    job.foodType ? `🍽 ${job.foodType}` : null,
    job.guest ? `👥 ${job.guest} ท่าน` : null,
    job.monk ? `พระ ${job.monk} รูป` : null,
    place ? `📍 ${place}` : null,
    job.revenue ? baht(job.revenue) : null,
  ].filter(Boolean);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{job.job || 'งานจัดเลี้ยง'}</Text>
      {!!job.due && (
        <Text style={styles.date}>
          📅 {thaiDate(job.due)}
          {job.eventTime ? ` ${job.eventTime}` : ''}
          {job.jobNo ? <Text style={styles.jobNo}>  {job.jobNo}</Text> : null}
        </Text>
      )}
      {facts.length > 0 && <Text style={styles.facts}>{facts.join('  ·  ')}</Text>}

      <View style={styles.chips}>
        <PaymentChip label="มัดจำ" amount={job.deposit} state={job.payment.deposit} />
        <PaymentChip label="คงเหลือ" amount={job.balance} state={job.payment.balance} />
      </View>

      {job.teamLead && (
        <TouchableOpacity onPress={() => Linking.openURL(`tel:${job.teamLead!.phone}`).catch(() => {})}>
          <Text style={styles.lead}>
            👤 หัวหน้าทีมวันงาน <Text style={{ fontWeight: '700', color: '#334155' }}>{job.teamLead.name}</Text>{' '}
            <Text style={styles.linkText}>📞 {job.teamLead.phone}</Text>
          </Text>
        </TouchableOpacity>
      )}

      {job.menu && (
        <View style={styles.menuBox}>
          <TouchableOpacity style={styles.menuHead} onPress={() => setMenuOpen((v) => !v)} activeOpacity={0.6}>
            <Text style={styles.menuLabel} numberOfLines={1}>
              🍽 {job.menu.setLabel || 'เมนู'}
              {job.menu.setLabel?.startsWith('บุฟเฟต์') ? ` · ${job.menu.dishCount} อย่าง` : ''}
            </Text>
            {menuStatus && <Text style={[styles.menuStatus, { color: menuStatus.color }]}>{menuStatus.text}</Text>}
            <Text style={styles.chev}>{menuOpen ? '▴' : '▾'}</Text>
          </TouchableOpacity>
          {menuOpen && (
            <View style={{ paddingHorizontal: 10, paddingBottom: 8, gap: 6 }}>
              {job.menu.sections.length === 0 ? (
                <Text style={styles.muted}>ยังไม่มีรายการอาหาร</Text>
              ) : (
                job.menu.sections.map((s, i) => (
                  <View key={i}>
                    {!!s.title && <Text style={styles.sectionTitle}>{s.title}</Text>}
                    {s.items.map((it, j) => (
                      <Text key={j} style={styles.menuItem}>• {it}</Text>
                    ))}
                  </View>
                ))
              )}
              {!!job.menu.note && <Text style={styles.muted}>หมายเหตุ: {job.menu.note}</Text>}
              <Text style={styles.mutedSmall}>
                {job.menu.open ? 'เปิดให้ลูกค้าเลือกเมนูเองอยู่' : 'ปิดการเลือกเมนูของลูกค้า'}
              </Text>
            </View>
          )}
        </View>
      )}

      {draft !== null ? (
        <View style={styles.draftBox}>
          <Text style={styles.mutedSmall}>ข้อความที่จะส่งเข้าแชต</Text>
          <TextInput value={draft} onChangeText={setDraft} multiline style={styles.draftInput} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <TouchableOpacity onPress={() => setDraft(null)} style={styles.btnGhost}>
              <Text style={styles.btnGhostText}>ยกเลิก</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={send}
              disabled={busy === 'send' || !draft.trim() || !customer.oduserId}
              style={[styles.btnPrimary, (busy === 'send' || !draft.trim()) && { opacity: 0.5 }]}
            >
              {busy === 'send' ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.btnPrimaryText}>ส่ง</Text>}
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          <TouchableOpacity onPress={prepareSend} disabled={busy !== null} style={styles.btnOutline}>
            {busy === 'link' ? <ActivityIndicator size="small" color="#6366f1" /> : <Text style={styles.btnOutlineText}>📤 ส่งลิงก์หน้างาน</Text>}
          </TouchableOpacity>
          <TouchableOpacity onPress={copy} disabled={busy !== null}>
            <Text style={styles.linkText}>คัดลอกลิงก์</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={{ marginLeft: 'auto' }}
            onPress={() => Linking.openURL(`${IRIS_JOB_WEB}/jobs/${encodeURIComponent(job.id)}`).catch(() => {})}
          >
            <Text style={styles.mutedLink}>เปิดใน iris-job ↗</Text>
          </TouchableOpacity>
        </View>
      )}
      {note && <Text style={[styles.note, { color: note.ok ? '#059669' : '#dc2626' }]}>{note.text}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#f8fafc', borderRadius: 8, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: '#e2e8f0', gap: 6 },
  title: { fontSize: 13, fontWeight: '600', color: '#334155' },
  date: { fontSize: 11, color: '#6366f1', fontWeight: '600' },
  jobNo: { color: '#94a3b8', fontWeight: '400' },
  facts: { fontSize: 11, color: '#64748b', lineHeight: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  chipText: { fontSize: 11 },
  lead: { fontSize: 12, color: '#475569' },
  linkText: { fontSize: 12, color: '#6366f1', fontWeight: '600' },
  mutedLink: { fontSize: 11, color: '#64748b' },
  menuBox: { backgroundColor: '#fff', borderRadius: 6, borderWidth: 1, borderColor: '#e2e8f0' },
  menuHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
  menuLabel: { flexShrink: 1, fontSize: 12, fontWeight: '600', color: '#334155' },
  menuStatus: { marginLeft: 'auto', fontSize: 11 },
  chev: { fontSize: 12, color: '#94a3b8' },
  sectionTitle: { fontSize: 11, fontWeight: '700', color: '#64748b', marginBottom: 2 },
  menuItem: { fontSize: 12, color: '#475569', lineHeight: 18 },
  muted: { fontSize: 12, color: '#64748b' },
  mutedSmall: { fontSize: 11, color: '#94a3b8' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 2 },
  btnOutline: { borderWidth: 1, borderColor: '#c7d2fe', backgroundColor: '#fff', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, minWidth: 120, alignItems: 'center' },
  btnOutlineText: { fontSize: 12, color: '#6366f1', fontWeight: '600' },
  draftBox: { backgroundColor: '#fff', borderRadius: 8, borderWidth: 1, borderColor: '#c7d2fe', padding: 8, gap: 6 },
  draftInput: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 6, padding: 8, fontSize: 12, color: '#1e293b', minHeight: 80, textAlignVertical: 'top' },
  btnGhost: { paddingHorizontal: 12, paddingVertical: 6 },
  btnGhostText: { fontSize: 12, color: '#64748b' },
  btnPrimary: { backgroundColor: '#6366f1', borderRadius: 8, paddingHorizontal: 16, paddingVertical: 6, minWidth: 60, alignItems: 'center' },
  btnPrimaryText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  note: { fontSize: 11 },
});
