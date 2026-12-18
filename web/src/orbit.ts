// The Orbit map's sums, kept apart from the page so they can be tested (docs/orbit-layout.md): the bodies, where each
// one sits for how much it needs you, and how the camera flies between them. What pulls a body in is in orbitPull.ts;
// the drawing is in components/orbit.
//
// Every body keeps its own bearing from the star, so where things are can be learnt; only its distance and size change.
// Positions are in pixels from the star as the whole map fits the window (the camera's z is 1 there), y going down.

import type { ViewKey } from '../../shared/types';
import { ARCHIVED_VIEWS } from './util';

/** Somewhere to land: the views, and the three things the other layouts keep on Home. */
export type Place = 'today' | 'notes' | 'photos' | Exclude<ViewKey, 'home'>;
/** How a body's surface is drawn (components/orbit/planets.ts). */
export type Surface = 'ocean' | 'ruled' | 'ice' | 'marble' | 'lights' | 'bands' | 'rock' | 'grooves' | 'photo';

export interface World {
  key: Place;
  name: string;
  icon: string;
  /** Degrees round from the star's right, clockwise. Busy areas and quiet ones alternate, so near ones have room. */
  at: number;
  surface: Surface;
  /** Its colours: the base, the darker or second one, and its air (also its highlight). */
  colours: [string, string, string];
  /** The page's colour when you've landed: dark theme, light theme. */
  ground: [string, string];
  /** The Settings › Panels switch that takes it off the map. */
  hide: string;
  ring?: boolean;
}

export const WORLDS: World[] = ([
  { key: 'today', name: 'Calendar', icon: 'ph-calendar-blank', at: 200, surface: 'ocean', colours: ['#2f74a8', '#cdb88b', '#bfe0f2'], ground: ['#0f1a24', '#e6eef4'], hide: 'panel:today' },
  { key: 'notes', name: 'Notepad', icon: 'ph-notebook', at: 230, surface: 'ruled', colours: ['#dccfae', '#9c8a63', '#f3ead3'], ground: ['#1c1a14', '#f4f0e5'], hide: 'panel:notes' },
  { key: 'inbox', name: 'Inbox', icon: 'ph-envelope-simple', at: 262, surface: 'ice', colours: ['#c3d9e0', '#6d95a6', '#e9f6fa'], ground: ['#121b20', '#e9f1f3'], hide: 'view:inbox' },
  { key: 'digest', name: 'Digest', icon: 'ph-lightbulb', at: 292, surface: 'marble', colours: ['#94ad55', '#55702f', '#dfeab4'], ground: ['#161b10', '#eef2e2'], hide: 'view:digest' },
  { key: 'server', name: 'Server', icon: 'ph-hard-drives', at: 322, surface: 'lights', colours: ['#36424f', '#536475', '#ffc46b'], ground: ['#12161c', '#e9edf1'], hide: 'view:server' },
  { key: 'review', name: 'Review', icon: 'ph-calendar-check', at: 350, surface: 'bands', colours: ['#ad8194', '#74506a', '#e6c3d0'], ground: ['#1c151a', '#f4ecef'], hide: 'view:review' },
  { key: 'money', name: 'Money', icon: 'ph-wallet', at: 20, surface: 'bands', colours: ['#d6a045', '#9c6822', '#f5d996'], ground: ['#1e180d', '#f6efde'], hide: 'view:money', ring: true },
  { key: 'photos', name: 'Photos', icon: 'ph-images', at: 48, surface: 'photo', colours: ['#8d9297', '#54595f', '#dfe3e6'], ground: ['#141619', '#eff0f1'], hide: 'panel:photos' },
  { key: 'training', name: 'Training', icon: 'ph-barbell', at: 78, surface: 'rock', colours: ['#b24f30', '#6b2b1d', '#eba57d'], ground: ['#1f130f', '#f7ebe5'], hide: 'view:training' },
  { key: 'you', name: 'You', icon: 'ph-heart', at: 108, surface: 'marble', colours: ['#dd7a68', '#a2404a', '#ffcdba'], ground: ['#1f1315', '#f8ebe9'], hide: 'view:you' },
  { key: 'learn', name: 'Learn', icon: 'ph-graduation-cap', at: 140, surface: 'ocean', colours: ['#2f8375', '#a9c9a0', '#b3ead6'], ground: ['#0d1b19', '#e5f1ed'], hide: 'view:learn' },
  { key: 'music', name: 'Music', icon: 'ph-music-notes', at: 170, surface: 'grooves', colours: ['#5b66c4', '#2c3179', '#c8c4ff'], ground: ['#131428', '#ececf7'], hide: 'view:music' },
] as World[]).filter((w) => !ARCHIVED_VIEWS.has(w.key as ViewKey));

