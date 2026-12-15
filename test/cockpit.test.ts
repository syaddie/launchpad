import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS } from '../shared/defaults';
import type { AppState, Assessment } from '../shared/types';
import { clamp, dialAngle, dialArc, dialReadings, lampStates, onDial, sunElevation, SWEEP } from '../web/src/cockpit';
import { areaName, defaultColumns, gridLayout } from '../web/src/layout';
import { sunTimes } from '../web/src/mission';

const now = new Date(2026, 11, 15, 14, 30);

describe('the horizon', () => {
  it('has the sun on the horizon as it rises and sets', () => {
    const { rise, set } = sunTimes(now);
    // Sunrise is the top of the disc, bent up by the air: its middle is 0.8° under.
    expect(Math.abs(sunElevation(rise) + 0.83)).toBeLessThan(0.6);
    expect(Math.abs(sunElevation(set) + 0.83)).toBeLessThan(0.6);
  });
  it('is high at noon, highest near the equinox, and well under at midnight', () => {
    const noon = (month: number, day: number) => sunElevation(new Date(Date.UTC(2026, month, day, 5, 5)));
    expect(noon(11, 21)).toBeGreaterThan(64);
    expect(noon(11, 21)).toBeLessThan(67);
    expect(noon(2, 21)).toBeGreaterThan(87);
    expect(sunElevation(new Date(Date.UTC(2026, 11, 21, 17, 5)))).toBeLessThan(-60);
  });
});

describe('the dials', () => {
  it('turns a needle from one stop to the other, and never past either', () => {
    expect(dialAngle(0, 8)).toBe(-SWEEP);
    expect(dialAngle(4, 8)).toBe(0);
    expect(dialAngle(8, 8)).toBe(SWEEP);
    expect(dialAngle(99, 8)).toBe(SWEEP);
    expect(dialAngle(-3, 8)).toBe(-SWEEP);
    expect(dialAngle(3, 0)).toBe(-SWEEP);
    expect(dialAngle(NaN, 8)).toBe(-SWEEP);
  });
  it('draws the long way round only for more than half a circle', () => {
    expect(dialArc(48, -120, 120)).toContain('A48 48 0 1 1');
    expect(dialArc(48, -120, 0)).toContain('A48 48 0 0 1');
    expect(onDial(10, 0)).toEqual({ x: 60, y: 50 });
    expect(clamp(5, 0, 3)).toBe(3);
  });
});

const work = (id: string, due: string): Assessment => ({ id, courseId: 'c', title: id, kind: 'Essay' as never, weight: 10, due, time: '', status: 'todo' as never, score: null });
/** Just what the instruments read. */
const state = (over: Record<string, unknown> = {}) =>
  ({
    prefs: { ...DEFAULT_PREFS, hidden: [], cigaretteLimit: 8 },
    learn: { courses: [], assessments: [], sessions: [], side: [], timer: null, calendarId: '' },
    training: { workouts: [], source: '', importedAt: null },
    inbox: { emails: [], digests: {} },
    bills: [], health: [], sync: {},
    ...over,
  }) as unknown as AppState;
const course = { id: 'c', code: 'C1', name: 'Course', goalMin: 120, archived: false };
const learn = (over: Record<string, unknown>) => ({ ...state().learn, courses: [course], ...over });

describe('what the dials read', () => {
  it('shows only the cigarettes when there is nothing else yet', () => {
    expect(dialReadings(state(), now, 0, null).map((d) => d.key)).toEqual(['cigs']);
  });
  it('goes green, amber at the limit and red over it, with the needle always on the scale', () => {
    const at = (n: number) => dialReadings(state(), now, n, null)[0];
    expect(at(3).tone).toBe('ok');
    expect(at(8).tone).toBe('caution');
    expect(at(9).tone).toBe('warning');
    expect(at(30).max).toBe(30);
  });
  it('has no band or bug without a limit', () => {
    const d = dialReadings(state({ prefs: { ...state().prefs, cigaretteLimit: 0 } }), now, 4, null)[0];
    expect(d).toMatchObject({ bands: [], tone: 'ok', sub: 'today' });
    expect(d.mark).toBeUndefined();
  });
  it('leaves out a view that is hidden', () => {
    const s = state({ learn: learn({}), prefs: { ...state().prefs, hidden: ['view:you'] } });
    expect(dialReadings(s, now, 2, null).map((d) => d.key)).toEqual(['study']);
  });
  it('reads the air, clean to hazardous, without running off the scale', () => {
    const air = (psi: number) => dialReadings(state(), now, 0, { psi }).find((d) => d.key === 'air')!;
    expect(air(37).tone).toBe('ok');
    expect(air(150).tone).toBe('warning');
    expect(air(243).max).toBe(243);
    expect(dialAngle(air(500).value, air(500).max)).toBe(SWEEP);
  });
});

describe('the warning lights', () => {
  const tones = (s: AppState) => Object.fromEntries(lampStates(s, now).map((l) => [l.key, l.tone]));
  it('is dark when all is well', () => {
    expect(tones(state())).toEqual({ due: null, inbox: null, bills: null, timer: null, server: null });
  });
  it('is amber for work due today and red once it is late, counting only the late', () => {
    expect(tones(state({ learn: learn({ assessments: [work('a', '2026-12-15')] }) })).due).toBe('caution');
    const due = lampStates(state({ learn: learn({ assessments: [work('a', '2026-12-15'), work('b', '2026-12-14')] }) }), now)[0];
    expect(due).toMatchObject({ name: 'Overdue', tone: 'warning', count: '1' });
  });
  it('lights Server for the server, not for a sync the top bar already shows', () => {
    expect(tones(state({ health: [{ key: 'gmail' }], sync: { gmail: {} } })).server).toBe(null);
    expect(tones(state({ health: [{ key: 'db' }], sync: { gmail: {} } })).server).toBe('warning');
  });
  it('has no light for a hidden view', () => {
    const hidden = ['view:learn', 'view:inbox', 'view:money', 'view:server'];
    expect(lampStates(state({ prefs: { ...state().prefs, hidden } }), now)).toEqual([]);
  });
});

describe('Cockpit’s home', () => {
  it('has the instruments first, then Today, then the Notepad over the photo', () => {
    expect(defaultColumns('cockpit')).toEqual([['hero'], ['today'], ['notes', 'photo']]);
    expect(areaName('hero', 'cockpit')).toBe('Instruments');
    expect(areaName('hero', 'vista')).not.toBe('Instruments');
  });
  it('closes up around a panel that is off', () => {
    const g = gridLayout('desktop', new Set(['hero', 'today'] as const), 'cockpit');
    expect(g.areas).toContain('hero');
    expect(g.areas).not.toContain('notes');
  });
});
