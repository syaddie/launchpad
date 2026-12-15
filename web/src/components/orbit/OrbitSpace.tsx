// The Orbit map (docs/orbit-layout.md): everything Launchpad has, in one space. The star in the middle is the clock and
// the day; each area is a body round it, nearer, bigger and brighter the more it needs you (orbitPull.ts). Flying into
// one lands on it, and its view is there on the ground: the same view the other layouts show, growing with the body as
// the camera comes down.
//
// One loop moves it all (`frame`): the camera, then the bodies, then the labels and the view, then the picture
// (planets.ts). It runs while the map's in sight, at half speed when nothing is happening, and stops once you've landed.

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Photo } from '../../../../shared/types';
import { localGet, localSet, photoUrl } from '../../api';
import {
  acrossTheSky, arrange, dialArc, fieldOf, flight, flightMs, flyEase, groundTokens, hashForPlace, hourAngle, landedRadius, landing, neighbour, OVERVIEW, smooth, starRadius, tierOf, toScreen, towards, toWorld, WORLDS,
  worldOf, type Cam, type Dir, type Place, type Pt, type Spot,
} from '../../orbit';
import type { Moon } from '../../orbitMoons';
import type { Pull } from '../../orbitPull';
import { hm } from '../../util';
import { copyText, menuProps } from '../ContextMenu';
import { Planets, type Sphere } from './planets';

export interface Body {
  key: Place;
  pull: Pull;
  /** Taken off the map (Settings › Panels). Flown to from elsewhere, it's there for as long as you are. */
  hidden: boolean;
  moons: Moon[];
}
export interface DialEvent {
  id: string;
  name: string;
  start: Date;
  end: Date;
  color: string;
}

interface Props {
  bodies: Body[];
  /** Where you are; null with the whole map in view. */
  place: Place | null;
  onGo: (p: Place | null) => void;
  onHide: (p: Place) => void;
  now: Date;
  dark: boolean;
  /** A phone: the landed view scrolls the page itself, as in the other layouts. */
  narrow: boolean;
  /** The clock, what's next, the weather and the tools: on the star, and in the sky once landed. */
  bar: ReactNode;
  /** The server can't be reached: over the view, or over the map. */
  banner: ReactNode;
  events: DialEvent[];
  photo?: Photo;
  onPalette: () => void;
  onSettings: (tab?: 'panels') => void;
  /** Something is open over the map (a drawer, the palette…), so keys aren't the map's. */
  covered: boolean;
  children: ReactNode;
}

const SKY_COLOUR = { dark: '#0a1016', light: '#e7ebea' };
/** Further than this, a press is a drag and not a click. */
const SLOP = 6;
/** How near a body has to come, as a share of the window's smaller side, before the map lands you on it. */
const CAPTURE = 0.4;
/** How much scrolling up, already at the top of a view, pulls you off the ground. */
const TUG = 420;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable || !!t.closest('.xterm'));

/** Where a body is now, its pull as it eases, and how far it has risen to being pointed at (0 to 1). */
type At = Pt & { r: number; u: number; on: number };
interface Engine {
  w: number;
  h: number;
  cam: Cam;
  /** Where a camera moved by hand is heading; it eases there. */
  goal: Cam;
  /** `ease` is 0 from rest; from a moving camera, how hard it's already going, so it doesn't stop to turn round. */
  fly: { at: (t: number) => Cam; ms: number; t: number; to: Place | null; ease: number } | null;
  pos: Map<Place, At>;
  time: number;
  last: number;
  raf: number;
  /** When something last happened, for dropping to half speed. */
  busy: number;
  hover: Place | null;
  look: Pt;
  lookTo: Pt;
  drag: { id: number; from: Pt; cam: Cam; moved: boolean; v: Pt; last: Pt; at: number } | null;
  touches: Map<number, Pt>;
  pinch: number;
  swallow: boolean;
  tug: number;
  tugAt: number;
  /** A finger is doing the pulling. */
  held: boolean;
  /** The zoom the words were last drawn at. */
  drawnAt: number;
  tugOk: boolean;
  /** A trackpad goes on scrolling after the fingers lift: what's left over when a flight ends is let run out. */
  wheelAt: number;
  coast: boolean;
  /** On a phone, how far the page has scrolled, up to where the horizon's gone: the ground comes up with it. */
  sink: number;
  gl: Planets | null;
}

/** What's next and the nearest countdown, a line each, on the star. */
export const OrbitLead = ({ lines, onGo }: { lines: [text: string, to: Place][]; onGo: (p: Place) => void }) => (
  <div className="subline">
    {lines.filter(([l]) => l).map(([l, to]) => (
      <button key={to} title={l} onClick={() => onGo(to)} {...menuProps(() => [{ label: `Fly to ${worldOf(to).name}`, icon: worldOf(to).icon, onSelect: () => onGo(to) }, { label: 'Copy', icon: 'ph-copy', onSelect: () => copyText(l) }], l)}>
        {l}
      </button>
    ))}
  </div>
);