export const worldOf = (p: Place): World => WORLDS.find((w) => w.key === p)!;

/** The three places that aren't views, by their address: "#calendar" and so on, so Back, a reload and a link all work. */
const SPOTS: Record<string, Place> = { calendar: 'today', notepad: 'notes', photos: 'photos' };
export type HomeSpot = 'today' | 'notes' | 'photos';
export const isHomeSpot = (p: Place): p is HomeSpot => p === 'today' || p === 'notes' || p === 'photos';
export const spotFromHash = (hash: string): HomeSpot | null => (SPOTS[decodeURIComponent(hash.replace(/^#\/?/, '')).toLowerCase()] as HomeSpot) ?? null;
export const hashForPlace = (p: Place): string => '#' + (Object.entries(SPOTS).find(([, k]) => k === p)?.[0] ?? p);

// ---------- sizes ----------

export type Pt = { x: number; y: number };
export interface Cam extends Pt {
  z: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** From this pull up a body needs you; from this one, it will soon. The rings on the map are drawn at them. */
export const NEAR = 0.7;
export const SOON = 0.4;
export type Tier = 'near' | 'soon' | 'quiet';
export const tierOf = (u: number): Tier => (u >= NEAR ? 'near' : u >= SOON ? 'soon' : 'quiet');

/** The star's radius: big enough to hold the clock, and less of a short phone, whose bodies go above and below it. */
export const starRadius = (w: number, h: number) => Math.round(clamp(Math.min(w * 0.4, h * (w < h ? 0.19 : 0.215)), 104, 240));

/** A body's radius for its pull. */
export function radiusOf(u: number, w: number, h: number): number {
  const s = clamp(Math.min(w / 1440, h / 860), 0.6, 1.7);
  return s * (15 + 47 * Math.pow(clamp(u, 0, 1), 1.35));
}

/** How far out a body goes at a bearing: from just off the star to the window's edge. The shader draws the rings with the same sums. */
export interface Field {
  /** Half the width and height bodies can use. */
  ex: number;
  ey: number;
  /** The nearest a body's centre comes to the star's. */
  inner: number;
}
export function fieldOf(w: number, h: number): Field {
  const inner = starRadius(w, h) * 1.42;
  return { ex: Math.max(inner + 20, w / 2 - Math.min(84, w * 0.1)), ey: Math.max(inner + 20, h / 2 - 70), inner };
}
const edge = (f: Field, a: number) => 1 / Math.hypot(Math.cos(a) / f.ex, Math.sin(a) / f.ey);
/** How far from the star a pull of `u` sits at bearing `a` (radians). */
export function distanceOf(u: number, a: number, f: Field): number {
  return mix(edge(f, a), f.inner, Math.pow(clamp(u, 0, 1), 1.15));
}

// ---------- where everything goes ----------

export interface Item {
  key: Place;
  u: number;
  /** The box its name and line take, under it. */
  label: { w: number; h: number };
}
export interface Spot extends Pt {
  key: Place;
  r: number;
}

/** Space kept between two bodies' boxes, and between one and the star's. */
const GAP = 8;

/**
 * Every body's place: on its own bearing, as near as its pull brings it, then eased apart until no two overlap, none is
 * over the star and all fit the window. The quieter of two gives way. The same input always gives the same map.
 */
export function arrange(items: Item[], w: number, h: number): Spot[] {
  const f = fieldOf(w, h);
  const star = starRadius(w, h) * 1.1;
  const at = items.map((it) => {
    const a = (worldOf(it.key).at * Math.PI) / 180;
    const d = distanceOf(it.u, a, f);
    const r = radiusOf(it.u, w, h);
    const hw = Math.max(r, it.label.w / 2);
    return { key: it.key, r, hw, up: r, down: r + 6 + it.label.h, x: Math.cos(a) * d, y: Math.sin(a) * d, hx: Math.cos(a) * d, hy: Math.sin(a) * d, give: 1 / (0.25 + it.u) };
  });
  // Room is kept along the foot for the map's own buttons.
  const keep = (b: (typeof at)[number]) => {
    b.x = clamp(b.x, -w / 2 + b.hw + 8, w / 2 - b.hw - 8);
    b.y = clamp(b.y, -h / 2 + b.up + 14, h / 2 - b.down - 44);
  };
  const ROUNDS = 320;
  for (let n = 0; n < ROUNDS; n++) {
    // Drawn back toward its own place at first; for the last rounds only the overlaps are settled.
    const pull = n < ROUNDS * 0.6 ? 0.04 : 0;
    for (const b of at) {
      b.x += (b.hx - b.x) * pull;
      b.y += (b.hy - b.y) * pull;
    }
    for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        const a = at[i];
        const b = at[j];
        const ox = a.hw + b.hw + GAP - Math.abs(a.x - b.x);
        const acy = a.y + (a.down - a.up) / 2;
        const bcy = b.y + (b.down - b.up) / 2;
        const oy = (a.up + a.down + b.up + b.down) / 2 + GAP - Math.abs(acy - bcy);
        if (ox <= 0 || oy <= 0) continue;
        const share = a.give / (a.give + b.give);
        if (ox < oy) {
          const s = a.x < b.x || (a.x === b.x && i < j) ? -1 : 1;
          a.x += s * ox * share;
          b.x -= s * ox * (1 - share);
        } else {
          const s = acy < bcy || (acy === bcy && i < j) ? -1 : 1;
          a.y += s * oy * share;
          b.y -= s * oy * (1 - share);
        }
      }
    }
    for (const b of at) {
      // Off the star: the box's nearest point to its centre has to be outside it.
      const px = clamp(0, b.x - b.hw, b.x + b.hw);
      const py = clamp(0, b.y - b.up, b.y + b.down);
      const d = Math.hypot(px, py);
      if (d < star + GAP) {
        const cy = b.y + (b.down - b.up) / 2;
        const len = d || Math.hypot(b.x, cy) || 1;
        const ux = d ? px / len : b.x / len;
        const uy = d ? py / len : cy / len || 1;
        // Where the star is nearly as wide as the window (a phone), only up or down leads out.
        const sideways = w / 2 - star > b.hw * 2 + GAP;
        // And where it's nearly as tall as the window (a phone on its side), only left or right does.
        const upright = h / 2 - star - GAP - (cy < 0 ? 14 : 44) > b.up + b.down;
        if (sideways && !upright) {
          b.x += (b.x < 0 ? -1 : 1) * Math.min(star + GAP - d + 1, 14);
          keep(b);
          continue;
        }
        if (sideways) b.x += ux * (star + GAP - d);
        b.y += sideways ? uy * (star + GAP - d) : (cy < 0 ? -1 : 1) * Math.min(star + GAP - d + 1, 14);
      }
      keep(b);
    }
  }
  return at.map(({ key, x, y, r }) => ({ key, x, y, r }));
}

// ---------- the camera ----------

/** The whole map in view. */
export const OVERVIEW: Cam = { x: 0, y: 0, z: 1 };

/** Where a landed body's horizon crosses the middle of the window, from the top: the strip of sky above it. */
export const SKY = 58;
/** A landed body's radius, in windows' widths: flat enough to stand on, curved enough to see it's round. */
export const landedRadius = (w: number, h: number) => 4.4 * Math.max(w, h * 0.9);

/** Where the camera rests on a body: close enough that it fills the window from its horizon down. */
export function landing(s: Spot, w: number, h: number): Cam {
  const R = landedRadius(w, h);
  const z = R / s.r;
  return { x: s.x, y: s.y - (SKY + R - h / 2) / z, z };
}

export const toScreen = (p: Pt, c: Cam, w: number, h: number): Pt => ({ x: (p.x - c.x) * c.z + w / 2, y: (p.y - c.y) * c.z + h / 2 });
export const toWorld = (p: Pt, c: Cam, w: number, h: number): Pt => ({ x: (p.x - w / 2) / c.z + c.x, y: (p.y - h / 2) / c.z + c.y });

/** How much a flight climbs out before it crosses: higher is a bigger arc. */
const RHO = 1.25;

/**
 * A flight from one view of the map to another, as van Wijk and Nuij's "smooth and efficient zooming and panning": it
 * climbs, crosses and comes down at a speed that looks constant, however far apart the two are. `at(t)` is the camera
 * at `t` of the way (0 to 1); `length` is how far it feels, for how long to take.
 */
export function flight(a: Cam, b: Cam, w: number): { length: number; at: (t: number) => Cam } {
  const w0 = w / a.z;
  const w1 = w / b.z;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6 * Math.max(w0, w1)) {
    const S = Math.abs(Math.log(w1 / w0)) / RHO;
    return { length: S, at: (t) => (t >= 1 ? { ...b } : { x: a.x + dx * t, y: a.y + dy * t, z: w / (w0 * Math.pow(w1 / w0, t)) }) };
  }
  const r2 = RHO * RHO;
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d * d) / (2 * w0 * r2 * d);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d * d) / (2 * w1 * r2 * d);
  const r0 = -Math.asinh(b0);
  const r1 = -Math.asinh(b1);
  const S = (r1 - r0) / RHO;
  const ch = Math.cosh(r0);
  const sh = Math.sinh(r0);
  return {
    length: Math.abs(S),
    at: (t) => {
      if (t <= 0) return { ...a };
      if (t >= 1) return { ...b };
      const s = t * S;
      const u = ((w0 / r2) * (ch * Math.tanh(RHO * s + r0) - sh)) / d;
      return { x: a.x + u * dx, y: a.y + u * dy, z: w / ((w0 * ch) / Math.cosh(RHO * s + r0)) };
    },
  };
}

