import api from './api';

// ─── Types ─────────────────────────────────────────────────────────────
// The bookings API is developed in parallel with this app, so every field
// except `id` is optional and consumers must tolerate missing values.

export type BookingStatus = 'NEW' | 'CONTACTED' | 'CONFIRMED' | 'DONE';

export interface MeritBooking {
  id: string;
  code?: string;
  status?: BookingStatus | string;
  occasion?: string;
  eventDate?: string;
  timeSlot?: string;
  tambon?: string | null;
  amphoe?: string | null;
  province?: string | null;
  zip?: string | null;
  venue?: string | null;
  packageId?: string;
  packageName?: string;
  foodMode?: string;
  guests?: number;
  tables?: number;
  monks?: number;
  /** catering buffet: savoury dishes 5–8 */
  dishCount?: number | null;
  /** customer invites the monks themselves (selfTransport = they drive them too) */
  selfInvite?: boolean;
  selfTransport?: boolean;
  addons?: string[];
  /** computed by the API from packageId — 'catering' = บุฟเฟต์/โต๊ะจีน (no monks) */
  packageKind?: 'ceremony' | 'full' | 'catering' | string | null;
  packageLine?: 'merit' | 'buffet' | 'chinese' | string | null;
  budget?: string | null;
  customerName?: string;
  phone?: string;
  note?: string | null;
  estimatedTotal?: number;
  source?: string; // web | chat_link
  customerId?: string | null;
  channel?: string | null;
  chatCustomerName?: string | null;
  salesName?: string | null;
  customerAddress?: string | null;
  billingName?: string | null;
  taxId?: string | null;
  billingLine?: string | null;
  billingTambon?: string | null;
  billingAmphoe?: string | null;
  billingProvince?: string | null;
  billingZip?: string | null;
  floor?: string | null;
  wantVat?: boolean | null;
  depositAmount?: number | null;
  depositManual?: boolean;
  /** travel fee of the venue district, already included in estimatedTotal */
  travelFee?: number;
  travelArea?: string | null;
  quotationDocNo?: string | null;
  quotationUrl?: string | null;
  quotationPublicUrl?: string | null;
  quotationCreatedAt?: string | null;
  quotationSentAt?: string | null;
  quotationSendStatus?: 'sent' | 'sending' | 'failed' | null;
  createdAt?: string;
}

export interface BookingPreset {
  occasion?: string;
  eventDate?: string;
  timeSlot?: string;
  packageId: string;
  foodMode: 'buffet' | 'table';
  guests: number;
  tables: number;
  monks: number;
  /** catering buffet: savoury dishes 5–8 (omit for other packages) */
  dishCount?: number | null;
  /** customer invites the monks themselves (selfTransport = they drive them too) */
  selfInvite?: boolean;
  selfTransport: boolean;
  addons: string[];
  /** quantity per multi add-on bought more than once; absent = 1 */
  addonQty?: Record<string, number>;
  note?: string;
  /** true/false fixed by sales; null/omitted = customer chooses */
  wantVat?: boolean | null;
  /** admin's manual deposit (บาท); null/omitted = FA's stepped rule on the food cost */
  depositAmount?: number | null;
  /** district / province of the event venue when known — only drives the travel fee in the estimate */
  amphoe?: string;
  province?: string;
}

export interface BookingEstimate {
  total: number;
  vatAmount: number;
  grandTotal: number;
  foodAmount: number;
  depositAmount: number;
  depositManual: boolean;
  packageName?: string;
  rows: { k: string; v: string }[];
}

export interface BookingLink {
  token?: string;
  url: string;
  customerName?: string;
  channel?: string;
  packageId?: string | null;
  preset?: BookingPreset | null;
  packageName?: string | null;
  estimatedTotal?: number | null;
  depositAmount?: number | null;
  createdAt?: string;
  createdByName?: string | null;
  openCount?: number;
  lastOpenedAt?: string | null;
  bookingCount?: number;
}