export function OrbitSpace({ bodies: all, place, onGo, onHide, now, dark, narrow, bar, banner, events, photo, onPalette, onSettings, covered, children }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const keep = (id: string) => (el: HTMLElement | null) => void (el ? els.current.set(id, el) : els.current.delete(id));

  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [flat, setFlat] = useState(false);
  // Whose view is on the page: the place you're at, or, as you leave, the one you left until it's out of sight.
  const [shown, setShown] = useState<Place | null>(place);
  if (place && !shown) setShown(place);
  // Where you've been since the map last came to rest: a hidden body is there until the flight away from it is over.
  const [visited, setVisited] = useState<Place[]>([]);
  if (place && !visited.includes(place)) setVisited([...visited, place]);
  const bodies = all.filter((b) => !b.hidden || visited.includes(b.key));
  const node = useRef<{ of: Place | null; view: ReactNode }>({ of: null, view: null });
  if (place && place === shown) node.current = { of: place, view: children };
  const [hud, setHud] = useState<'star' | 'sky'>(place ? 'sky' : 'star');
  const [landed, setLanded] = useState(!!place);
  // A view is built while the camera is still on its way, in slices between frames, so a big one doesn't hold up the
  // flight. On the ground it's the view itself, as it is.
  const built = useDeferredValue(node.current);
  const ground = landed && place === shown ? node.current : built;
  const [landings, setLandings] = useState(() => Number(localGet('orbitLandings')) || 0);

  // ---------- where everything goes ----------

  const unit = Math.min(1.35, Math.max(narrow ? 0.84 : 0.88, Math.min(size.w / 1440, size.h / 860)));
  const spots = useMemo(() => {
    const items = bodies.map((b) => {
      const tier = tierOf(b.pull.u);
      const name = worldOf(b.key).name.length;
      const wide = (tier === 'near' ? (narrow ? 124 : 190) : narrow ? 104 : 156) * unit;
      const line = tier === 'quiet' ? 0 : b.pull.line.length * (tier === 'near' ? 6.7 : 6.1) * unit;
      const rows = line ? Math.min(2, Math.ceil(line / wide)) : 0;
      return { key: b.key, u: b.pull.u, label: { w: Math.max(name * (tier === 'near' ? 10 : 7.6) * unit, Math.min(wide, line)) + 8, h: ((tier === 'near' ? 22 : 17) + rows * 17) * unit } };
    });
    return arrange(items, size.w, size.h);
    // Placed again only when what it's made from changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodies.map((b) => `${b.key}:${b.pull.u.toFixed(3)}:${b.pull.line.length}`).join(), size.w, size.h, narrow, unit]);

  const star = starRadius(size.w, size.h);

  // What the loop reads, as of the last render.
  const live = useRef({ bodies, spots, place, shown, dark, narrow, star, hud, landed, covered, onGo });
  live.current = { bodies, spots, place, shown, dark, narrow, star, hud, landed, covered, onGo };

  const engine = useRef<Engine>(null as unknown as Engine);
  if (!engine.current) {
    engine.current = {
      w: size.w, h: size.h, cam: { ...OVERVIEW }, goal: { ...OVERVIEW }, fly: null, pos: new Map(), time: 0, last: 0, raf: 0, busy: 0, hover: null, look: { x: 0, y: 0 }, lookTo: { x: 0, y: 0 }, drag: null, touches: new Map(), pinch: 0,
      swallow: false, tug: 0, tugAt: 0, held: false, tugOk: false, wheelAt: 0, coast: false, drawnAt: 1, sink: 0, gl: null,
    };
  }
  const E = engine.current;

  // ---------- the loop ----------

  const at = (p: Place): Spot | null => {
    const a = E.pos.get(p);
    return a ? { key: p, x: a.x, y: a.y, r: a.r } : null;
  };

  const frame = (ts: number) => {
    E.raf = 0;
    const L = live.current;
    const calm = !E.fly && !E.drag && ts - E.busy > 1400;
    // Nothing going on: every other frame is plenty for a slow turn, and fewer still once the page has been left open.
    if (calm && E.last && ts - E.last < (ts - E.busy > 45_000 ? 78 : 30)) return schedule();
    const dt = E.last ? Math.min(calm ? 0.1 : 0.034, (ts - E.last) / 1000) : 0.016;
    E.last = ts;
    const frozen = still();
    if (!frozen) E.time += dt;

    // Bodies ease to their places. Not in flight: what you're flying to stays put.
    const want = new Set(L.spots.map((s) => s.key));
    for (const k of [...E.pos.keys()]) if (!want.has(k)) E.pos.delete(k);
    const k = frozen ? 1 : 1 - Math.exp(-dt * 2.6);
    for (const s of L.spots) {
      const u = L.bodies.find((b) => b.key === s.key)?.pull.u ?? 0;
      const p = E.pos.get(s.key);
      // A body seen for the first time comes in from further out.
      if (!p) E.pos.set(s.key, frozen || L.place ? { ...s, u, on: 0 } : { x: s.x * 1.9, y: s.y * 1.9, r: s.r * 0.4, u, on: 0 });
      else if (!E.fly) {
        p.x += (s.x - p.x) * k;
        p.y += (s.y - p.y) * k;
        p.r += (s.r - p.r) * k;
        p.u += (u - p.u) * k;
        if (Math.abs(s.x - p.x) + Math.abs(s.y - p.y) > 2) E.busy = Math.max(E.busy, ts - 900);
      }
    }

    for (const [key, p] of E.pos) p.on += ((E.hover === key ? 1 : 0) - p.on) * (frozen ? 1 : 1 - Math.exp(-dt * 13));

    // The camera: on a flight, held on the ground, or where a hand put it.
    if (E.fly) {
      E.fly.t = Math.min(1, E.fly.t + (dt * 1000) / E.fly.ms);
      E.cam = E.fly.at(E.fly.ease ? 1 - Math.pow(1 - E.fly.t, E.fly.ease) : flyEase(E.fly.t));
      if (E.fly.t >= 1) {
        const to = E.fly.to;
        E.fly = null;
        E.goal = { ...E.cam };
        E.busy = ts;
        setVisited(to ? [to] : []);
        if (to) {
          setLanded(true);
          setLandings((n) => (localSet('orbitLandings', String(n + 1)), n + 1));
        }
      }
    } else if (L.place) {
      const s = at(L.place);
      if (s) {
        const rest = landing(s, E.w, E.h);
        rest.y += E.sink / rest.z;
        if (ts - E.tugAt > 260 && !E.held) E.tug *= Math.exp(-dt * 9);
        if (E.tug < 1) E.tug = 0;
        E.cam = { ...rest, z: rest.z * (1 - 0.1 * Math.min(1, E.tug / TUG)) };
      }
    } else {
      if (E.drag === null && E.goal.z < 1 && ts - E.busy > 350) E.goal = { ...OVERVIEW };
      // Eased as 1/z, so the point under the pointer stays under it all the way in.
      const g = frozen ? 1 : 1 - Math.exp(-dt * (E.drag ? 30 : 11));
      const iz = 1 / E.cam.z + (1 / E.goal.z - 1 / E.cam.z) * g;
      E.cam = { x: E.cam.x + (E.goal.x - E.cam.x) * g, y: E.cam.y + (E.goal.y - E.cam.y) * g, z: 1 / iz };
    }
    E.look.x += (E.lookTo.x - E.look.x) * (1 - Math.exp(-dt * 4));
    E.look.y += (E.lookTo.y - E.look.y) * (1 - Math.exp(-dt * 4));

    paint();
    const resting = L.place && !E.fly && !E.tug;
    if (!resting && !frozen) schedule();
    else if (E.fly) schedule();
  };

  /** Puts everything on the page where the engine has it. */
  const paint = () => {
    const L = live.current;
    const { cam, w, h } = E;
    const small = Math.min(w, h);
    const spheres: Sphere[] = [];
    const landR = landedRadius(w, h);
    /** How close a body is to being the ground: 1 is landed. */
    const nearness = (p: Place | null) => {
      const s = p && E.pos.get(p);
      return s ? (s.r * cam.z) / landR : 0;
    };
    const order = [...L.bodies].sort((a, b) => (E.pos.get(a.key)?.r ?? 0) - (E.pos.get(b.key)?.r ?? 0));
    for (const b of order) {
      const p = E.pos.get(b.key);
      if (!p) continue;
      const i = WORLDS.findIndex((x) => x.key === b.key);
      const W = WORLDS[i];
      // Each one drifts a little on its own orbit; held still close up, where a drift would be a lurch.
      const sway = 3.2 / Math.max(1, cam.z * 1.4);
      const s = toScreen({ x: p.x + Math.sin(E.time * 0.31 + i * 2.1) * sway, y: p.y + Math.cos(E.time * 0.27 + i * 1.3) * sway }, cam, w, h);
      // Pointed at, it lifts toward you a little.
      const R = p.r * cam.z * (1 + 0.08 * p.on * (1 - smooth(small * 0.08, small * 0.2, p.r * cam.z)));
      const lit = Math.min(1.15, 0.36 + p.u * 0.78 + 0.3 * p.on);
      const settle = smooth(0.2, 0.86, R / landR);
      // Lit from the star; as you come down, its day comes round to meet you, so you never land on the night side.
      const sun = Math.atan2(-p.y, -p.x);
      const round = Math.atan2(Math.sin(-Math.PI / 2 - sun), Math.cos(-Math.PI / 2 - sun)) * smooth(0.016, 0.1, R / landR);
      const lx = Math.cos(sun + round);
      const ly = Math.sin(sun + round);
      const ground = L.dark ? W.ground[0] : W.ground[1];
      const close = smooth(small * 0.09, small * 0.19, R);
      // One that's off the map fades in on the way down to it, and out on the way up.
      const there = b.hidden ? smooth(0.04, 0.16, R / landR) : 1;
      // Moons: round it edge-on from afar; near to, they open out over the top with their names.
      const back: Sphere[] = [];
      const front: Sphere[] = [];
      const gone = smooth(small * 0.5, small * 0.85, R);
      b.moons.forEach((m, j) => {
        const n = b.moons.length;
        const a = E.time * 0.16 + i + (j * Math.PI * 2) / n;
        const slot = -Math.PI / 2 + (j - (n - 1) / 2) * Math.min(0.62, Math.PI / n);
        const far = W.ring ? 2.4 : 1.7;
        const ox = Math.cos(a) * far * R;
        const oy = Math.sin(a) * 0.5 * R;
        const reach = 1.36 * R + 26;
        const x = s.x + ox + (Math.cos(slot) * reach - ox) * close;
        const y = s.y + oy + (Math.sin(slot) * reach - oy) * close;
        const r = (Math.max(1.4, R * 0.075) * (1 - close) + 9 * close) * (1 - gone);
        (Math.sin(a) > 0 || close > 0.5 ? front : back).push({ x, y, r, lx: -p.x, ly: -p.y, surface: 'moon', colours: [W.colours[2], W.colours[0], W.colours[2]], spin: 0, lit, settle: 0, ground, seed: j, alpha: (0.35 + 0.65 * Math.min(1, lit)) * there });
        const el = els.current.get(`moon:${b.key}:${m.id}`);
        if (el) {
          const o = smooth(0.55, 1, close) * (1 - gone);
          el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
          el.style.opacity = o.toFixed(2);
          el.style.visibility = o > 0.3 ? 'visible' : 'hidden';
        }
      });
      spheres.push(...back, { x: s.x, y: s.y, r: R, lx, ly, surface: W.surface, colours: W.colours, spin: E.time * (0.05 + 0.012 * (i % 4)) + i * 1.7, lit, settle, ground, ring: W.ring, seed: i, alpha: there }, ...front);

      const hit = els.current.get(`hit:${b.key}`);
      if (hit) {
        const r = Math.min(Math.max(R, 15), small);
        hit.style.width = hit.style.height = `${(r * 2).toFixed(1)}px`;
        hit.style.transform = `translate(${(s.x - r).toFixed(1)}px, ${(s.y - r).toFixed(1)}px)`;
      }
      const label = els.current.get(`label:${b.key}`);
      if (label) {
        label.style.transform = `translate(${s.x.toFixed(1)}px, ${(s.y + R + 7).toFixed(1)}px) scale(${Math.min(1.5, Math.pow(Math.max(cam.z, 0.6), 0.3)).toFixed(3)})`;
        label.style.opacity = (1 - smooth(small * 0.34, small * 0.6, R)).toFixed(2);
      }
    }
    E.gl?.draw({
      w, h, cam, t: E.time, dark: L.dark, sky: L.dark ? SKY_COLOUR.dark : SKY_COLOUR.light, field: fieldOf(w, h), star: L.star, look: E.look, spheres,
    });

    // The star's clock moves with the star; once landing, the same bar is up in the sky.
    const down = nearness(L.place);
    const hudNow = L.place && down > 0.34 ? 'sky' : 'star';
    if (hudNow !== L.hud) setHud(hudNow);
    const bar = barRef.current;
    if (bar) {
      if (hudNow === 'sky') {
        bar.style.transform = '';
        bar.style.opacity = smooth(0.5, 0.96, down).toFixed(3);
        bar.style.visibility = 'visible';
      } else {
        const o = 1 - smooth(1.7, 4.2, cam.z);
        const s = toScreen({ x: 0, y: 0 }, cam, w, h);
        bar.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) scale(${cam.z.toFixed(4)})`;
        bar.style.opacity = o.toFixed(3);
        bar.style.visibility = o > 0.02 ? 'visible' : 'hidden';
      }
    }
    // The words keep the picture the browser first made of them, and stretch it. Once the zoom comes to rest it makes a
    // new one, by going a frame without a layer of their own.
    const root = map.current?.parentElement;
    if (root) {
      const still = !L.place && !E.fly && Math.abs(E.goal.z / cam.z - 1) < 0.004;
      const redraw = still && Math.abs(E.drawnAt / cam.z - 1) > 0.02;
      root.toggleAttribute('data-redraw', redraw);
      root.toggleAttribute('data-near', cam.z > 1.3);
      if (redraw) E.drawnAt = cam.z;
    }
    if (strip.current) strip.current.style.opacity = smooth(0.5, 0.96, down).toFixed(3);
    if (map.current) {
      const o = 1 - smooth(0.2, 0.5, down);
      map.current.style.opacity = o.toFixed(3);
      map.current.style.visibility = o > 0.01 ? 'visible' : 'hidden';
    }

    // The view itself, standing on its body: it's as big as the body is, and only there close to.
    const el = surface.current;
    if (el && L.shown) {
      const s = at(L.shown);
      const rest = s && landing(s, w, h);
      if (rest) {
        rest.y += E.sink / rest.z;
        const k = cam.z / rest.z;
        const o = smooth(0.4, 0.92, k);
        if (L.place === L.shown && !E.fly && !E.tug) {
          el.style.transform = el.style.transformOrigin = el.style.willChange = '';
          el.style.opacity = '';
        } else {
          const c = toScreen(rest, cam, w, h);
          el.style.willChange = 'transform, opacity';
          el.style.transformOrigin = `50% ${(L.narrow ? window.scrollY : 0) + h / 2}px`;
          el.style.transform = `translate(${(c.x - w / 2).toFixed(2)}px, ${(c.y - h / 2).toFixed(2)}px) scale(${k.toFixed(5)})`;
          el.style.opacity = o.toFixed(3);
        }
        // The one you left is out of sight: on with the next, if there is one.
        if (L.place !== L.shown && o < 0.01) setShown(L.place);
      }
    } else if (L.shown && !E.pos.has(L.shown)) setShown(L.place);
  };

  const frameRef = useRef(frame);
  frameRef.current = frame;
  const schedule = () => {
    if (!E.raf && !document.hidden) E.raf = requestAnimationFrame((t) => frameRef.current(t));
  };
  /** Something happened: full speed for a while. */
  const wake = useCallback(() => {
    E.busy = performance.now();
    if (!E.raf) E.last = 0;
    if (!E.raf && !document.hidden) E.raf = requestAnimationFrame((t) => frameRef.current(t));
  }, [E]);

  // ---------- setting up ----------

  useEffect(() => {
    const el = canvas.current!;
    let gl: Planets | null = null;
    const fail = (e?: Event) => {
      e?.preventDefault();
      E.gl = null;
      setFlat(true);
    };
    try {
      gl = new Planets(el);
      gl.resize(E.w, E.h);
      E.gl = gl;
      setFlat(false);
    } catch (e) {
      console.warn(e);
      fail();
    }
    el.addEventListener('webglcontextlost', fail);
    const seen = () => !document.hidden && wake();
    document.addEventListener('visibilitychange', seen);
    wake();
    return () => {
      el.removeEventListener('webglcontextlost', fail);
      document.removeEventListener('visibilitychange', seen);
      cancelAnimationFrame(E.raf);
      E.raf = 0;
      E.gl = null;
      gl?.dispose();
    };
  }, [E, wake]);

  // The window's size, and a phone's own bars coming and going.
  useEffect(() => {
    const onSize = () => setSize((s) => (s.w === document.documentElement.clientWidth && s.h === window.innerHeight ? s : { w: document.documentElement.clientWidth, h: window.innerHeight }));
    onSize();
    window.addEventListener('resize', onSize);
    return () => window.removeEventListener('resize', onSize);
  }, []);
  useLayoutEffect(() => {
    E.w = size.w;
    E.h = size.h;
    E.gl?.resize(size.w, size.h);
    // A flight is for the window it started in: land or come home at once.
    if (E.fly) E.fly.t = 1;
    if (live.current.place) for (const s of live.current.spots) E.pos.set(s.key, { ...s, u: E.pos.get(s.key)?.u ?? 0.5, on: 0 });
    wake();
  }, [E, size, wake]);
  // Anything the picture is made from changed.
  useEffect(() => wake(), [wake, spots, dark, bodies, flat, shown, landed]);

  useEffect(() => {
    if (!photo) return;
    const img = new Image();
    img.onload = () => {
      E.gl?.photo(img);
      wake();
    };
    img.src = photoUrl(photo.id);
    return () => void (img.onload = null);
  }, [E, photo?.id, flat, wake]);

  // The page takes the ground's colours where you are, so drawers, menus and the palette do too.
  useLayoutEffect(() => {
    const html = document.documentElement;
    const tokens = shown ? Object.entries(groundTokens(shown, dark)) : [];
    for (const [k, v] of tokens) html.style.setProperty(k, v);
    const bg = getComputedStyle(html).getPropertyValue('--bg').trim();
    if (bg) for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) m.content = bg;
    return () => {
      for (const [k] of tokens) html.style.removeProperty(k);
    };
  }, [shown, dark]);

  // ---------- flying ----------

  const was = useRef<Place | null>(place);
  useLayoutEffect(() => {
    const from = was.current;
    was.current = place;
    if (from === place) return;
    setLanded(false);
    const s = place ? at(place) ?? live.current.spots.find((x) => x.key === place) ?? null : null;
    if (place && s && !E.pos.has(place)) E.pos.set(place, { ...s, u: 0.5, on: 0 });
    const to = s ? landing(s, E.w, E.h) : { ...OVERVIEW };
    E.tug = 0;
    E.drag = null;
    if (place && live.current.narrow && shown === place) window.scrollTo(0, 0);
    if (still()) {
      E.fly = null;
      E.cam = to;
      E.goal = { ...to };
      setShown(place);
      setVisited(place ? [place] : []);
      setLanded(!!place);
    } else {
      const f = flight(E.cam, to, E.w);
      const ease = E.fly ? 3 : Math.abs(E.goal.z / E.cam.z - 1) > 0.03 ? 2 : 0;
      E.fly = { at: f.at, ms: flightMs(f.length), t: 0, to: place, ease };
    }
    wake();
    // Back on the map, the keyboard is on the body you came from.
    if (map.current && !place) map.current.style.visibility = 'visible';
    if (!place && from && !covered && !all.find((b) => b.key === from)?.hidden) els.current.get(`hit:${from}`)?.focus({ preventScroll: true });
  }, [place]); // eslint-disable-line react-hooks/exhaustive-deps
  // The one you left has gone: its scroll goes with it.
  useLayoutEffect(() => {
    E.sink = 0;
    if (narrow && !landed) window.scrollTo(0, 0);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!narrow || !landed) return;
    const onScroll = () => {
      E.sink = Math.min(220, Math.max(0, window.scrollY));
      strip.current?.style.setProperty('--down', smooth(16, 64, E.sink).toFixed(2));
      wake();
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      strip.current?.style.removeProperty('--down');
    };
  }, [E, wake, narrow, landed]);
  // Landed: the keyboard goes to the view's name, unless something in it already has it.
  useEffect(() => {
    const on = document.activeElement;
    if (landed && place && (!on || on === document.body || map.current?.contains(on))) title.current?.focus({ preventScroll: true });
  }, [landed, place]);

  const go = (p: Place | null) => live.current.onGo(p);
  /** Moves a hand-held camera to show `c`. */
  const aim = (c: Cam) => {
    const f = fieldOf(E.w, E.h);
    const z = Math.min(60, Math.max(0.78, c.z));
    E.goal = { z, x: Math.min(f.ex, Math.max(-f.ex, c.x)), y: Math.min(f.ey, Math.max(-f.ey, c.y)) };
    wake();
  };
  /** Zooms by `k` about a point in the window. Zooming in on a body draws it under that point, and lands once it's near. */
  const zoomAt = (k: number, p: Pt) => {
    const g = E.goal;
    const under = toWorld(p, g, E.w, E.h);
    let near: Spot | null = null;
    let best = Infinity;
    for (const s of live.current.spots) {
      const d = Math.hypot(s.x - under.x, s.y - under.y) - s.r * 1.5;
      if (d < best) [near, best] = [s, d];
    }
    const locked = near && best * g.z < 46 ? near : null;
    // Empty space has nothing to land on, so there's no point going far into it.
    const z = Math.min(locked ? 60 : Math.max(4.5, g.z), g.z * k);
    const next = { x: under.x - (p.x - E.w / 2) / z, y: under.y - (p.y - E.h / 2) / z, z };
    if (k > 1 && locked) {
      const draw = Math.min(1, (k - 1) * 1.5);
      // Its middle comes under the pointer, so it's still what the next notch is on; and as it grows past what fits at
      // the window's edge, in towards the middle.
      const stay = 1 - 0.6 * smooth(0.08, 0.34, (locked.r * z) / Math.min(E.w, E.h));
      next.x += (locked.x - ((p.x - E.w / 2) / z) * stay - next.x) * draw;
      next.y += (locked.y - ((p.y - E.h / 2) / z) * stay - next.y) * draw;
      if (locked.r * z > Math.min(E.w, E.h) * CAPTURE) return go(locked.key);
    }
    // Going out, it comes back round to the star.
    if (k < 1) {
      const home = Math.min(1, (1 - k) * (z < 1.6 ? 1.6 : 0.5));
      next.x -= next.x * home;
      next.y -= next.y * home;
    }
    aim(next);
  };
  const zoomBy = (k: number) => {
    const on = document.activeElement;
    const focused = live.current.spots.find((s) => els.current.get(`hit:${s.key}`) === on);
    zoomAt(k, focused ? toScreen(focused, E.goal, E.w, E.h) : { x: E.w / 2, y: E.h / 2 });
  };

  // ---------- the wheel ----------

  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      const t = e.target as Element;
      if (t.closest('.popover, .ctx-menu, .drawer, .scrim')) return;
      const dy = e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 300 : 1);
      const when = performance.now();
      const quiet = when - E.wheelAt > 160;
      E.wheelAt = when;
      if (E.fly) E.coast = true;
      else if (quiet) E.coast = false;
      if (!live.current.place) {
        e.preventDefault();
        if (E.fly || E.coast) return;
        return zoomAt(Math.exp(Math.min(0.4, Math.max(-0.4, -dy * (e.ctrlKey ? 0.011 : 0.0021)))), { x: e.clientX, y: e.clientY });
      }
      if (E.fly || E.coast || !live.current.landed) return;
      // Two fingers pinching on a trackpad come as small steps with Ctrl. A mouse's Ctrl and wheel stay the browser's zoom.
      const pinch = e.ctrlKey && Math.abs(e.deltaY) < 40;
      if (e.ctrlKey && !pinch) return;
      if (pinch) e.preventDefault();
      const stamp = performance.now();
      const fresh = stamp - E.tugAt > 260;
      E.tugAt = stamp;
      if (fresh) {
        // It has to start at the top: a scroll that runs out of page doesn't throw you off it.
        E.tugOk = true;
        if (!pinch) for (let el: Element | null = t; el && el !== document.documentElement; el = el.parentElement) if (el.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) E.tugOk = false;
        if (!pinch && (window.scrollY > 0 || typing(t))) E.tugOk = false;
      }
      const out = pinch ? dy * 9 : -dy;
      if (!E.tugOk || (out < 0 && !E.tug)) return;
      E.tug = Math.max(0, E.tug + out);
      wake();
      if (E.tug >= TUG) {
        E.tugOk = false;
        go(null);
      }
    };
    const el = root.current!;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- a finger pulling down, on a phone ----------

  useEffect(() => {
    if (!narrow) return;
    const el = root.current!;
    let from: { x: number; y: number } | null = null;
    let pulling = false;
    const start = (e: TouchEvent) => {
      pulling = false;
      from = null;
      const t = e.target as Element;
      if (e.touches.length !== 1 || !live.current.landed || live.current.covered || window.scrollY > 0 || typing(t) || t.closest('.ctx-menu, .popover, [role="dialog"], [draggable="true"], input')) return;
      for (let x: Element | null = t; x && x !== el; x = x.parentElement) if (x.scrollTop > 0) return;
      from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };
    const move = (e: TouchEvent) => {
      if (!from || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - from.x;
      const dy = e.touches[0].clientY - from.y;
      if (!pulling) {
        if (Math.hypot(dx, dy) < 8) return;
        // Down, from the top, and nothing else: any other way it's the page's.
        if (dy < Math.abs(dx) * 1.5 || !e.cancelable) return void (from = null);
        pulling = E.held = true;
      }
      e.preventDefault();
      E.tugAt = performance.now();
      E.tug = Math.max(0, Math.min(TUG, (dy - 8) * 2.6));
      wake();
    };
    const end = () => {
      const off = pulling && E.tug >= TUG * 0.8;
      from = null;
      pulling = E.held = false;
      E.tugAt = 0;
      if (off && live.current.place) go(null);
      else wake();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [narrow]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- the pointer ----------

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || E.fly || live.current.place) return;
    E.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    E.swallow = false;
    if (E.touches.size === 2) {
      const [a, b] = [...E.touches.values()];
      E.pinch = Math.hypot(a.x - b.x, a.y - b.y);
      E.drag = null;
      E.swallow = true;
      return;
    }
    E.drag = { id: e.pointerId, from: { x: e.clientX, y: e.clientY }, cam: { ...E.goal }, moved: false, v: { x: 0, y: 0 }, last: { x: e.clientX, y: e.clientY }, at: e.timeStamp };
  };
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        E.lookTo = { x: (e.clientX / E.w) * 2 - 1, y: (e.clientY / E.h) * 2 - 1 };
        if (!live.current.place) wake();
      }
      if (E.touches.has(e.pointerId)) E.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (E.pinch && E.touches.size === 2) {
        const [a, b] = [...E.touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        zoomAt(Math.pow(d / E.pinch, 1.35), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        E.pinch = d;
        return;
      }
      const g = E.drag;
      if (!g || g.id !== e.pointerId) return;
      const dx = e.clientX - g.from.x;
      const dy = e.clientY - g.from.y;
      if (!g.moved && Math.hypot(dx, dy) < SLOP) return;
      if (!g.moved) map.current?.setAttribute('data-drag', '');
      g.moved = true;
      const ms = Math.max(1, e.timeStamp - g.at);
      g.v = { x: g.v.x * 0.6 + ((e.clientX - g.last.x) / ms) * 0.4, y: g.v.y * 0.6 + ((e.clientY - g.last.y) / ms) * 0.4 };
      g.last = { x: e.clientX, y: e.clientY };
      g.at = e.timeStamp;
      aim({ x: g.cam.x - dx / g.cam.z, y: g.cam.y - dy / g.cam.z, z: g.cam.z });
    };
    const onUp = (e: PointerEvent) => {
      E.touches.delete(e.pointerId);
      if (E.touches.size < 2) E.pinch = 0;
      const g = E.drag;
      if (!g || g.id !== e.pointerId) return;
      E.drag = null;
      map.current?.removeAttribute('data-drag');
      if (!g.moved) return;
      E.swallow = true;
      // Let go while moving, it carries on a little.
      if (e.timeStamp - g.at < 60 && !still()) aim({ ...E.goal, x: E.goal.x - (g.v.x * 190) / E.goal.z, y: E.goal.y - (g.v.y * 190) / E.goal.z });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** A click that ended a drag or a pinch isn't one. */
  const tap = (run: () => void) => () => {
    if (E.swallow) return void (E.swallow = false);
    run();
  };

  // ---------- the keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const L = live.current;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || L.covered || typing(e.target) || (e.target as Element).closest?.('.ctx-menu, [role="dialog"]')) return;
      if (L.place) {
        const step = e.key === ']' ? 1 : e.key === '[' ? -1 : 0;
        const next = step && neighbour(L.spots, L.place, step);
        if (next) go(next);
        return;
      }
      const dir = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, Dir>)[e.key];
      if (dir) {
        e.preventDefault();
        const on = L.spots.find((s) => els.current.get(`hit:${s.key}`) === document.activeElement);
        const next = towards(L.spots, on?.key ?? null, dir);
        if (!next) return;
        els.current.get(`hit:${next}`)?.focus({ preventScroll: true });
        // Zoomed in, the view follows the one you've moved to.
        const s = L.spots.find((x) => x.key === next)!;
        if (E.goal.z > 1.25) aim({ x: s.x, y: s.y, z: E.goal.z });
      } else if (e.key === '+' || e.key === '=') zoomBy(1.5);
      else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.5);
      else if (e.key === '0' || e.key === 'Escape') aim(OVERVIEW);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- the page ----------

  const here = place && worldOf(place);
  const row = acrossTheSky(spots);
  const tall = Math.max(1, ...spots.map((s) => Math.abs(s.y)));
  const dialR = star + 13;
  const hour = now.getHours() + now.getMinutes() / 60;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const hours = (d: Date) => Math.min(24, Math.max(0, (d.getTime() - midnight) / 3_600_000));
  const bodyMenu = (b: Body) => {
    const W = worldOf(b.key);
    return menuProps(
      () => [
        { label: `Fly to ${W.name}`, icon: W.icon, onSelect: () => go(b.key) },
        { label: 'Open in new tab', icon: 'ph-arrow-square-out', href: location.pathname + hashForPlace(b.key), newTab: true },
        b.moons.length > 0 && 'sep',
        ...b.moons.map((m) => ({ label: m.name, icon: 'ph-arrow-bend-down-right', onSelect: m.open })),
        'sep',
        { label: 'Hide from the map', icon: 'ph-eye-slash', onSelect: () => onHide(b.key) },
      ],
      W.name,
    );
  };

  const dialMenu = (e: DialEvent) =>
    menuProps(
      () => [
        { label: 'Fly to Calendar', icon: worldOf('today').icon, onSelect: () => go('today') },
        { label: 'Copy', icon: 'ph-copy', onSelect: () => copyText(`${hm(e.start)} to ${hm(e.end)} ${e.name}`) },
      ],
      e.name,
    );
  // Said again only when what needs you changes, not as its minutes count down.
  const near = place ? '' : bodies.filter((b) => tierOf(b.pull.u) === 'near').map((b) => worldOf(b.key).name).join(', ');

  /** The other bodies: in the sky over the one you're on, or, on a phone, at the foot of its page, with their names. */
  const others = (
    <nav className="ob-sky" aria-label="Other places">
      {row.map((s) => {
        const W = worldOf(s.key);
        const b = bodies.find((x) => x.key === s.key);
        if (!b || (narrow && s.key === shown)) return null;
        const p = b.pull;
        return (
          <button
            key={s.key}
            className="ob-dot"
            data-tier={tierOf(p.u)}
            data-warn={p.warn ? '' : undefined}
            aria-current={s.key === place ? 'page' : undefined}
            aria-label={`${W.name}. ${p.line}`}
            onClick={() => go(s.key)}
            style={{ '--a': W.colours[0], '--b': W.colours[1], '--air': W.colours[2], '--d': `${Math.round(9 + p.u * 11)}px`, '--y': `${((s.y / tall) * 8).toFixed(1)}px` } as CSSProperties}
            {...bodyMenu(b)}
          >
            <i aria-hidden="true" />
            <span className="ob-dot-tip" aria-hidden="true">
              <b>{W.name}</b>
              {narrow ? null : p.line}
            </span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <div
      ref={root}
      className="ob"
      data-at={place ? 'body' : 'map'}
      data-landed={landed && place ? '' : undefined}
      data-hud={hud}
      data-flat={flat ? '' : undefined}
      style={{ '--star': `${star}px`, '--ob-k': unit } as CSSProperties}
    >
      <canvas ref={canvas} className="ob-canvas" aria-hidden="true" />

      <nav ref={map} className="ob-map" aria-label="Map" inert={!!place} onPointerDown={onDown} onDoubleClick={(e) => e.target === e.currentTarget && zoomAt(e.shiftKey ? 1 / 2.2 : 2.2, { x: e.clientX, y: e.clientY })}>
        {/* Those that need you first, so Tab goes to them in that order. */}
        {bodies.filter((b) => !b.hidden).sort((a, b) => b.pull.u - a.pull.u).map((b) => {
          const W = worldOf(b.key);
          const menu = bodyMenu(b);
          const hover = { onPointerEnter: () => ((E.hover = b.key), wake()), onPointerLeave: () => E.hover === b.key && ((E.hover = null), wake()) };
          return (
            <div key={b.key} className="ob-body" data-body={b.key} data-tier={tierOf(b.pull.u)} data-warn={b.pull.warn ? '' : undefined} {...hover} style={{ '--a': W.colours[0], '--b': W.colours[1], '--air': W.colours[2] } as CSSProperties}>
              <button ref={keep(`hit:${b.key}`)} className="ob-hit" aria-label={`${W.name}. ${b.pull.line}`} onClick={tap(() => go(b.key))} onFocus={(e) => e.currentTarget.matches(':focus-visible') && ((E.hover = b.key), wake())} onBlur={() => E.hover === b.key && ((E.hover = null), wake())} {...menu} />
              <div ref={keep(`label:${b.key}`)} className="ob-label" aria-hidden="true" onClick={tap(() => go(b.key))} {...menu}>
                <b>{W.name}</b>
                <span>{b.pull.line}</span>
              </div>
              {b.moons.map((m) => (
                <button key={m.id} ref={keep(`moon:${b.key}:${m.id}`)} className="ob-moon" style={{ visibility: 'hidden' }} onClick={tap(m.open)} {...menuProps(() => [{ label: `Open ${m.name}`, icon: W.icon, onSelect: m.open }], m.name)}>
                  <span>{m.name}</span>
                </button>
              ))}
            </div>
          );
        })}
      </nav>

      <div ref={barRef} className="ob-bar">
        {/* The day round the star: noon at the top, midnight at the foot, what's on as arcs, and now. */}
        <svg className="ob-dial" viewBox={`${-dialR - 12} ${-dialR - 12} ${dialR * 2 + 24} ${dialR * 2 + 24}`} style={{ width: dialR * 2 + 24, height: dialR * 2 + 24 }} role="img" aria-label={events.length ? `Today: ${events.map((e) => `${hm(e.start)} ${e.name}`).join(', ')}` : 'Nothing on today'}>
          <circle r={dialR} className="ob-dial-day" />
          <path d={dialArc(0, Math.max(0.05, hour), dialR)} className="ob-dial-past" />
          {Array.from({ length: 24 }, (_, k) => (
            <line key={k} y1={-dialR - 3} y2={-dialR - (k % 6 ? 5.5 : 9)} transform={`rotate(${hourAngle(k)})`} className={k % 6 ? 'ob-dial-tick' : 'ob-dial-tick six'} />
          ))}
          {events.map((e) => (
            <path key={e.id} d={dialArc(hours(e.start), Math.max(hours(e.start) + 0.2, hours(e.end)), dialR)} className={'ob-dial-event' + (e.end <= now ? ' past' : '')} style={{ stroke: e.color }} onClick={() => go('today')} {...(dialMenu(e) as object)}>
              <title>{`${hm(e.start)} to ${hm(e.end)} ${e.name}`}</title>
            </path>
          ))}
          <g transform={`rotate(${hourAngle(hour)})`}>
            <circle cy={-dialR} r={5} className="ob-dial-now" />
          </g>
        </svg>
        {bar}
      </div>

      {here && (
        <div ref={strip} className="ob-strip">
          <button className="ob-home" title="Back to the map (Esc, or scroll up past the top)" aria-label="Back to the map" onClick={() => go(null)}>
            <i aria-hidden="true" />
            <span>Map</span>
          </button>
          <h1 ref={title} tabIndex={-1} className="ob-here">
            {here.name}
          </h1>
          {!narrow && others}
        </div>
      )}

      {shown && (
        <div ref={surface} className="lp-shell ob-surface" inert={place !== shown} style={landed && place === shown ? undefined : { opacity: 0 }}>
          <div className="lp-inner">
            {banner}
            {ground.of === shown && ground.view}
            {narrow && others}
          </div>
        </div>
      )}

      {!place && !shown && <div className="ob-banner">{banner}</div>}
      {!place && !bodies.length && (
        <div className="ob-bare">
          <p>Every place is off the map.</p>
          <button className="btn btn-secondary" onClick={() => onSettings('panels')}>
            Choose what’s on it
          </button>
        </div>
      )}
      {!place && (
        <div className="ob-tools">
          {landings < 3 && <p className="ob-hint">{narrow ? 'Tap a body to land on it, or pinch to fly. The nearer it is, the sooner it needs you.' : 'Scroll or click to fly in, drag to look around. The nearer it is, the sooner it needs you.'}</p>}
          <span className="ob-zoom">
            <button className="icon-btn md" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomBy(1 / 1.6)}>
              <i className="ph-duotone ph-magnifying-glass-minus" aria-hidden="true" />
            </button>
            <button className="icon-btn md" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.6)}>
              <i className="ph-duotone ph-magnifying-glass-plus" aria-hidden="true" />
            </button>
            <button className="icon-btn md" aria-label="Show the whole map" title="Show the whole map (0)" onClick={() => aim(OVERVIEW)}>
              <i className="ph-duotone ph-corners-out" aria-hidden="true" />
            </button>
          </span>
          <button className="icon-btn md" aria-label="Command palette" title="Command palette (Ctrl K)" onClick={onPalette}>
            <i className="ph-duotone ph-command" aria-hidden="true" />
          </button>
          <button className="icon-btn md" aria-label="Settings" title="Settings" onClick={() => onSettings()}>
            <i className="ph-duotone ph-gear-six" aria-hidden="true" />
          </button>
        </div>
      )}
      {/* What's needed most, for a screen reader, as it changes. */}
      <p className="ob-sr" role="status">
        {near && `Needs you: ${near}`}
      </p>
    </div>
  );
}
