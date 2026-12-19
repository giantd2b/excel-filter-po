import { pkgById } from '../data/packages';
import type { BookingForm } from './calc';
import { getVisit } from './visit';

export interface BookingResult {
  code: string;
  estimatedTotal: number;
  packageName: string;
  /** public read-only quotation link from flowaccount-app (null when it could not be created) */
  quotationUrl?: string | null;
  quotationDocNo?: string | null;
  /** VAT (7%) and total including VAT when the customer asked for a tax invoice */
  vatAmount?: number;
  grandTotal?: number;
  depositAmount?: number | null;
}

/** Identity behind a /booking/?ref=<token> link created by sales in the CRM inbox. */
export interface BookingPreset {
  occasion?: string | null;
  eventDate?: string | null;
  timeSlot?: string | null;
  packageId: string;
  foodMode: 'buffet' | 'table';
  guests: number;
  tables: number;
  monks: number;
  /** catering buffet: savoury dishes 5–8 */
  dishCount?: number | null;
  selfInvite?: boolean | null;
  selfTransport: boolean;
  addons: string[];
  /** quantity per multi add-on (เต็นท์) */
  addonQty?: Record<string, number> | null;
  note?: string | null;
  /** true/false fixed by sales, null = customer decides */
  wantVat?: boolean | null;
  /** deposit fixed by the admin (บาท) */
  depositAmount?: number | null;
}

export interface BookingLinkInfo {
  customerName: string;
  phone: string | null;
  channel: string;
  packageId: string | null;
  /** set when sales fixed the whole package (quick booking) */
  preset: BookingPreset | null;
  packageName: string | null;
  estimatedTotal: number | null;
  /** deposit fixed on the link (manual or computed when the link was made) */
  depositAmount: number | null;
}

export async function getBookingLink(token: string): Promise<BookingLinkInfo | null> {
  try {
    const res = await fetch(`/api/bookings/link/${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    return (await res.json()) as BookingLinkInfo;
  } catch {
    return null;
  }
}

export async function submitBooking(f: BookingForm, ref?: string | null): Promise<BookingResult> {
  const body = {
    occasion: f.occasion,
    eventDate: f.date,
    timeSlot: f.time,
    tambon: f.tambon || undefined,
    amphoe: f.amphoe || undefined,
    province: f.province || undefined,
    zip: f.zip || undefined,
    venue: f.venue || undefined,
    packageId: f.pkg,
    foodMode: f.foodMode,
    guests: f.guests,
    tables: f.tables,
    monks: f.monks,
    // only buffet catering has a dish count; the server ignores it for every other package anyway
    dishCount: pkgById(f.pkg).unit === 'guest' ? f.dishCount : undefined,
    selfInvite: f.selfInvite,
    selfTransport: f.selfTransport,
    addons: f.addons,
    addonQty: Object.fromEntries(f.addons.filter((id) => (f.addonQty[id] ?? 1) > 1).map((id) => [id, f.addonQty[id]])),
    budget: f.budget || undefined,
    name: f.name,
    phone: f.phone,
    wantVat: f.wantVat,
    billingName: f.billingName.trim() || undefined,
    taxId: f.taxId.trim() || undefined,
    billingLine: f.billingLine.trim() || undefined,
    billingTambon: f.billingTambon || undefined,
    billingAmphoe: f.billingAmphoe || undefined,
    billingProvince: f.billingProvince || undefined,
    billingZip: f.billingZip || undefined,
    floor: f.floor.trim() || undefined,
    note: f.note || undefined,
    ref: ref || undefined,
    visit: getVisit(),
  };
  const res = await fetch('/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = 'ส่งข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';
    try {
      const j = await res.json();
      if (j?.message) msg = Array.isArray(j.message) ? j.message[0] : j.message;
    } catch {
      /* keep default message */
    }
    throw new Error(msg);
  }
  const data = await res.json();
  return { ...data, packageName: data.packageName || pkgById(f.pkg).name };
}
