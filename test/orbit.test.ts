import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS } from '../shared/defaults';
import { emptyLearn } from '../shared/learn';
import type { AppState, NacWatch } from '../shared/types';
import {
  acrossTheSky, arrange, dialArc, distanceOf, fieldOf, flight, flightMs, groundTokens, hashForPlace, hourAngle, landedRadius, landing, neighbour, OVERVIEW, radiusOf, SKY, spotFromHash, starRadius, tierOf, toScreen, towards, toWorld, WORLDS, type Item, type Spot,
} from '../web/src/orbit';
import { pulls, type Live } from '../web/src/orbitPull';

const SIZES: [string, number, number][] = [['phone', 390, 844], ['small phone', 360, 640], ['phone on its side', 844, 390], ['tablet', 820, 1180], ['laptop', 1280, 720], ['desktop', 1440, 900], ['wide', 2560, 1440], ['ultrawide', 3440, 1440]];
/** Every body with the pull `u` gives it, its label about the size the map makes it. */
const items = (w: number, u: (i: number) => number): Item[] =>
  WORLDS.map((x, i) => ({ key: x.key, u: u(i), label: w < 900 ? { w: u(i) >= 0.7 ? 108 : 70, h: u(i) >= 0.7 ? 46 : 16 } : { w: u(i) >= 0.4 ? 170 : 70, h: u(i) >= 0.4 ? 38 : 18 } }));

describe('the map', () => {
  // A quiet day, a usual one and one where nearly half of it wants you.
  const days: [string, (i: number) => number][] = [['quiet', () => 0.08], ['usual', (i) => [0.9, 0.3, 0.7, 0.3, 0.9, 0.05, 0.8, 0.02, 0.2, 0.35, 0.83, 0.14][i]], ['busy', (i) => (i % 2 ? 0.2 : 0.85)]];
  for (const [size, w, h] of SIZES) {
    for (const [day, u] of days) {
      it(`keeps every body in the window and off the star: ${size}, ${day}`, () => {
        for (const s of arrange(items(w, u), w, h)) {
          expect(Math.abs(s.x) + s.r, s.key).toBeLessThanOrEqual(w / 2 + 1);
          expect(Math.abs(s.y) + s.r, s.key).toBeLessThanOrEqual(h / 2 + 1);
          expect(Math.hypot(s.x, s.y), s.key).toBeGreaterThan(starRadius(w, h) + s.r * 0.7);
        }
      });
      it(`never puts one body over another: ${size}, ${day}`, () => {
        const at = arrange(items(w, u), w, h);
        for (const a of at) for (const b of at) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y), `${a.key} and ${b.key}`).toBeGreaterThan(a.r + b.r);
      });
    }
  }
  it('is the same map for the same day', () => expect(arrange(items(1440, days[1][1]), 1440, 900)).toEqual(arrange(items(1440, days[1][1]), 1440, 900)));
  it('copes with nothing on it', () => expect(arrange([], 1440, 900)).toEqual([]));

  it('brings what needs you closer and makes it bigger', () => {
    const f = fieldOf(1440, 900);
    for (const deg of [0, 45, 90, 200]) {
      const a = (deg * Math.PI) / 180;
      expect(distanceOf(1, a, f)).toBeCloseTo(f.inner);
      expect(distanceOf(0.5, a, f)).toBeLessThan(distanceOf(0.1, a, f));
    }
    expect(radiusOf(0.9, 1440, 900)).toBeGreaterThan(radiusOf(0.2, 1440, 900) * 2);
  });
  it('sorts pulls into near, soon and quiet', () => expect([0.9, 0.7, 0.5, 0.4, 0.1].map(tierOf)).toEqual(['near', 'near', 'soon', 'soon', 'quiet']));
});

describe('addresses', () => {
  it('gives each home panel its own, and back', () => {
    expect(hashForPlace('today')).toBe('#calendar');
    expect(spotFromHash('#calendar')).toBe('today');
    for (const p of ['today', 'notes', 'photos'] as const) expect(spotFromHash(hashForPlace(p))).toBe(p);
  });
  it('leaves the views and plain home to the rest of the app', () => {
    for (const h of ['', '#', '#money', '#server', '#nonsense']) expect(spotFromHash(h)).toBeNull();
    expect(hashForPlace('money')).toBe('#money');
  });
});

