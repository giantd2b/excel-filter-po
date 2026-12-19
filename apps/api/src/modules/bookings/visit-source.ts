/**
 * Where a web booking's visitor came from (referrer + campaign tags captured by the booking page)
 * turned into one short Thai label for the LINE alert and the CRM bookings list.
 */
export interface VisitSourceInput {
  referrer?: string | null;
  landing?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  clickId?: string | null;
  at?: string | null;
  /** most recent visit that carried a source, when it is not the first one */
  last?: VisitSourceInput | null;
}

const AD_NETWORK: Record<string, string> = { facebook: 'Facebook/Instagram', google: 'Google', tiktok: 'TikTok', line: 'LINE' };
const PAID = /^(cpc|ppc|paid|paidsocial|paid_social|ads?|display|cpm)$/i;
// Facebook appends fbclid to every outbound click (organic posts and Messenger links too), so it
// proves the visit came from Facebook/Instagram but not that it was an ad. Google/TikTok/LINE click
// ids only exist on ad clicks.
const AD_ONLY_CLICK = new Set(['google', 'tiktok', 'line']);

function hostOf(url?: string | null): string {
  try {
    return url ? new URL(url).host.replace(/^www\./, '').toLowerCase() : '';
  } catch {
    return '';
  }
}

function pathOf(url?: string | null): string {
  try {
    const p = url ? decodeURIComponent(new URL(url).pathname).replace(/\/$/, '') : '';
    return p && p !== '' ? p : '';
  } catch {
    return '';
  }
}

function referrerLabel(referrer?: string | null): string {
  const h = hostOf(referrer);
  if (!h) return '';
  if (/(^|\.)google\./.test(h)) return 'ค้นหา Google';
  if (/(^|\.)bing\.com$/.test(h)) return 'ค้นหา Bing';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/.test(h)) return 'Facebook';
  if (/(^|\.)instagram\.com$/.test(h)) return 'Instagram';
  if (/(^|\.)(line\.me|line-apps\.com|lin\.ee)$/.test(h)) return 'LINE';
  if (/(^|\.)tiktok\.com$/.test(h)) return 'TikTok';
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'YouTube';
  if (/(^|\.)iristermboon\.com$/.test(h)) {
    const p = pathOf(referrer);
    return `เว็บไซต์ IRIS${p ? ` (${p.slice(0, 40)})` : ''}`;
  }
  return h;
}

/** Short label, or '' when the booking page sent nothing (bookings made before this existed). */
export function visitSourceLabel(v?: VisitSourceInput | null): string {
  if (!v || typeof v !== 'object') return '';
  const campaign = v.utmCampaign ? ` · ${v.utmCampaign}` : '';
  if (v.utmSource) {
    const paid = AD_ONLY_CLICK.has(v.clickId || '') || PAID.test(v.utmMedium || '');
    return `${paid ? 'โฆษณา ' : ''}${v.utmSource}${v.utmMedium && !paid ? `/${v.utmMedium}` : ''}${campaign}`.slice(0, 120);
  }
  if (v.clickId) {
    const paid = AD_ONLY_CLICK.has(v.clickId) || PAID.test(v.utmMedium || '');
    return `${paid ? 'โฆษณา ' : ''}${AD_NETWORK[v.clickId] || v.clickId}${campaign}`.slice(0, 120);
  }
  const ref = referrerLabel(v.referrer);
  if (ref) return `${ref}${campaign}`.slice(0, 120);
  return 'เข้าตรง (ไม่มีข้อมูลต้นทาง)';
}

const TOUCH_KEYS = ['referrer', 'landing', 'utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm', 'clickId', 'at'] as const;

function pickTouch(v?: VisitSourceInput | null): VisitSourceInput {
  const out: VisitSourceInput = {};
  if (!v || typeof v !== 'object') return out;
  for (const k of TOUCH_KEYS) {
    const val = v[k];
    if (typeof val === 'string' && val.trim()) out[k] = val.trim().slice(0, 300);
  }
  return out;
}

/**
 * Trim to the known keys and attach the label, ready to store on the booking row.
 * The top-level fields are the first visit; `last` is the most recent one that named a source.
 * The label leads with the last touch (what brought them in to book) and mentions the first when
 * they differ: "temboon/website · home (ครั้งแรก: ค้นหา Google)".
 */
export function normalizeVisitSource(v?: VisitSourceInput | null): (VisitSourceInput & { label: string; firstLabel?: string }) | null {
  if (!v || typeof v !== 'object') return null;
  const first = pickTouch(v);
  const last = pickTouch(v.last);
  const firstLabel = visitSourceLabel(first);
  const lastLabel = Object.keys(last).length ? visitSourceLabel(last) : '';
  if (!lastLabel || lastLabel === firstLabel) return { ...first, label: firstLabel };
  return { ...first, last, firstLabel, label: `${lastLabel} (ครั้งแรก: ${firstLabel})`.slice(0, 200) };
}