/** How long a flight takes, in ms: quick enough to do a hundred times a day, longer for a longer one. */
export const flightMs = (length: number) => Math.round(clamp(300 + length * 150, 420, 1150));

/** Away gently, then down to rest. */
export const flyEase = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ---------- moving about ----------

export type Dir = 'left' | 'right' | 'up' | 'down';
const DIRS: Record<Dir, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } };

/** The next body an arrow key goes to from `from` (the star when there's none): near, and more or less that way. Null when nothing is. */
export function towards(spots: Spot[], from: Place | null, dir: Dir): Place | null {
  const o = spots.find((s) => s.key === from) ?? { x: 0, y: 0 };
  const v = DIRS[dir];
  let best: Place | null = null;
  let cost = Infinity;
  for (const s of spots) {
    if (s.key === from) continue;
    const x = s.x - o.x;
    const y = s.y - o.y;
    const along = x * v.x + y * v.y;
    const off = Math.abs(x * v.y - y * v.x);
    if (along <= 1 || off > along * 2.2) continue;
    const c = along + off * 1.6;
    if (c < cost) [best, cost] = [s.key, c];
  }
  return best;
}

/** The bodies from left to right as they are on the map: the order `[` and `]` go in, and of the sky over a landed body. */
export const acrossTheSky = (spots: Spot[]): Spot[] => [...spots].sort((a, b) => a.x - b.x || a.y - b.y);
export function neighbour(spots: Spot[], from: Place, step: 1 | -1): Place | null {
  const row = acrossTheSky(spots);
  const i = row.findIndex((s) => s.key === from);
  return row.length > 1 ? row[(i + step + row.length) % row.length].key : null;
}