export interface BookingsListResponse {
  bookings: MeritBooking[];
  statusCounts: Record<string, number>;
  total: number;
}

export interface CustomerBookingsResponse {
  bookings: MeritBooking[];
  links: BookingLink[];
}

export type PricingLine = 'merit' | 'buffet' | 'chinese';

export interface PricingPackage {
  id: string;
  name: string;
  /** ceremony / full = merit packages with monks; catering = บุฟเฟต์ / โต๊ะจีน (food only) */
  kind?: 'ceremony' | 'full' | 'catering' | string;
  line?: PricingLine | string;
  /** catering: priced per guest (บุฟเฟต์) or per table (โต๊ะจีน) */
  unit?: 'guest' | 'table' | null;
  minCount?: number | null;
  courses?: number | null;
  /** add-on ids the package already covers (PRIME → drape); the API sends this, fallbacks mirror it */
  includedAddons?: string[];
  /** menu posters available to push into a chat ('buffet' pages / 'table' poster); empty = no menu */
  menuParts?: MenuPart[];
  /** stand-alone โต๊ะจีน: orders below `below` tables pay `fee` บาท/โต๊ะ on top (priced by the API) */
  smallOrder?: { below: number; fee: number } | null;
}

export interface PricingAddon {
  id: string;
  label: string;
  price?: number;
  /** 'table' = price × tables (เครื่องดื่มโต๊ะจีน) */
  perUnit?: 'table' | null;
  /** package lines that offer the add-on */
  lines?: string[];
  /** can be bought more than once (เต็นท์) — quantity travels in BookingPreset.addonQty */
  multi?: boolean;
}

export interface MonkOption {
  monks: number;
  discount: number;
  note?: string | null;
}

export type MonkArrangement = 'team' | 'invite' | 'self';

export interface MonkTransportOption {
  id: MonkArrangement;
  label: string;
  sub: string;
  selfInvite: boolean;
  selfTransport: boolean;
}

export interface PricingResponse {
  packages: PricingPackage[];
  addons: PricingAddon[];
  monkOptions: MonkOption[];
  monkTransportOptions: MonkTransportOption[];
  /** travel fee by อำเภอ/เขต of the event venue (from the travel-fee settings) */
  travelFees: Record<string, number>;
}

// Full payload of GET /bookings/pricing (read-only price view, mirrors dashboard BookingPricingSettings)
export interface TierConfig {
  tiers: [number, number][]; // [min count, package price]
  extra: number; // per extra guest / table above the tier
}
export interface PackagePricing {
  base?: number | null;
  buffet?: TierConfig | null;
  table?: TierConfig | null;
  /** catering buffet: dish count ("5".."8") → price per guest */
  perHead?: Record<string, number> | null;
  /** catering Chinese table: price per table */
  perTable?: number | null;
}
export interface PricingSettings {
  pricing: {
    packages: Record<string, PackagePricing>;
    addons: Record<string, number>;
    selfTransportDiscount: number;
    /** monk count (as a string key) → discount off the 9-monk price */
    monkDiscounts: Record<string, number>;
  };
  packages: PricingPackage[];
  addons: (PricingAddon & { code?: string | null })[];
  monkOptions: MonkOption[];
  source?: 'flowaccount' | 'cache' | string;
  fetchedAt?: string;
  catalogError?: string | null;
  missingCodes: string[];
  usedCodes: Record<string, { buffet?: Record<number, string>; table?: Record<number, string>; base?: string; catering?: string }>;
  travelFees: Record<string, number>;
  appUrl?: string;
}

export interface BookingQuotationResult {
  booking?: MeritBooking;
  docNo?: string;
  quotationUrl?: string | null;
  publicUrl?: string | null;
  reused?: boolean;
  warnings?: string[];
}

