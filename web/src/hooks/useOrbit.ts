// What only the Orbit map needs (docs/orbit-layout.md): its three places that the other layouts keep on Home, in the
// address; and the watched busking slots, read while it's open.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NacWatch } from '../../../shared/types';
import { api, cachedNac, cacheNac } from '../api';
import { hashForPlace, spotFromHash, type HomeSpot } from '../orbit';
import { viewFromHash } from '../util';

/**
 * Which of Home's places you're at: #calendar, #notepad or #photos, so a reload stays there and Back works. It only
 * counts while the view is Home (useHashView). Call it before useHashView, so on Back and Forward both change together.
 */
export function useHomeSpot() {
  const [spot, setSpot] = useState<HomeSpot | null>(() => spotFromHash(location.hash));
  useEffect(() => {
    const onNav = () => {
      const next = spotFromHash(location.hash);
      // On the way to a view, the spot stays until the view's there: it's ignored from then on.
      if (next || viewFromHash(location.hash) === 'home') setSpot(next);
    };
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    return () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('hashchange', onNav);
    };
  }, []);
  const openSpot = useCallback((p: HomeSpot) => {
    if (spotFromHash(location.hash) !== p) history.pushState(null, '', hashForPlace(p));
    setSpot(p);
  }, []);
  /** `home`: the view is Home already, so nothing else will change the address. */
  const leaveSpot = useCallback((home: boolean) => {
    if (home && spotFromHash(location.hash)) history.pushState(null, '', location.pathname + location.search);
    setSpot(null);
  }, []);
  return { spot, openSpot, leaveSpot };
}

const WATCH_MS = 5 * 60_000;
const NONE: NacWatch[] = [];

/** The busking slots being watched for a cancellation (Music), from the server's last check, every five minutes while `on`. */
export function useWatches(on: boolean): NacWatch[] {
  const [watches, setWatches] = useState<NacWatch[]>(() => cachedNac()?.watches ?? NONE);
  const last = useRef(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const read = () => {
      if (document.hidden || Date.now() - last.current < WATCH_MS - 1000) return;
      last.current = Date.now();
      api.nacSlots().then(
        (s) => {
          cacheNac(s);
          if (live) setWatches(s.watches ?? NONE);
        },
        // Not known isn't nothing: the last reading stays.
        () => {},
      );
    };
    read();
    const t = window.setInterval(read, WATCH_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      live = false;
      last.current = 0;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', read);
    };
  }, [on]);
  return on ? watches : NONE;
}