describe('the camera', () => {
  const s: Spot = { key: 'money', x: 340, y: 120, r: 48 };
  it('lands with the horizon under the strip of sky', () => {
    const c = landing(s, 1440, 900);
    expect(s.r * c.z).toBeCloseTo(landedRadius(1440, 900));
    expect(toScreen({ x: s.x, y: s.y - s.r }, c, 1440, 900)).toEqual({ x: expect.closeTo(720, 3), y: expect.closeTo(SKY, 3) });
  });
  it('turns a point in the window into one on the map and back', () => {
    const c = { x: 30, y: -12, z: 2.4 };
    const p = toScreen(toWorld({ x: 200, y: 640 }, c, 1440, 900), c, 1440, 900);
    expect(p.x).toBeCloseTo(200);
    expect(p.y).toBeCloseTo(640);
  });
  it('flies from exactly where it is to exactly where it’s going', () => {
    const to = landing(s, 1440, 900);
    const f = flight(OVERVIEW, to, 1440);
    expect(f.at(0)).toEqual(OVERVIEW);
    expect(f.at(1)).toEqual(to);
    const early = f.at(0.001);
    expect(Math.hypot(early.x, early.y)).toBeLessThan(5);
    for (let t = 0; t <= 1; t += 0.05) for (const v of Object.values(f.at(t))) expect(Number.isFinite(v)).toBe(true);
  });
  it('climbs out to cross from one body to another', () => {
    const a = landing(s, 1440, 900);
    const b = landing({ key: 'today', x: -300, y: -100, r: 56 }, 1440, 900);
    expect(flight(a, b, 1440).at(0.5).z).toBeLessThan(Math.min(a.z, b.z) / 4);
  });
  it('can go straight in, with nowhere to cross', () => {
    const f = flight({ x: 5, y: 5, z: 1 }, { x: 5, y: 5, z: 9 }, 1440);
    expect(f.at(0.5).z).toBeCloseTo(3);
    expect(f.at(1).z).toBe(9);
  });
  it('never takes long', () => {
    expect(flightMs(0)).toBeGreaterThanOrEqual(400);
    expect(flightMs(1000)).toBeLessThanOrEqual(1200);
  });
});

describe('the keyboard', () => {
  const at: Spot[] = [{ key: 'today', x: -300, y: -40, r: 50 }, { key: 'money', x: 300, y: 60, r: 50 }, { key: 'inbox', x: 0, y: -280, r: 40 }, { key: 'you', x: -20, y: 290, r: 20 }];
  it('goes the way the arrow points, from the star or a body', () => {
    expect((['left', 'right', 'up', 'down'] as const).map((d) => towards(at, null, d))).toEqual(['today', 'money', 'inbox', 'you']);
    expect(towards(at, 'today', 'right')).not.toBe('today');
    expect(towards(at, 'money', 'right')).toBeNull();
  });
  it('reaches every body from every other', () => {
    const map = arrange(items(1440, () => 0.4), 1440, 900);
    const seen = new Set([map[0].key]);
    for (const p of seen) for (const d of ['left', 'right', 'up', 'down'] as const) { const n = towards(map, p, d); if (n) seen.add(n); }
    expect(seen.size).toBe(WORLDS.length);
  });
  it('goes round from the last to the first', () => {
    const row = acrossTheSky(at).map((s) => s.key);
    expect(row).toEqual(['today', 'you', 'inbox', 'money']);
    expect(neighbour(at, 'money', 1)).toBe('today');
    expect(neighbour(at, 'today', -1)).toBe('money');
    expect(neighbour([at[0]], 'today', 1)).toBeNull();
  });
});