// ─── Helpers ───────────────────────────────────────────────────────────

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Nest returns `message` as a string or string[]; axios wraps it under response.data. */
export function apiErrorMessage(err: any, fallback = 'ทำรายการไม่สำเร็จ'): string {
  const m = err?.response?.data?.message;
  if (Array.isArray(m)) return m.join(', ');
  if (typeof m === 'string' && m) return m;
  return err?.message || fallback;
}

/** Drop empty optional strings so the API validators see undefined, not "". dishCount only travels for buffet catering. */
export function cleanPreset(p: BookingPreset, pkg?: PricingPackage | null): BookingPreset {
  return {
    ...p,
    dishCount: pkg?.kind === 'catering' && pkg.unit === 'guest' ? p.dishCount ?? 6 : undefined,
    occasion: p.occasion?.trim() || undefined,
    eventDate: p.eventDate || undefined,
    timeSlot: p.timeSlot || undefined,
    note: p.note?.trim() || undefined,
    wantVat: typeof p.wantVat === 'boolean' ? p.wantVat : undefined,
    depositAmount: typeof p.depositAmount === 'number' ? p.depositAmount : undefined,
    amphoe: p.amphoe?.trim() || undefined,
    province: p.province?.trim() || undefined,
  };
}

// ─── API ───────────────────────────────────────────────────────────────

export async function listBookings(opts: { status?: string; source?: string; q?: string } = {}): Promise<BookingsListResponse> {
  const params: Record<string, string> = {};
  if (opts.status && opts.status !== 'ALL') params.status = opts.status;
  if (opts.source && opts.source !== 'ALL') params.source = opts.source;
  if (opts.q?.trim()) params.q = opts.q.trim();
  const { data } = await api.get('/bookings', { params });
  return {
    bookings: arr<MeritBooking>(data?.bookings),
    statusCounts: data?.statusCounts || {},
    total: Number(data?.total ?? 0),
  };
}

/** Fields sales may correct on a booking (package / guests are not editable — a different package is a new booking). */
export interface UpdateBookingPatch {
  customerName?: string; phone?: string; occasion?: string; eventDate?: string; timeSlot?: string;
  venue?: string; tambon?: string; amphoe?: string; province?: string; zip?: string; floor?: string;
  billingName?: string; taxId?: string; billingLine?: string; billingTambon?: string; billingAmphoe?: string; billingProvince?: string; billingZip?: string;
  wantVat?: boolean; note?: string;
}

/** PATCH /bookings/:id — re-derives travel fee + estimate and syncs open quotations; returns warnings to show. */
export async function updateBooking(id: string, patch: UpdateBookingPatch): Promise<{ booking: MeritBooking; warnings: string[] }> {
  const { data } = await api.patch(`/bookings/${id}`, patch, { timeout: 45000 });
  return { booking: data?.booking || {}, warnings: arr<string>(data?.warnings) };
}

export async function updateBookingStatus(id: string, status: string): Promise<MeritBooking> {
  const { data } = await api.patch(`/bookings/${id}/status`, { status });
  return data;
}

export async function deleteBooking(id: string): Promise<void> {
  await api.delete(`/bookings/${id}`);
}

/** Create (idempotently) the flowaccount-app quotation. Slow round-trip → long timeout. */
export async function createBookingQuotation(id: string): Promise<BookingQuotationResult> {
  const { data } = await api.post(`/bookings/${id}/quotation`, {}, { timeout: 45000 });
  return data || {};
}

/** Push the quotation's public link into the customer's LINE/FB chat. */
export async function sendBookingQuotationToChat(id: string): Promise<void> {
  await api.post(`/bookings/${id}/send-quotation`, {}, { timeout: 30000 });
}

export async function estimateBooking(preset: BookingPreset): Promise<BookingEstimate> {
  const { data } = await api.post('/bookings/estimate', preset, { timeout: 30000 });
  const total = Number(data?.total ?? 0);
  return {
    total,
    vatAmount: Number(data?.vatAmount ?? 0),
    grandTotal: Number(data?.grandTotal ?? total),
    foodAmount: Number(data?.foodAmount ?? 0),
    depositAmount: Number(data?.depositAmount ?? 0),
    depositManual: !!data?.depositManual,
    packageName: data?.packageName,
    rows: arr(data?.rows),
  };
}

