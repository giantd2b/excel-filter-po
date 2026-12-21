// What THIS booking gets — the package's generic feature list narrowed to the customer's actual
// choices (food mode, who invites/brings the monks, guest count). Presentation only: prices,
// tiers and rules still come from calc.ts / packages.ts.
import { MONK_TRANSPORT_OPTIONS, addonQuantity, applicableAddons, featuresFor, monkArrangementOf, pkgById, timeOptsFor } from '../data/packages';
import type { BookingForm } from './calc';

const NONE = new Set(['ไม่รวม', '—', '-']);

export interface ActiveFeatures {
  /** in the package for this booking */
  included: [string, string][];
  /** not part of this package */
  excluded: string[];
  /** things the host takes care of */
  host: string[];
}

/** the tent that comes with a full package at this party size (rule: calc.ts tentRecommendation + FAQ) */
export function includedTent(f: BookingForm): string {
  if (f.foodMode === 'table') return `เต็นท์ใหญ่ 5x12 เมตร ${f.tables >= 20 ? 2 : 1} หลัง`;
  return f.guests >= 50 ? 'เต็นท์ใหญ่ 5x12 เมตร 1 หลัง' : 'เต็นท์เล็ก 3x3 เมตร';
}

export function activeFeatures(f: BookingForm): ActiveFeatures {
  const pkg = pkgById(f.pkg);
  const arrangement = monkArrangementOf(f);
  const included: [string, string][] = [];
  const excluded: string[] = [];
  const host: string[] = [];
  for (const [k, v] of featuresFor(pkg, f.monks)) {
    if (/นิมนต์/.test(k)) {
      if (arrangement === 'team') included.push(['นิมนต์และรับ-ส่งพระ', 'ทีมงานดูแลให้ รวมในแพ็กเกจ']);
      else if (arrangement === 'invite') {
        included.push(['รับ-ส่งพระ', 'ทีมงานรับ-ส่งให้ (วัด-สถานที่จัดงาน ไป-กลับ ไม่เกิน 20 กม.)']);
        host.push('เจ้าภาพนิมนต์พระเอง');
      } else host.push('เจ้าภาพนิมนต์และรับส่งพระเอง');
      continue;
    }
    if (pkg.kind === 'full') {
      if (/^อาหารบุฟเฟต์/.test(k)) {
        if (f.foodMode === 'buffet') included.push([`อาหารบุฟเฟต์ ${f.guests} ท่าน`, v]);
        continue;
      }
      if (/^เมนูโต๊ะจีน/.test(k)) {
        if (f.foodMode === 'table') included.push([`โต๊ะจีน ${f.tables} โต๊ะ`, v]);
        continue;
      }
      if (/เต็นท์/.test(k)) {
        included.push(['โต๊ะ เก้าอี้ และเต็นท์', `รวมโต๊ะและเก้าอี้ตามจำนวนแขก · ${includedTent(f)}`]);
        continue;
      }
    }
    if (NONE.has(v.trim())) excluded.push(k);
    else included.push([k, v]);
  }
  if (pkg.kind === 'ceremony') excluded.push('อาหารเลี้ยงแขก');
  return { included, excluded, host };
}

/** "พระ 7 รูป · บุฟเฟต์ 40 ท่าน" */
export function selectionLine(f: BookingForm): string {
  const pkg = pkgById(f.pkg);
  const parts = [`พระ ${f.monks} รูป`];
  if (pkg.kind === 'full') parts.push(f.foodMode === 'table' ? `โต๊ะจีน ${f.tables} โต๊ะ` : `บุฟเฟต์ ${f.guests} ท่าน`);
  else parts.push('อาหารถวายพระ ไม่รวมเลี้ยงแขก');
  return parts.join(' · ');
}

/** who invites / brings the monks, in the host's words */
export function arrangementLine(f: BookingForm): string {
  const a = monkArrangementOf(f);
  if (a === 'self') return 'เจ้าภาพนิมนต์และรับส่งพระเอง';
  if (a === 'invite') return 'เจ้าภาพนิมนต์พระเอง ทีมงานรับ-ส่งให้';
  return MONK_TRANSPORT_OPTIONS.find((o) => o.id === 'team')!.label;
}

/** picked add-ons as "เต็นท์เล็กเพิ่ม 1 หลัง" */
export function addonLines(f: BookingForm): string[] {
  return applicableAddons(f.pkg)
    .filter((a) => f.addons.includes(a.id))
    .map((a) => (a.multi ? `${a.label} ${addonQuantity(a, f)} หลัง` : a.label));
}

/** "ถวายเพล" for the stored slot value */
export function timeShort(f: BookingForm): string {
  return timeOptsFor(pkgById(f.pkg).line).find((t) => t.v === f.time)?.label ?? f.time;
}
