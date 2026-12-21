import { useEffect, useRef, useState } from 'react';
import { findPkg, pkgById, type Pkg, type PkgLine } from './data/packages';
import { formForPackage, initialForm, type BookingForm } from './lib/calc';
import { BRAND, SITE, SITE_FAMILY, isSiteLine } from './lib/site';
import { getBookingLink, type BookingLinkInfo } from './lib/api';
import { loadPricing } from './lib/pricing';
import { hasLinkPreset, linkPreset, linkPresetGaps, type PresetGap } from './lib/preset';
import Checkout, { type CheckoutFlow } from './screens/Checkout';
import Icon from './components/Icon';
import Home from './screens/Home';
import Detail from './screens/Detail';
import Wizard from './screens/Wizard';
import Done from './screens/Done';
import QuickBooking from './screens/QuickBooking';
import { PhoneIcon, charm } from './ui';

export interface SavedBooking {
  code: string;
  total: number;
  quotationUrl?: string | null;
  quotationDocNo?: string | null;
  rows: { k: string; v: string }[];
  f: BookingForm;
}

type Screen = 'home' | 'detail' | 'book' | 'quick' | 'done';

/**
 * Browser history entry per screen / wizard step, so the phone's back button (and the in-app
 * "ย้อนกลับ") walks back one step instead of leaving the page. depth = entries we pushed.
 */
interface NavState {
  screen: Screen;
  step: number;
  pkgId?: string;
  depth: number;
}
const navState = (): NavState | null => {
  const st = window.history.state as NavState | null;
  return st && typeof st.screen === 'string' ? st : null;
};

/** unsent wizard input survives a reload / a trip to LINE and back (this tab only) */
const DRAFT_KEY = `booking-draft:${SITE}`;
function loadDraft(): BookingForm | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    return raw ? { ...initialForm, ...JSON.parse(raw) } : null;
  } catch {
    return null;
  }
}
function saveDraft(f: BookingForm | null) {
  try {
    if (f) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(f));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* storage blocked — the form still works, it just isn't restored */
  }
}

/** which checkout navigation the unsent draft was using (3 steps from a sister-site link, 5 from a direct visit) */
const FLOW_KEY = `booking-flow:${SITE}`;
function loadFlow(): CheckoutFlow {
  try {
    return sessionStorage.getItem(FLOW_KEY) === 'imported' ? 'imported' : 'direct';
  } catch {
    return 'direct';
  }
}

/** default package when the wizard is entered from a line tab (same picks the wizard's line toggle makes) */
const PKGS_FIRST: Record<PkgLine, string> = { merit: 'ceremony-prime', buffet: 'buffet-standard', chinese: 'chinese-2300' };