export async function createBookingLink(
  customerId: string,
  opts: { packageId?: string; preset?: BookingPreset } = {},
): Promise<BookingLink> {
  const { data } = await api.post('/bookings/link', { customerId, ...opts }, { timeout: 30000 });
  return data;
}

export async function getCustomerBookings(customerId: string): Promise<CustomerBookingsResponse> {
  const { data } = await api.get(`/bookings/by-customer/${customerId}`);
  return { bookings: arr(data?.bookings), links: arr(data?.links) };
}

const feeMap = (v: unknown): Record<string, number> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {};

export async function getBookingPricing(): Promise<PricingResponse> {
  const { data } = await api.get('/bookings/pricing');
  return {
    packages: arr(data?.packages),
    addons: arr(data?.addons),
    monkOptions: arr(data?.monkOptions),
    monkTransportOptions: arr(data?.monkTransportOptions),
    travelFees: feeMap(data?.travelFees),
  };
}

function shapePricingSettings(data: any): PricingSettings {
  return {
    pricing: {
      packages: data?.pricing?.packages || {},
      addons: data?.pricing?.addons || {},
      selfTransportDiscount: Number(data?.pricing?.selfTransportDiscount ?? 0),
      monkDiscounts: data?.pricing?.monkDiscounts || {},
    },
    packages: arr(data?.packages),
    addons: arr(data?.addons),
    monkOptions: arr(data?.monkOptions),
    source: data?.source,
    fetchedAt: data?.fetchedAt,
    catalogError: data?.catalogError ?? null,
    missingCodes: arr(data?.missingCodes),
    usedCodes: data?.usedCodes || {},
    travelFees: feeMap(data?.travelFees),
    appUrl: data?.appUrl,
  };
}

/** Read-only price view (same payload the dashboard's ราคาแพ็กเกจ tab renders). */
export async function getBookingPricingSettings(): Promise<PricingSettings> {
  const { data } = await api.get('/bookings/pricing');
  return shapePricingSettings(data);
}

/** Bypass the 5-minute catalog cache and re-read prices from IRIS Quotation. */
export async function refreshBookingPricing(): Promise<PricingSettings> {
  const { data } = await api.post('/bookings/pricing/refresh', {}, { timeout: 30000 });
  return shapePricingSettings(data);
}

export async function sendChatMessage(body: { oduserId: string; docId: string; text: string; channel: string }) {
  await api.post('/messages/send', body, { timeout: 15000 });
}

// ── ส่งเมนูเข้าแชต: menu posters + caption pushed by the API (one message per poster) ──

export type MenuPart = 'buffet' | 'table';
export type MenuPartChoice = MenuPart | 'all';

export interface MenuPreview {
  packageId: string;
  packageName: string;
  part: MenuPartChoice;
  parts: MenuPart[];
  images: string[];
  text: string;
  detailUrl: string;
}

export async function getBookingMenuPreview(packageId: string, part: MenuPartChoice = 'all', withLink = true): Promise<MenuPreview> {
  const { data } = await api.get(`/bookings/menu/${encodeURIComponent(packageId)}`, {
    params: { part, withLink: withLink ? '1' : '0' },
  });
  return data;
}

export async function sendBookingMenuToChat(body: {
  customerId: string;
  packageId: string;
  part?: MenuPartChoice;
  withLink?: boolean;
  text?: string;
}): Promise<{ sent: boolean; images: number; messageIds: string[] }> {
  // 7 pushes in sequence on the server can take a while on a slow LINE/FB round-trip
  const { data } = await api.post('/bookings/menu/send', body, { timeout: 60000 });
  return data;
}
