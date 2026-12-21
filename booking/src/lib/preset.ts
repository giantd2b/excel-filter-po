// Prefill from a sister-site link, e.g. the price estimator on temboon.com:
//   /booking/?pkg=full-plus&food=table&tables=12&monks=7&self=1&tent=1
// Only choices travel in the link — never a price (the CRM recalculates it). Every value is
// checked here; anything missing, malformed or out of range is dropped and the form default stays.
import { MAX_ADDON_QTY, MONK_OPTIONS, applicableAddons, addonIncluded, type FoodMode, type Pkg } from '../data/packages';
import type { BookingForm } from './calc';

const KEYS = ['food', 'guests', 'tables', 'monks', 'self', 'tent'] as const;

/** whole number written with digits only, inside [min, max] — else undefined */
function int(raw: string | null, min: number, max: number): number | undefined {
  if (!raw || !/^\d{1,4}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= min && n <= max ? n : undefined;
}

/** true when the link carries at least one prefill parameter (even an invalid one) */
export function hasLinkPreset(q: URLSearchParams): boolean {
  return KEYS.some((k) => q.has(k));
}

/** the valid part of the link's choices, as a patch over the form (run formForPackage on the result) */
export function linkPreset(q: URLSearchParams, pkg: Pkg): Partial<BookingForm> {
  const out: Partial<BookingForm> = {};
  if (pkg.kind === 'full') {
    const food = q.get('food');
    if (food === 'buffet' || food === 'table') out.foodMode = food as FoodMode;
  }
  if (pkg.kind !== 'ceremony') {
    const guests = int(q.get('guests'), 20, 500);
    if (guests !== undefined) out.guests = guests;
    const tables = int(q.get('tables'), 8, 60);
    if (tables !== undefined) out.tables = tables;
  }
  if (pkg.kind !== 'catering') {
    const monks = int(q.get('monks'), 1, 99);
    if (monks !== undefined && MONK_OPTIONS.some((o) => o.monks === monks)) out.monks = monks;
    if (q.get('self') === '1') {
      out.selfInvite = true;
      out.selfTransport = true;
    }
  }
  const tent = int(q.get('tent'), 1, MAX_ADDON_QTY);
  if (tent !== undefined && !addonIncluded(pkg.id, 'tent') && applicableAddons(pkg.id).some((a) => a.id === 'tent')) {
    out.addons = ['tent'];
    out.addonQty = { tent };
  }
  return out;
}

export type PresetGap = 'food' | 'count' | 'monks';

/**
 * Parts of a link's selection that are missing or were rejected — the checkout asks the customer to
 * confirm just these before moving on (a link never skips a choice the booking needs).
 */
export function linkPresetGaps(q: URLSearchParams, pkg: Pkg): PresetGap[] {
  const got = linkPreset(q, pkg);
  const gaps: PresetGap[] = [];
  if (pkg.kind === 'full') {
    if (!got.foodMode) gaps.push('food');
    const mode = got.foodMode ?? 'buffet';
    if ((mode === 'table' ? got.tables : got.guests) === undefined) gaps.push('count');
  }
  if (pkg.kind !== 'catering' && got.monks === undefined) gaps.push('monks');
  return gaps;
}