export default function App() {
  // a reload keeps the history entry: reopen the same screen/step with the saved draft
  const restored = useRef<NavState | null>(navState());
  const draft = useRef<BookingForm | null>(restored.current && restored.current.screen !== 'done' ? loadDraft() : null);
  const [screen, setScreen] = useState<Screen>(() =>
    draft.current && restored.current && restored.current.screen !== 'quick' ? restored.current.screen : 'home',
  );
  const [pkgId, setPkgId] = useState(() => (draft.current && restored.current?.pkgId) || BRAND.defaultPkg);
  const [homeLine, setHomeLine] = useState<PkgLine>(BRAND.defaultLine);
  const [form, setForm] = useState<BookingForm>(() => draft.current || formForPackage(initialForm, BRAND.defaultPkg));
  // storefront theme + title (the same bundle serves /booking and /catering)
  useEffect(() => {
    document.documentElement.dataset.theme = SITE_FAMILY;
    document.title = BRAND.docTitle;
  }, []);
  // เติมบุญ checkout: 'imported' = the selection came in the link (3 steps), 'direct' = full 5 steps
  const [flow, setFlowState] = useState<CheckoutFlow>(() => (draft.current ? loadFlow() : 'direct'));
  const setFlow = (v: CheckoutFlow) => {
    setFlowState(v);
    try {
      sessionStorage.setItem(FLOW_KEY, v);
    } catch {
      /* storage blocked — only a reload forgets the flow */
    }
  };
  const [gaps, setGaps] = useState<PresetGap[]>([]);
  const [saved, setSaved] = useState<SavedBooking | null>(null);
  const [wizardStep, setWizardStep] = useState(() => (draft.current && restored.current?.step) || 0);
  const savedRef = useRef<SavedBooking | null>(null);
  savedRef.current = saved;

  /** forward navigation: show the screen and push a history entry for it */
  const navigate = (next: Screen, step = 0, pkg = pkgId) => {
    setScreen(next);
    setWizardStep(step);
    const depth = (navState()?.depth ?? 0) + 1;
    window.history.pushState({ screen: next, step, pkgId: pkg, depth } satisfies NavState, '');
    window.scrollTo(0, 0);
  };
  /** in-app back: pop our own entry when there is one, else run the fallback in place */
  const goBack = (fallback: () => void) => {
    if ((navState()?.depth ?? 0) > 0) window.history.back();
    else fallback();
  };
  useEffect(() => {
    if (!navState()) window.history.replaceState({ screen, step: wizardStep, pkgId, depth: 0 } satisfies NavState, '');
    const onPop = (e: PopStateEvent) => {
      const st = (e.state as NavState | null) ?? { screen: 'home' as Screen, step: 0, depth: 0 };
      // never walk back into the wizard of a request that was already sent
      if (savedRef.current && (st.screen === 'book' || st.screen === 'quick')) {
        setScreen('home');
      } else {
        setScreen(st.screen === 'done' && !savedRef.current ? 'home' : st.screen);
        setWizardStep(st.step || 0);
        if (st.pkgId) setPkgId(st.pkgId);
      }
      window.scrollTo(0, 0);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // keep the unsent form for a reload; cleared once the request is sent
  useEffect(() => {
    if (screen === 'book' || screen === 'quick') saveDraft(form);
  }, [form, screen]);
  // Live prices come from the CRM (edited in the dashboard); bump state to re-render once applied
  const [, setPricingVersion] = useState(0);
  useEffect(() => {
    loadPricing().then(() => setPricingVersion((v) => v + 1));
  }, []);

  // /booking/?ref=<token>: a link sales created for one chat customer. Prefill what we know and
  // send the token back on submit so the booking is attributed to that customer/channel/sales.
  const [linkRef] = useState(() => new URLSearchParams(window.location.search).get('ref'));
  // /buffet/?pkg=buffet-premium: the link in a "ส่งเมนู" chat message — open the package detail page
  // straight away (findPkg: an id this bundle doesn't know just lands on home)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('pkg');
    const p = id ? findPkg(id) : undefined;
    if (!p) return;
    // …&guests=30&monks=9 (a sister site's estimator): the customer already chose — fill the form and
    // open the wizard instead of the detail page. A ?ref= link wins (sales fixed the preset), and a
    // reload keeps what the customer has typed since (draft restored above).
    const q = new URLSearchParams(window.location.search);
    if (hasLinkPreset(q) && !linkRef) {
      if (draft.current) return;
      setPkgId(p.id);
      if (isSiteLine(p.line)) setHomeLine(p.line);
      setForm((f) => formForPackage({ ...f, ...linkPreset(q, p) }, p.id));
      setFlow('imported');
      setGaps(linkPresetGaps(q, p));
      setScreen('book');
      setWizardStep(0);
      window.history.replaceState({ screen: 'book', step: 0, pkgId: p.id, depth: 0 } satisfies NavState, '');
      return;
    }
    setPkgId(p.id);
    if (isSiteLine(p.line)) setHomeLine(p.line);
    setScreen('detail');
    window.history.replaceState({ screen: 'detail', step: 0, pkgId: p.id, depth: 0 } satisfies NavState, '');
  }, []);
  const [linkInfo, setLinkInfo] = useState<BookingLinkInfo | null>(null);
  useEffect(() => {
    if (!linkRef) return;
    getBookingLink(linkRef).then((info) => {
      if (!info) return;
      setLinkInfo(info);
      const p = info.preset;
      // findPkg (not pkgById): an id this bundle doesn't know must not silently become PRIME
      const linkPkg = findPkg(info.packageId);
      setForm((f) => {
        const base: BookingForm = {
          ...f,
          name: f.name || info.customerName || '',
          phone: f.phone || info.phone || '',
          ...(p
            ? {
                foodMode: p.foodMode,
                guests: p.guests,
                tables: p.tables,
                monks: p.monks,
                dishCount: p.dishCount ?? f.dishCount,
                selfInvite: p.selfInvite ?? p.selfTransport,
                selfTransport: p.selfTransport,
                addons: p.addons || [],
                occasion: p.occasion || f.occasion,
                date: p.eventDate || f.date,
                time: p.timeSlot || f.time,
                wantVat: p.wantVat ?? f.wantVat,
              }
            : {}),
        };
        // formForPackage keeps the preset consistent with the package (drops the included drape,
        // other lines' add-ons, forces no monks for catering …)
        return linkPkg ? formForPackage(base, linkPkg.id) : base;
      });
      if (linkPkg) {
        setPkgId(linkPkg.id);
        // a link for a line this storefront doesn't sell (e.g. a โต๊ะจีน preset opened on /booking)
        // still works — the wizard/quick form follow the package — only the home tab stays put
        if (isSiteLine(linkPkg.line)) setHomeLine(linkPkg.line);
      }
      // sales fixed the package: skip straight to the short confirmation form
      if (p) {
        setScreen('quick');
        window.history.replaceState({ screen: 'quick', step: 0, depth: 0 } satisfies NavState, '');
      }
    });
  }, [linkRef]);

  const goHome = () => {
    if (screen === 'done') {
      // after sending: start over on a clean entry (back must not reopen the sent request)
      setScreen('home');
      window.history.replaceState({ screen: 'home', step: 0, depth: 0 } satisfies NavState, '');
      window.scrollTo(0, 0);
      return;
    }
    goBack(() => {
      setScreen('home');
      window.history.replaceState({ screen: 'home', step: 0, depth: 0 } satisfies NavState, '');
      window.scrollTo(0, 0);
    });
  };
  const finish = (s: SavedBooking) => {
    setSaved(s);
    saveDraft(null);
    navigate('done');
  };

  const showBar = screen === 'home' || screen === 'detail';
  const isTb = SITE_FAMILY === 'merit';
  // the redesigned checkout serves เติมบุญ packages on /booking; anything else keeps the classic wizard
  const tbCheckout = isTb && pkgById(form.pkg).line === 'merit';

  return (
    <div
      className={isTb ? `shell--tb${screen === 'book' && tbCheckout ? ' shell--wide' : ''}` : undefined}
      style={{
        maxWidth: 480,
        margin: '0 auto',
        minHeight: '100vh',
        background: 'var(--color-bg)',
        position: 'relative',
        boxShadow: '0 0 40px rgba(46,43,37,.18)',
        overflow: 'hidden',
      }}
    >
      {/* sticky header */}
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '12px 18px',
          background: 'var(--color-header-bg)',
          backdropFilter: 'blur(10px)',
          borderBottom: '1px solid var(--color-divider)',
        }}
      >
        {isTb ? (
          <>
            <button type="button" className="tb-brand" onClick={goHome} aria-label="เติมบุญ by Iris Termboon — กลับหน้าแรกของหน้าจอง">
              <img src={`${import.meta.env.BASE_URL}img/temboon-emblem.png`} alt="" />
              <span style={{ minWidth: 0 }}>
                <b>เติมบุญ</b>
                <span>by Iris Termboon</span>
              </span>
            </button>
            <a className="tb-help" href={BRAND.lineUrl} target="_blank" rel="noreferrer" aria-label="สอบถามทีมงานทาง LINE">
              <Icon name="chat" size={18} />
              สอบถาม
            </a>
          </>
        ) : (
          <div
            onClick={goHome}
            style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', flex: 1, minWidth: 0 }}
          >
            <div
              style={{
                ...charm,
                width: 38,
                height: 38,
                borderRadius: 999,
                background: 'var(--color-accent-700)',
                color: 'var(--color-logo-text)',
                display: 'grid',
                placeItems: 'center',
                fontSize: 20,
                flex: 'none',
              }}
            >
              {BRAND.mark}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ ...charm, fontSize: 19, lineHeight: 1.4, color: 'var(--color-accent-800)' }}>{BRAND.name}</div>
              <div style={{ fontSize: 11, color: 'var(--color-neutral-600)', letterSpacing: '.02em' }}>{BRAND.tagline}</div>
            </div>
          </div>
        )}
      </div>

      {linkInfo && screen !== 'done' && (
        <div
          style={{
            margin: '10px 18px 0',
            padding: '8px 12px',
            borderRadius: 10,
            background: 'rgba(131,87,204,.10)',
            border: '1px solid rgba(131,87,204,.25)',
            fontSize: 12.5,
            color: 'var(--color-accent-800)',
            lineHeight: 1.5,
          }}
        >
          ลิงก์จองสำหรับ คุณ{linkInfo.customerName} · {linkInfo.channel}
          <span style={{ color: 'var(--color-neutral-600)' }}> — ทีมงานจะติดตามผ่านแชตนี้</span>
        </div>
      )}

      {screen === 'home' && (
        <Home
          line={homeLine}
          monks={form.monks || undefined}
          onLineChange={setHomeLine}
          onStartBooking={() => {
            // start the wizard on the line the customer was browsing
            if (pkgById(form.pkg).line !== homeLine) setForm(formForPackage(form, PKGS_FIRST[homeLine]));
            setFlow('direct');
            navigate('book');
          }}
          onOpenPkg={(p: Pkg) => {
            setPkgId(p.id);
            navigate('detail', 0, p.id);
          }}
          onBookPkg={(p: Pkg) => {
            setPkgId(p.id);
            setForm(formForPackage(form, p.id));
            setFlow('direct');
            navigate('book', 0, p.id);
          }}
        />
      )}

      {screen === 'detail' && (
        <Detail
          pkg={pkgById(pkgId)}
          monks={form.monks || undefined}
          onBack={goHome}
          onBook={() => {
            setForm(formForPackage(form, pkgId));
            setFlow('direct');
            navigate('book');
          }}
        />
      )}

      {screen === 'quick' && linkInfo && (
        <QuickBooking
          form={form}
          setForm={setForm}
          linkInfo={linkInfo}
          linkRef={linkRef}
          onEditPackage={() => navigate('book', 1)}
          onDone={finish}
        />
      )}

      {screen === 'book' && tbCheckout && (
        <Checkout
          form={form}
          setForm={setForm}
          flow={flow}
          gaps={gaps}
          onGapsCleared={() => setGaps([])}
          linkRef={linkRef}
          step={wizardStep}
          onStep={(n) => navigate('book', n)}
          onBack={() =>
            goBack(() => {
              setWizardStep(Math.max(0, wizardStep - 1));
              window.scrollTo(0, 0);
            })
          }
          onExit={() =>
            goBack(() => {
              const to: Screen = linkInfo?.preset ? 'quick' : 'home';
              setScreen(to);
              window.history.replaceState({ screen: to, step: 0, depth: 0 } satisfies NavState, '');
              window.scrollTo(0, 0);
            })
          }
          onDone={finish}
        />
      )}

      {screen === 'book' && !tbCheckout && (
        <Wizard
          form={form}
          setForm={setForm}
          linkRef={linkRef}
          step={wizardStep}
          onStep={(n) => navigate('book', n)}
          onBack={() =>
            goBack(() => {
              setWizardStep(Math.max(0, wizardStep - 1));
              window.scrollTo(0, 0);
            })
          }
          onExit={() =>
            goBack(() => {
              const to: Screen = linkInfo?.preset ? 'quick' : 'home';
              setScreen(to);
              window.history.replaceState({ screen: to, step: 0, depth: 0 } satisfies NavState, '');
              window.scrollTo(0, 0);
            })
          }
          onDone={finish}
        />
      )}

      {screen === 'done' && saved && <Done saved={saved} onHome={goHome} chatChannel={linkInfo?.channel ?? null} />}

      {/* sticky bottom bar */}
      {showBar && (
        <div
          style={{
            position: 'sticky',
            bottom: 0,
            zIndex: 30,
            display: 'flex',
            gap: 10,
            padding: '12px 18px calc(12px + env(safe-area-inset-bottom))',
            background: 'var(--color-header-bg)',
            backdropFilter: 'blur(10px)',
            borderTop: '1px solid var(--color-divider)',
          }}
        >
          <a
            href={`tel:${BRAND.phone}`}
            style={{
              flex: 1,
              padding: 13,
              borderRadius: 999,
              border: '1.5px solid var(--color-accent-400)',
              color: 'var(--color-accent-700)',
              textAlign: 'center',
              fontSize: 15,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
            }}
          >
            <PhoneIcon />
            โทรสอบถาม
          </a>
          <a
            href={BRAND.lineUrl}
            target="_blank"
            rel="noreferrer"
            style={{
              flex: 1,
              padding: 13,
              borderRadius: 999,
              background: '#06c755',
              color: 'var(--color-on-accent)',
              textAlign: 'center',
              fontSize: 15,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
            }}
          >
            {BRAND.lineLabel}
          </a>
        </div>
      )}
    </div>
  );
}