describe('the dial and the ground', () => {
  it('has noon at the top and midnight at the foot', () => {
    expect(hourAngle(12)).toBe(0);
    expect(hourAngle(0)).toBe(-180);
    expect(dialArc(6, 12, 100)).toBe('M-100.00 -0.00 A100 100 0 0 1 0.00 -100.00');
    expect(dialArc(0, 24, 100)).not.toContain('NaN');
  });
  it('gives plain hex, which the terminal needs', () => {
    for (const w of WORLDS) for (const dark of [true, false]) for (const v of Object.values(groundTokens(w.key, dark))) expect(v).toMatch(/^#[0-9a-f]{6}$/);
  });
  it('keeps the quietest words and the warnings readable on every ground (4.5 to 1)', () => {
    const css = fs.readFileSync(new URL('../web/src/orbit.css', import.meta.url), 'utf8');
    // The light colours come first in the file, then the dark ones.
    const of = (name: string) => [...css.matchAll(new RegExp(`${name}: (#[0-9a-f]{6});`, 'g'))].map((m) => m[1]);
    const light = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    for (const name of ['--t3', '--wn']) {
      expect(of(name)).toHaveLength(2);
      for (const [i, dark] of [false, true].entries())
        for (const w of WORLDS) for (const [token, g] of Object.entries(groundTokens(w.key, dark))) if (token !== '--rz') expect(contrast(of(name)[i], g), `${name} on ${w.key} ${token} ${dark ? 'dark' : 'light'}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('what pulls a body in', () => {
  // Thu 12 Nov 2026, half past nine.
  const now = new Date(2026, 10, 12, 9, 30);
  const live: Live = { down: [], lost: false, watches: [] };
  const state = (p: Record<string, unknown> = {}) =>
    ({
      prefs: { ...DEFAULT_PREFS, hidden: [] }, google: { connected: true }, events: [], calendars: [], tasks: [], notes: [], photos: [], inbox: { emails: [], digests: {} },
      digest: { days: [] }, newsSummaries: true, health: [], bills: [], countdowns: [], smokes: [], smokeDays: {}, moods: {}, weights: {}, exerciseMuscles: {}, training: { workouts: [] },
      money: { entries: [], accounts: [], invoices: [], subs: [], goals: [], categories: [] }, learn: emptyLearn(), ...p,
    }) as unknown as AppState;

  it('has a pull and a line for every body, with nothing there at all', () => {
    const p = pulls(state(), now, live);
    for (const w of WORLDS) {
      expect(p[w.key].u, w.key).toBeGreaterThanOrEqual(0);
      expect(p[w.key].u, w.key).toBeLessThan(0.4);
      expect(p[w.key].line, w.key).toBeTruthy();
    }
  });
  it('calls you to Google when it’s signed out', () => expect(pulls(state({ google: { connected: true, signedOut: true } }), now, live).today).toMatchObject({ warn: true, line: 'Google signed out' }));
  it('brings the server in when something’s down, and closest when it can’t be reached', () => {
    const down = pulls(state(), now, { ...live, down: ['sonarr'] }).server;
    expect(down).toMatchObject({ warn: true });
    expect(tierOf(down.u)).toBe('near');
    expect(pulls(state(), now, { ...live, lost: true }).server.u).toBe(1);
  });
  it('brings Music in for a slot that’s freed up, but not one that’s passed', () => {
    const w = (date: string) => ({ id: 'w', date, freed: true }) as unknown as NacWatch;
    expect(tierOf(pulls(state(), now, { ...live, watches: [w('2026-11-20')] }).music.u)).toBe('near');
    expect(tierOf(pulls(state(), now, { ...live, watches: [w('2026-11-01')] }).music.u)).toBe('quiet');
  });
  it('lets a countdown drift in as its day comes', () => {
    const on = (date: string) => pulls(state({ countdowns: [{ id: 'c', title: 'Trip', date }] }), now, live).you;
    expect(on('2026-11-13').u).toBeGreaterThan(on('2026-11-20').u);
    expect(on('2026-11-20').u).toBeGreaterThan(on('2026-12-30').u);
    expect(on('2026-11-13').line).toBe('Trip tomorrow');
  });
  it('counts boxes left to tick in the Notepad', () => {
    expect(pulls(state({ notes: [{ id: 'n', name: 'Today', text: '[x] a\n[ ] b\n- [ ] c\n[ ]' }] }), now, live).notes.line).toBe('2 left to tick in Today');
  });
});
