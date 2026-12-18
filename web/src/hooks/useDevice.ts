import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ViewKey } from '../../../shared/types';
import type { Layout } from '../layout';
import { nextSunChange, sunDown } from '../theme';
import { hashFor, namesArchived, viewFromHash } from '../util';

/** The time, ticking on the minute. */
export function useMinuteNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let iv = 0;
    // Tick on the minute boundary so "in 28 min" labels change with the clock.
    const t = window.setTimeout(() => {
      setNow(new Date());
      iv = window.setInterval(() => setNow(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, []);
  return now;
}

export function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const h = () => setDark(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  return dark;
}

/** The longest Follow the sun waits before looking again, in case a sleeping device let its timer run late. */
const SUN_RECHECK_MS = 5 * 60_000;

/**
 * Whether the sun is down, for Follow the sun (theme.ts): it changes at sunrise and sunset themselves, without a reload,
 * and looks again whenever the page comes back into view. `on` is false when the theme doesn't follow the sun, and then
 * nothing runs.
 */
export function useSunDown(on: boolean): boolean {
  const [down, setDown] = useState(() => sunDown(new Date()));
  useEffect(() => {
    if (!on) return;
    let t = 0;
    const check = () => {
      const now = new Date();
      setDown(sunDown(now));
      window.clearTimeout(t);
      t = window.setTimeout(check, Math.min(SUN_RECHECK_MS, nextSunChange(now).getTime() - now.getTime() + 50));
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, [on]);
  return down;
}

/** Narrow, desktop or wide, from the width of `ref`'s element. */
export function useLayout(ref: RefObject<HTMLElement | null>): Layout {
  const [layout, setLayout] = useState<Layout>('desktop');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A short screen (a phone on its side) gets the stacked, page-scrolling layout too:
    // the other layouts pin the panels to the window height, which squeezes them to nothing.
    const short = window.matchMedia('(max-height: 599px)');
    let w = el.clientWidth;
    const pick = () => setLayout(w < 760 || short.matches ? 'narrow' : w >= 2000 ? 'wide' : 'desktop');
    const ro = new ResizeObserver(([e]) => {
      w = e.contentRect.width;
      pick();
    });
    ro.observe(el);
    short.addEventListener('change', pick);
    return () => {
      ro.disconnect();
      short.removeEventListener('change', pick);
    };
  }, [ref]);
  return layout;
}

/**
 * The view lives in the URL's hash (#money), so a reload stays put and Back and Forward
 * move between views. Home has no hash, so a new tab is still the plain "/".
 * `move(from, to, apply)` changes the view (App animates it); Back and Forward go through it
 * too, unless the browser has already animated the change itself (a phone's back swipe).
 */
export function useHashView(move: (from: ViewKey, to: ViewKey, apply: () => void) => void) {
  const [view, setView] = useState<ViewKey>(() => viewFromHash(location.hash));
  const current = useRef(view);
  current.current = view;
  const moveRef = useRef(move);
  moveRef.current = move;
  // The view a change is on its way to (its motion runs before the view is set), so the same move isn't started
  // twice: Back fires both popstate and hashchange.
  const heading = useRef<ViewKey | null>(null);
  useEffect(() => {
    if (namesArchived(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    else if (viewFromHash(location.hash) !== view) history.pushState(null, '', hashFor(view) || location.pathname + location.search);
  }, [view]);
  const moveTo = useCallback((to: ViewKey, animate = true) => {
    if (to === heading.current || (heading.current === null && to === current.current)) return;
    heading.current = to;
    const apply = () => {
      if (heading.current === to) heading.current = null;
      setView(to);
    };
    if (animate) moveRef.current(current.current, to, apply);
    else apply();
  }, []);
  useEffect(() => {
    const onNav = (e: Event) => {
      if (namesArchived(location.hash)) history.replaceState(null, '', location.pathname + location.search);
      moveTo(viewFromHash(location.hash), !(e as Event & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
    };
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    return () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('hashchange', onNav);
    };
  }, [moveTo]);
  const go = useCallback((to: ViewKey) => moveTo(to), [moveTo]);
  return [view, go] as const;
}