// ---------- colours ----------

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function mixHex(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return '#' + x.map((v, i) => Math.round(mix(v, y[i], t)).toString(16).padStart(2, '0')).join('');
}

/**
 * The page's surfaces where you are, as plain hex (the terminal reads them, and only knows hex): the ground, a panel
 * standing on it, and what floats over it; and a patch of lighter ground, for what's set into it (a day, a tile).
 */
export function groundTokens(p: Place, dark: boolean): Record<'--bg' | '--sf' | '--rz' | '--well', string> {
  const bg = worldOf(p).ground[dark ? 0 : 1];
  return dark
    ? { '--bg': bg, '--sf': mixHex(bg, '#ffffff', 0.062), '--rz': mixHex(bg, '#ffffff', 0.1), '--well': mixHex(bg, '#ffffff', 0.062) }
    : { '--bg': bg, '--sf': mixHex(bg, '#ffffff', 0.58), '--rz': mixHex(bg, '#ffffff', 0.9), '--well': mixHex(bg, '#ffffff', 0.55) };
}

// ---------- the star's dial ----------

/** Where an hour of the day is round the star, in degrees clockwise from the top: noon at the top, midnight at the foot. */
export const hourAngle = (hour: number) => (hour / 24) * 360 - 180;

/** An arc of the dial, as an SVG path round (0, 0). */
export function dialArc(from: number, to: number, r: number): string {
  const a = hourAngle(from);
  const b = Math.min(hourAngle(to), a + 359.9);
  const pt = (deg: number) => {
    const t = ((deg - 90) * Math.PI) / 180;
    return `${(Math.cos(t) * r).toFixed(2)} ${(Math.sin(t) * r).toFixed(2)}`;
  };
  return `M${pt(a)} A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${pt(b)}`;
}
