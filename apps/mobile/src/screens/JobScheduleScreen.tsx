import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderHeight } from '@react-navigation/elements';
import * as Clipboard from 'expo-clipboard';
import { apiErrorMessage } from '../services/bookings';
import { connectSocket, getSocket } from '../services/socket';
import {
  askJobSchedule,
  getJobSchedule,
  getJobScheduleDay,
  type JobDayStatus,
  type JobScheduleDay,
  type JobScheduleFoodRow,
  type JobScheduleJob,
  type JobScheduleReport,
  type JobScheduleTypeRow,
} from '../services/jobSchedule';

const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const THAI_MONTHS_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const WEEK_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
const EXAMPLES = ['เสาร์หน้ารับงานบุญได้อีกกี่งาน', 'เดือนหน้าวันไหนยังว่างบ้าง'];

const bkkDay = (t: number) => new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10);
const fmtDay = (d: string) => `${Number(d.slice(8))} ${THAI_MONTHS[Number(d.slice(5, 7)) - 1]}`;
const fmtBaht = (n: number) => `฿${Math.round(n).toLocaleString('th-TH')}`;
const fmtBahtShort = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${Math.round(n)}`;
function monthRange(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}
function shiftMonth(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** same status colours / labels as the dashboard's คิวงาน page */
const STATUS: Record<JobDayStatus, { label: string; bar: string; bg: string; fg: string }> = {
  free: { label: 'ว่าง', bar: '#10b981', bg: '#ecfdf5', fg: '#047857' },
  busy: { label: 'ใกล้เต็ม', bar: '#f59e0b', bg: '#fffbeb', fg: '#b45309' },
  full: { label: 'เต็ม', bar: '#ef4444', bg: '#fef2f2', fg: '#b91c1c' },
  closed: { label: 'ปิดรับ', bar: '#94a3b8', bg: '#f1f5f9', fg: '#475569' },
  open: { label: '', bar: 'transparent', bg: '#f8fafc', fg: '#475569' },
};

/** colour follows the iris-job packType label, never its rank (mirrors JobScheduleParts.tsx) */
const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4'];
function typeColor(type: string) {
  if (type.includes('สงฆ์')) return PALETTE[0];
  if (type.includes('จัดเลี้ยงงานบุญ')) return PALETTE[1];
  if (type.includes('จัดเลี้ยงงานเลี้ยง')) return PALETTE[2];
  if (type.includes('จัดเลี้ยงงานแต่ง')) return PALETTE[3];
  if (type.includes('แต่ง')) return PALETTE[4];
  return '#94a3b8';
}
const Dot = ({ type }: { type: string }) => <View style={[styles.dot, { backgroundColor: typeColor(type) }]} />;

function customerReply(d: JobScheduleDay) {
  const day = `วัน${d.weekday}ที่ ${fmtDay(d.date)} ${Number(d.date.slice(0, 4)) + 543}`;
  if (d.status === 'full' || d.status === 'closed') return `${day} คิวงานเต็มแล้วค่ะ 🙏 สะดวกเป็นวันอื่นไหมคะ`;
  if (d.status === 'busy') return `${day} ยังรับงานได้ค่ะ แต่คิวใกล้เต็มแล้ว แนะนำให้จองไว้ก่อนนะคะ`;
  return `${day} ยังว่าง รับงานได้ค่ะ`;
}

/**
 * คิวงาน — month calendar of job load from iris-job, the AI queue assistant and
 * a day drill-down. Ceilings are set on the web (dashboard → คิวงาน → ตั้งเพดานงาน).
 */
export default function JobScheduleScreen() {
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const scrollRef = useRef<ScrollView>(null);
  const [month, setMonth] = useState(() => bkkDay(Date.now()).slice(0, 7));
  const [data, setData] = useState<JobScheduleReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [dayY, setDayY] = useState(0);

  const load = useCallback(async () => {
    const { from, to } = monthRange(month);
    try {
      setData(await getJobSchedule(from, to));
      setError(null);
    } catch (e: any) {
      setError(apiErrorMessage(e, 'โหลดคิวงานไม่สำเร็จ'));
    }
  }, [month]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  // live: the CRM relays iris-job job changes as `job-schedule:changed` on the inbox socket
  const [dayVersion, setDayVersion] = useState(0);
  const [lastLive, setLastLive] = useState<number | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handler = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLastLive(Date.now());
        loadRef.current();
        setDayVersion((v) => v + 1);
      }, 500);
    };
    let socket = getSocket();
    let cancelled = false;
    if (socket) socket.on('job-schedule:changed', handler);
    else {
      connectSocket()
        .then((s) => {
          if (cancelled) return;
          socket = s;
          s.on('job-schedule:changed', handler);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      socket?.off('job-schedule:changed', handler);
    };
  }, []);

  const pickDate = (date: string) => {
    setSelected(date);
    if (date.slice(0, 7) !== month) setMonth(date.slice(0, 7));
    setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, dayY - 12), animated: true }), 250);
  };

  const [y, m] = month.split('-').map(Number);
  const monthAgg = aggregateDays(data?.days || []);
  // no ceiling anywhere in the month → statuses can't say "full"
  const noCeiling = !!data && data.days.every((d) => d.max === null && d.status !== 'closed');

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: '#f8fafc' }}
      behavior="padding"
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : headerHeight}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 24, gap: 12 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        <AskBox onPickDate={pickDate} />

        <View style={styles.liveRow}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>
            อัปเดตอัตโนมัติ
            {lastLive
              ? ` · ล่าสุด ${new Date(lastLive).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
              : ''}
          </Text>
        </View>

        {noCeiling && (
          <View style={styles.warn}>
            <Text style={styles.warnText}>
              ยังไม่ได้ตั้ง Allotment (โควตารับงานต่อวัน) — บอกได้แค่จำนวนงาน ตั้งได้ในเว็บ (คิวงาน → ตั้งค่า Allotment)
            </Text>
          </View>
        )}

        <View style={styles.card}>
          <View style={styles.monthRow}>
            <TouchableOpacity onPress={() => setMonth(shiftMonth(month, -1))} style={styles.monthBtn} hitSlop={8}>
              <Text style={styles.monthArrow}>‹</Text>
            </TouchableOpacity>
            <Text style={styles.monthTitle}>
              {THAI_MONTHS_FULL[m - 1]} {y + 543}
            </Text>
            <TouchableOpacity onPress={() => setMonth(shiftMonth(month, 1))} style={styles.monthBtn} hitSlop={8}>
              <Text style={styles.monthArrow}>›</Text>
            </TouchableOpacity>
          </View>
          {error ? (
            <Text style={styles.error}>{error}</Text>
          ) : !data ? (
            <ActivityIndicator style={{ paddingVertical: 48 }} color="#6366f1" />
          ) : (
            <>
              <Calendar month={month} days={data.days} selected={selected} onSelect={pickDate} />
              <View style={styles.legend}>
                {(['free', 'busy', 'full', 'closed'] as const).map((s) => (
                  <View key={s} style={styles.legendItem}>
                    <View style={[styles.legendBar, { backgroundColor: STATUS[s].bar }]} />
                    <Text style={styles.legendText}>{STATUS[s].label}</Text>
                  </View>
                ))}
              </View>
            </>
          )}
        </View>

        {data && (
          <View style={styles.card}>
            <Text style={styles.muted}>สรุปเดือนนี้</Text>
            <View style={styles.summaryRow}>
              <Text style={styles.bigNum}>{data.totals.jobs}</Text>
              <Text style={styles.muted}> งาน</Text>
              {data.totals.revenue !== undefined && (
                <Text style={styles.summaryRevenue}>{fmtBaht(data.totals.revenue)}</Text>
              )}
            </View>
            {!noCeiling && (
              <Text style={styles.muted}>
                วันว่าง {data.totals.freeDays} · เต็ม/ปิดรับ {data.totals.fullDays}
              </Text>
            )}
            {monthAgg.types.length > 0 && (
              <View style={{ marginTop: 8 }}>
                <TypeBreakdown types={monthAgg.types} />
                <Text style={[styles.mutedSmall, { fontWeight: '400', marginTop: 4 }]}>แตะประเภทงานเพื่อดูรูปแบบอาหาร</Text>
              </View>
            )}
            {monthAgg.foods.length > 0 && <FoodSummary foods={monthAgg.foods} />}
          </View>
        )}

        <View style={styles.card} onLayout={(e) => setDayY(e.nativeEvent.layout.y)}>
          {selected ? (
            <DayDetail key={selected} date={selected} version={dayVersion} />
          ) : (
            <Text style={[styles.muted, { textAlign: 'center', paddingVertical: 16 }]}>แตะวันในปฏิทินเพื่อดูคิว</Text>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// ─── Type → food-style breakdown (mirrors JobScheduleParts.tsx) ──────────

/** job types; tap one to drill down into its food styles (iris-job foodType) */
function TypeBreakdown({ types }: { types: JobScheduleTypeRow[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (t: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });

  return (
    <View style={styles.box}>
      {types.map((t, i) => {
        const canOpen = (t.foods?.length || 0) > 0;
        const isOpen = open.has(t.type);
        return (
          <View key={t.type} style={i > 0 ? styles.divider : undefined}>
            <TouchableOpacity
              disabled={!canOpen}
              onPress={() => toggle(t.type)}
              activeOpacity={0.6}
              style={[styles.typeRow, { marginTop: 0, paddingVertical: 8, paddingHorizontal: 10 }]}
            >
              <Text style={[styles.chevron, !canOpen && { color: 'transparent' }]}>{isOpen ? '▾' : '▸'}</Text>
              <Dot type={t.type} />
              <Text style={styles.typeName} numberOfLines={1}>{t.type}</Text>
              <Text style={styles.typeCount}>
                {t.count}
                {t.max !== null && <Text style={styles.cellMax}>/{t.max}</Text>}
              </Text>
              {t.revenue !== undefined && <Text style={styles.typeRevenue}>{fmtBaht(t.revenue)}</Text>}
            </TouchableOpacity>
            {isOpen && (
              <View style={styles.foodList}>
                {t.foods.map((f) => (
                  <View key={f.foodType} style={styles.foodRow}>
                    <Text style={styles.foodName} numberOfLines={1}>{f.foodType}</Text>
                    {f.guest > 0 && <Text style={styles.foodGuest}>แขก {f.guest}</Text>}
                    <Text style={styles.foodCount}>{f.count}</Text>
                    {f.revenue !== undefined && <Text style={styles.typeRevenue}>{fmtBaht(f.revenue)}</Text>}
                  </View>
                ))}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** food styles across all job types */
function FoodSummary({ foods }: { foods: JobScheduleFoodRow[] }) {
  return (
    <View style={{ marginTop: 8 }}>
      <Text style={styles.mutedSmall}>🍽 รูปแบบอาหาร</Text>
      <View style={styles.chips}>
        {foods.map((f) => (
          <View key={f.foodType} style={styles.foodChip}>
            <Text style={styles.foodChipText}>
              {f.foodType} <Text style={{ fontWeight: '700' }}>{f.count}</Text>
              {f.guest > 0 ? <Text style={{ color: '#94a3b8' }}> · แขก {f.guest}</Text> : null}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** sum a range of days into type rows (with their food styles) and food totals */
function aggregateDays(days: JobScheduleDay[]) {
  const addFood = (map: Map<string, JobScheduleFoodRow>, f: JobScheduleFoodRow) => {
    const cur = map.get(f.foodType) || { foodType: f.foodType, count: 0, guest: 0 };
    cur.count += f.count;
    cur.guest += f.guest;
    if (f.revenue !== undefined) cur.revenue = (cur.revenue || 0) + f.revenue;
    map.set(f.foodType, cur);
  };
  const types = new Map<string, JobScheduleTypeRow>();
  const typeFoods = new Map<string, Map<string, JobScheduleFoodRow>>();
  const foods = new Map<string, JobScheduleFoodRow>();
  for (const d of days) {
    for (const t of d.byType) {
      if (!t.count) continue;
      const cur = types.get(t.type) || { type: t.type, count: 0, guest: 0, monk: 0, max: null, remaining: null, foods: [] };
      cur.count += t.count;
      cur.guest += t.guest;
      cur.monk += t.monk;
      if (t.revenue !== undefined) cur.revenue = (cur.revenue || 0) + t.revenue;
      types.set(t.type, cur);
      const fm = typeFoods.get(t.type) || new Map<string, JobScheduleFoodRow>();
      for (const f of t.foods || []) {
        addFood(fm, f);
        addFood(foods, f);
      }
      typeFoods.set(t.type, fm);
    }
  }
  const byCount = <T extends { count: number }>(a: T, b: T) => b.count - a.count;
  const typeList = [...types.values()].sort(byCount);
  for (const t of typeList) t.foods = [...(typeFoods.get(t.type)?.values() || [])].sort(byCount);
  return { types: typeList, foods: [...foods.values()].sort(byCount) };
}

// ─── Calendar ────────────────────────────────────────────────────────────

function Calendar({
  month,
  days,
  selected,
  onSelect,
}: {
  month: string;
  days: JobScheduleDay[];
  selected: string | null;
  onSelect: (d: string) => void;
}) {
  const today = bkkDay(Date.now());
  const byDate = new Map(days.map((d) => [d.date, d]));
  const { from, to } = monthRange(month);
  const lead = new Date(`${from}T00:00:00Z`).getUTCDay();
  const cells: (string | null)[] = [
    ...Array(lead).fill(null),
    ...Array.from({ length: Number(to.slice(8)) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));

  return (
    <View>
      <View style={styles.week}>
        {WEEK_SHORT.map((w) => (
          <Text key={w} style={styles.weekLabel}>{w}</Text>
        ))}
      </View>
      {weeks.map((week, wi) => (
        <View key={wi} style={styles.week}>
          {week.map((date, i) => {
            if (!date) return <View key={i} style={styles.cellEmpty} />;
            const d = byDate.get(date);
            const st = d ? STATUS[d.status] : STATUS.open;
            const isSel = selected === date;
            return (
              <TouchableOpacity
                key={date}
                onPress={() => onSelect(date)}
                style={[styles.cell, date < today && styles.cellPast, isSel && styles.cellSelected]}
                activeOpacity={0.7}
              >
                <Text style={[styles.cellDay, date === today && styles.cellToday]}>{Number(date.slice(8))}</Text>
                {d && (d.total > 0 || d.max !== null) ? (
                  <Text style={styles.cellCount}>
                    {d.total}
                    {d.max !== null && <Text style={styles.cellMax}>/{d.max}</Text>}
                  </Text>
                ) : null}
                {d?.revenue ? <Text style={styles.cellRevenue}>{fmtBahtShort(d.revenue)}</Text> : null}
                {d && d.status !== 'open' && <View style={[styles.cellBar, { backgroundColor: st.bar }]} />}
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// ─── AI ask box ──────────────────────────────────────────────────────────

function AskBox({ onPickDate }: { onPickDate: (d: string) => void }) {
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ answer: string; days: JobScheduleDay[] } | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const ask = async (question: string) => {
    if (!question.trim() || loading) return;
    setQ(question);
    setLoading(true);
    setError('');
    setResult(null);
    try {
      setResult(await askJobSchedule(question.trim()));
    } catch (e: any) {
      setError(apiErrorMessage(e, 'ถามไม่สำเร็จ'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.askCard}>
      <Text style={styles.askTitle}>🤖 ถามผู้ช่วยคิวงาน</Text>
      <View style={styles.askRow}>
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="เช่น เสาร์ 15 พ.ย. รับงานบุญเพิ่มได้ไหม"
          placeholderTextColor="#94a3b8"
          style={styles.askInput}
          returnKeyType="send"
          onSubmitEditing={() => ask(q)}
          multiline={false}
        />
        <TouchableOpacity
          style={[styles.askBtn, (!q.trim() || loading) && { opacity: 0.5 }]}
          onPress={() => ask(q)}
          disabled={!q.trim() || loading}
        >
          {loading ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.askBtnText}>ถาม</Text>}
        </TouchableOpacity>
      </View>
      {!result && !loading && !error && (
        <View style={styles.chips}>
          {EXAMPLES.map((ex) => (
            <TouchableOpacity key={ex} style={styles.exChip} onPress={() => ask(ex)}>
              <Text style={styles.exChipText}>{ex}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {loading && <Text style={[styles.muted, { marginTop: 8 }]}>AI กำลังดูตารางงาน…</Text>}
      {!!error && <Text style={[styles.error, { marginTop: 8 }]}>{error}</Text>}
      {result && (
        <View style={styles.answer}>
          <Text style={styles.answerText} selectable>{result.answer}</Text>
          <View style={styles.chips}>
            {result.days.map((d) => (
              <TouchableOpacity
                key={d.date}
                style={[styles.dayChip, { backgroundColor: STATUS[d.status].bg }]}
                onPress={() => onPickDate(d.date)}
              >
                <Text style={[styles.dayChipText, { color: STATUS[d.status].fg }]}>
                  {fmtDay(d.date)} · {d.total}
                  {d.max !== null ? `/${d.max}` : ''} งาน
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <TouchableOpacity
            onPress={async () => {
              try { await Clipboard.setStringAsync(result.answer); } catch { /* clipboard unavailable */ }
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            style={{ alignSelf: 'flex-end', marginTop: 6 }}
          >
            <Text style={styles.link}>{copied ? '✓ คัดลอกแล้ว' : 'คัดลอกคำตอบ'}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

// ─── Day detail ──────────────────────────────────────────────────────────

/** `version` bumps on a live update — re-fetch in place */
function DayDetail({ date, version = 0 }: { date: string; version?: number }) {
  const [data, setData] = useState<(JobScheduleDay & { jobs: JobScheduleJob[] }) | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    getJobScheduleDay(date)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(apiErrorMessage(e, 'โหลดไม่สำเร็จ')));
    return () => {
      alive = false;
    };
  }, [date, version]);

  if (error) return <Text style={styles.error}>{error}</Text>;
  if (!data) return <ActivityIndicator style={{ paddingVertical: 24 }} color="#6366f1" />;
  const st = STATUS[data.status];
  const reply = customerReply(data);

  return (
    <View style={{ gap: 10 }}>
      <View>
        <Text style={styles.dayTitle}>
          วัน{data.weekday}ที่ {fmtDay(data.date)} {Number(data.date.slice(0, 4)) + 543}
        </Text>
        <View style={styles.dayMeta}>
          <Text style={styles.dayMetaText}>
            <Text style={{ fontWeight: '700', color: '#1e293b' }}>{data.total}</Text>
            {data.max !== null ? `/${data.max}` : ''} งาน
            {data.remaining !== null ? `  ·  เหลือ ${data.remaining}` : ''}
          </Text>
          {!!st.label && (
            <View style={[styles.statusPill, { backgroundColor: st.bg }]}>
              <Text style={[styles.statusPillText, { color: st.fg }]}>{st.label}</Text>
            </View>
          )}
          {data.revenue !== undefined && data.revenue > 0 && (
            <Text style={styles.dayMetaText}>มูลค่า {fmtBaht(data.revenue)}</Text>
          )}
        </View>
        {!!data.note && <Text style={styles.note}>หมายเหตุ: {data.note}</Text>}
      </View>

      {data.byType.length > 0 && <TypeBreakdown types={data.byType} />}
      {data.byFood?.length > 0 && <FoodSummary foods={data.byFood} />}

      <View style={styles.replyBox}>
        <Text style={styles.mutedSmall}>ข้อความตอบลูกค้า</Text>
        <Text style={styles.replyText} selectable>{reply}</Text>
        <TouchableOpacity
          onPress={async () => {
            try { await Clipboard.setStringAsync(reply); } catch { /* clipboard unavailable */ }
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Text style={styles.link}>{copied ? '✓ คัดลอกแล้ว' : 'คัดลอกข้อความ'}</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.mutedSmall}>งานในวันนี้ ({data.jobs.length})</Text>
      {data.jobs.length === 0 ? (
        <Text style={styles.muted}>ยังไม่มีงาน</Text>
      ) : (
        data.jobs.map((j, i) => (
          <View key={j.jobNo || i} style={styles.job}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              {j.type ? <View style={{ marginTop: 6 }}><Dot type={j.type} /></View> : null}
              <View style={{ flex: 1 }}>
                <Text style={styles.jobName}>{j.job || '-'}</Text>
                <Text style={styles.jobMeta}>
                  {[
                    j.jobNo,
                    `🕐 ${j.eventTime || '07:00'}`,
                    j.type,
                    j.guest ? `แขก ${j.guest}` : null,
                    j.monk ? `พระ ${j.monk}` : null,
                    [j.location, j.city].filter(Boolean).join(' · ') || null,
                  ]
                    .filter(Boolean)
                    .join('  ·  ')}
                </Text>
              </View>
              {j.revenue != null && j.revenue > 0 && <Text style={styles.jobRevenue}>{fmtBaht(j.revenue)}</Text>}
            </View>
          </View>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#e2e8f0', padding: 12 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -4 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#10b981' },
  liveText: { fontSize: 11, color: '#047857' },
  warn: { backgroundColor: '#fffbeb', borderColor: '#fde68a', borderWidth: 1, borderRadius: 10, padding: 10 },
  warnText: { fontSize: 12, color: '#92400e' },
  error: { color: '#dc2626', fontSize: 13, textAlign: 'center', paddingVertical: 12 },
  muted: { fontSize: 13, color: '#64748b' },
  mutedSmall: { fontSize: 12, color: '#64748b', fontWeight: '600' },
  link: { fontSize: 13, color: '#6366f1', fontWeight: '600', marginTop: 4 },

  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  monthBtn: { paddingHorizontal: 12, paddingVertical: 2 },
  monthArrow: { fontSize: 26, color: '#64748b', lineHeight: 28 },
  monthTitle: { fontSize: 16, fontWeight: '700', color: '#1e293b' },

  week: { flexDirection: 'row', gap: 3, marginBottom: 3 },
  weekLabel: { flex: 1, textAlign: 'center', fontSize: 11, color: '#94a3b8', fontWeight: '600' },
  cellEmpty: { flex: 1 },
  cell: {
    flex: 1,
    minHeight: 56,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#fff',
    paddingHorizontal: 3,
    paddingTop: 2,
    paddingBottom: 5,
    overflow: 'hidden',
  },
  cellPast: { backgroundColor: '#f8fafc', opacity: 0.55 },
  cellSelected: { borderColor: '#6366f1', borderWidth: 2 },
  cellDay: { fontSize: 11, fontWeight: '600', color: '#334155' },
  cellToday: { color: '#6366f1' },
  cellCount: { fontSize: 14, fontWeight: '700', color: '#1e293b', marginTop: 1 },
  cellMax: { fontSize: 11, fontWeight: '400', color: '#94a3b8' },
  cellRevenue: { fontSize: 9, color: '#94a3b8' },
  cellBar: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendBar: { width: 12, height: 5, borderRadius: 2 },
  legendText: { fontSize: 11, color: '#64748b' },

  summaryRow: { flexDirection: 'row', alignItems: 'baseline', marginTop: 2 },
  bigNum: { fontSize: 26, fontWeight: '700', color: '#1e293b' },
  summaryRevenue: { marginLeft: 'auto', fontSize: 15, fontWeight: '700', color: '#334155' },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  typeName: { flex: 1, fontSize: 13, color: '#475569' },
  typeCount: { fontSize: 13, fontWeight: '700', color: '#1e293b' },
  typeRevenue: { width: 92, textAlign: 'right', fontSize: 12, color: '#64748b' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chevron: { width: 12, fontSize: 12, color: '#94a3b8' },
  foodList: { backgroundColor: '#f8fafc', paddingBottom: 4 },
  foodRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 40, paddingRight: 10, paddingVertical: 4 },
  foodName: { flex: 1, fontSize: 12, color: '#475569' },
  foodGuest: { fontSize: 11, color: '#94a3b8' },
  foodCount: { minWidth: 20, textAlign: 'right', fontSize: 12, fontWeight: '700', color: '#334155' },
  foodChip: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  foodChipText: { fontSize: 12, color: '#334155' },

  askCard: { backgroundColor: '#f5f3ff', borderRadius: 14, borderWidth: 1, borderColor: '#ddd6fe', padding: 12 },
  askTitle: { fontSize: 14, fontWeight: '700', color: '#6d28d9', marginBottom: 8 },
  askRow: { flexDirection: 'row', gap: 8 },
  askInput: {
    flex: 1,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'ios' ? 10 : 8,
    fontSize: 14,
    color: '#1e293b',
  },
  askBtn: { backgroundColor: '#7c3aed', borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center', minWidth: 60, alignItems: 'center' },
  askBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  exChip: { backgroundColor: '#fff', borderColor: '#ddd6fe', borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  exChipText: { fontSize: 12, color: '#7c3aed' },
  answer: { marginTop: 10, backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#e2e8f0', padding: 10 },
  answerText: { fontSize: 14, lineHeight: 21, color: '#1e293b' },
  dayChip: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  dayChipText: { fontSize: 12, fontWeight: '600' },

  dayTitle: { fontSize: 16, fontWeight: '700', color: '#1e293b' },
  dayMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 4 },
  dayMetaText: { fontSize: 13, color: '#475569' },
  statusPill: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
  statusPillText: { fontSize: 11, fontWeight: '700' },
  note: { fontSize: 12, color: '#b45309', marginTop: 4 },
  box: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 10 },
  divider: { borderTopWidth: 1, borderTopColor: '#f1f5f9' },
  replyBox: { backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 10, padding: 10 },
  replyText: { fontSize: 14, color: '#1e293b', marginTop: 2 },
  job: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 10, padding: 10 },
  jobName: { fontSize: 14, fontWeight: '600', color: '#1e293b' },
  jobMeta: { fontSize: 11, color: '#64748b', marginTop: 2 },
  jobRevenue: { fontSize: 12, color: '#475569' },
});
