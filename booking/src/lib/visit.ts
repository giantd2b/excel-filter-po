/**
 * Where this visitor came from: the page that linked here and the campaign tags on the first URL.
 * The first visit is kept for 30 days (first touch), so a customer who arrives from an ad today and
 * books next week is still attributed to the ad. The most recent visit that carried a source is
 * kept too (last touch) and sent along when it differs, e.g. first site A, later booked from site B.
 * No personal data: click ids are reduced to which ad network they belong to.
 */
export interface VisitSource {
  referrer?: string;
  landing?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  /** ad network of a click id on the landing URL: facebook | google | tiktok | line */
  clickId?: string;
  /** ISO time of that visit */
  at?: string;
  /** most recent visit that carried a source, when it is not the first one */
  last?: Omit<VisitSource, 'last'>;
}

const KEY = 'iris_visit_v1';
const KEY_LAST = 'iris_visit_last_v1';
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const cut = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : undefined);

let current: VisitSource | null = null;
let latest: VisitSource | null = null;

function read(key = KEY): VisitSource | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as VisitSource;
    if (!v.at || Date.now() - new Date(v.at).getTime() > MAX_AGE_MS) return null;
    return v;
  } catch {
    return null;
  }
}

function fromThisPage(): VisitSource {
  const q = new URLSearchParams(window.location.search);
  let referrer: string | undefined;
  try {
    // only an outside page counts; moving between our own booking pages is not a source
    if (document.referrer && new URL(document.referrer).host !== window.location.host) {
      const r = new URL(document.referrer);
      referrer = cut(r.origin + r.pathname, 300);
    }
  } catch {
    /* malformed referrer: ignore */
  }
  const clickId = q.has('fbclid') ? 'facebook' : q.has('gclid') || q.has('gbraid') || q.has('wbraid') ? 'google' : q.has('ttclid') ? 'tiktok' : q.has('ldtag_cl') ? 'line' : undefined;
  return {
    referrer,
    landing: cut(window.location.pathname, 120),
    utmSource: cut(q.get('utm_source'), 80),
    utmMedium: cut(q.get('utm_medium'), 80),
    utmCampaign: cut(q.get('utm_campaign'), 120),
    utmContent: cut(q.get('utm_content'), 120),
    utmTerm: cut(q.get('utm_term'), 120),
    clickId,
    at: new Date().toISOString(),
  };
}

const hasSignal = (v: VisitSource) => !!(v.referrer || v.utmSource || v.utmCampaign || v.clickId);

/** Call once at startup, before anything rewrites the URL. */
export function captureVisit(): void {
  const now = fromThisPage();
  const saved = read();
  // keep the first touch, unless it told us nothing and this visit does
  current = saved && (hasSignal(saved) || !hasSignal(now)) ? saved : now;
  // last touch: this visit when it names a source, else the last one that did
  latest = hasSignal(now) ? now : read(KEY_LAST);
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
    if (latest) localStorage.setItem(KEY_LAST, JSON.stringify(latest));
  } catch {
    /* storage blocked: keep it in memory for this visit */
  }
}

export function getVisit(): VisitSource | undefined {
  if (!current) return undefined;
  const clean = (o: VisitSource) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v && k !== 'last')) as VisitSource;
  const out = clean(current);
  if (latest && latest.at !== current.at) out.last = clean(latest);
  return out;
}
