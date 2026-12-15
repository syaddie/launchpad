// Cockpit's instruments (docs/cockpit-layout.md), without any drawing: where the sun is for the horizon, how far a
// needle turns, and what the round gauges and the warning lights read. components/cockpit/ draws them.
import { startOfDay } from '../../shared/dates';
import { dueGroup, fmtStudy, openWork, studyWeek, timerMinutes } from '../../shared/learn';
import { lastTrained, weeklyCounts } from '../../shared/training';
import type { AppState, ViewKey } from '../../shared/types';
import { SKY_AT } from './mission';
import { inboxBadge, niceMax, psiBand } from './util';

const RAD = Math.PI / 180;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The sun's height over the horizon in degrees (below it is negative), within about a tenth of a degree. */
export function sunElevation(t: Date, at = SKY_AT): number {
  // Days from noon on 1 January 2000, then the usual low-precision formulas for where the sun is.
  const n = t.getTime() / 86_400_000 - 10_957.5;
  const g = (357.528 + 0.9856003 * n) * RAD;
  const lon = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const tilt = 23.439 * RAD;
  const ra = Math.atan2(Math.cos(tilt) * Math.sin(lon), Math.cos(lon));
  const dec = Math.asin(Math.sin(tilt) * Math.sin(lon));
  const hour = (280.46061837 + 360.98564736629 * n + at.lon) * RAD - ra;
  return Math.asin(Math.sin(at.lat * RAD) * Math.sin(dec) + Math.cos(at.lat * RAD) * Math.cos(dec) * Math.cos(hour)) / RAD;
}

/** A dial's needle turns from 120° left of straight up to 120° right of it. */
export const SWEEP = 120;
export function dialAngle(v: number, max: number): number {
  return max > 0 && Number.isFinite(v) ? clamp((v / max) * 2 * SWEEP - SWEEP, -SWEEP, SWEEP) : -SWEEP;
}

/** A point on a dial of radius `r` round (60, 60), `deg` clockwise from straight up. */
export const onDial = (r: number, deg: number) => ({ x: 60 + r * Math.sin(deg * RAD), y: 60 - r * Math.cos(deg * RAD) });

/** An arc round a dial, between two needle angles. */
export function dialArc(r: number, from: number, to: number): string {
  const a = onDial(r, from);
  const b = onDial(r, to);
  return `M${a.x.toFixed(2)} ${a.y.toFixed(2)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

export type Tone = 'ok' | 'info' | 'caution' | 'warning';

export interface DialReading {
  key: string;
  /** The placard on the gauge. */
  name: string;
  value: number;
  max: number;
  /** The figure in its window, and the line under it. */
  text: string;
  sub: string;
  /** The coloured arcs round the scale. */
  bands: { from: number; to: number; tone: Tone }[];
  /** A bug on the scale: the goal or the limit. */
  mark?: number;
  tone: Tone;
  /** What a screen reader hears. */
  label: string;
  view?: ViewKey;
}

const days = (n: number) => (n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);

/** The round gauges on Home, from what's switched on and has something to show. `air` is null when there's no fresh reading. */
export function dialReadings(data: AppState, now: Date, smokes: number, air: { psi: number } | null): DialReading[] {
  const on = (v: ViewKey) => !data.prefs.hidden.includes(`view:${v}`);
  const out: DialReading[] = [];

  if (on('you')) {
    const limit = data.prefs.cigaretteLimit;
    const max = Math.max(limit ? Math.ceil(limit * 1.5) : 10, smokes);
    const over = limit > 0 && smokes > limit;
    out.push({
      key: 'cigs', name: 'Cigs', value: smokes, max, text: String(smokes), sub: limit ? `limit ${limit}` : 'today',
      bands: limit ? [{ from: 0, to: limit, tone: 'ok' }, { from: limit, to: max, tone: 'warning' }] : [],
      mark: limit || undefined,
      tone: over ? 'warning' : limit > 0 && smokes === limit ? 'caution' : 'ok',
      label: `Cigarettes today: ${smokes}${limit ? `, limit ${limit}` : ''}`, view: 'you',
    });
  }

  const courses = data.learn.courses.filter((c) => !c.archived);
  if (on('learn') && (courses.length || data.learn.sessions.length)) {
    const min = studyWeek(data.learn, now).reduce((s, d) => s + d.total, 0);
    const goal = courses.reduce((s, c) => s + c.goalMin, 0);
    const max = Math.max(1, niceMax(Math.max(goal * 1.25, min) / 60)) * 60;
    out.push({
      key: 'study', name: 'Study', value: min, max, text: (min / 60).toFixed(1), sub: goal ? `of ${fmtStudy(goal)}` : 'hours this week',
      bands: goal ? [{ from: goal, to: max, tone: 'ok' }] : [],
      mark: goal || undefined, tone: goal && min >= goal ? 'ok' : 'info',
      label: `Study this week: ${fmtStudy(min)}${goal ? ` of ${fmtStudy(goal)}` : ''}`, view: 'learn',
    });
  }

  if (on('training') && data.training.workouts.length) {
    const today = startOfDay(now);
    const weeks = weeklyCounts(data.training.workouts, today, 5).map((w) => w.count);
    const n = weeks[weeks.length - 1] ?? 0;
    const past = weeks.slice(0, -1);
    const usual = past.length ? Math.round(past.reduce((s, c) => s + c, 0) / past.length) : 0;
    const last = lastTrained(data.training.workouts, today);
    const max = Math.max(7, n);
    out.push({
      key: 'gym', name: 'Gym', value: n, max, text: String(n), sub: last ? (last.days > 1 ? `${last.days} days ago` : days(last.days)) : 'this week',
      bands: usual ? [{ from: usual, to: max, tone: 'ok' }] : [],
      mark: usual || undefined, tone: last && last.days >= 4 ? 'caution' : usual && n >= usual ? 'ok' : 'info',
      label: `Sessions this week: ${n}${usual ? `, usually ${usual}` : ''}${last ? `. Last one ${days(last.days)}` : ''}`, view: 'training',
    });
  }

  if (air) {
    const band = psiBand(air.psi);
    out.push({
      key: 'air', name: 'PSI', value: air.psi, max: Math.max(200, Math.min(400, air.psi)), text: String(air.psi), sub: band.name.toLowerCase(),
      bands: [{ from: 0, to: 50, tone: 'ok' }, { from: 50, to: 100, tone: 'caution' }, { from: 100, to: Math.max(200, Math.min(400, air.psi)), tone: 'warning' }],
      tone: band.bad ? 'warning' : band.index === 0 ? 'ok' : 'info', label: `Air quality: PSI ${air.psi}, ${band.name}`,
    });
  }
  return out;
}

export interface Lamp {
  key: string;
  name: string;
  /** Lit in this colour; null is dark, with nothing to say. */
  tone: Tone | null;
  /** The figure beside the name when lit. */
  count?: string;
  label: string;
  view: ViewKey;
}

/** The warning panel: dark while all's well, a light for each thing that wants you, each opening what it's about. */
export function lampStates(data: AppState, now: Date): Lamp[] {
  const on = (v: ViewKey) => !data.prefs.hidden.includes(`view:${v}`);
  const s = (n: number) => (n === 1 ? '' : 's');
  const out: Lamp[] = [];
  if (on('learn')) {
    const groups = openWork(data.learn).map((a) => dueGroup(a, startOfDay(now)));
    const late = groups.filter((g) => g === 'Overdue').length;
    const due = groups.filter((g) => g === 'Today').length;
    out.push({ key: 'due', name: late ? 'Overdue' : 'Due', tone: late ? 'warning' : due ? 'caution' : null, count: late || due ? String(late || due) : undefined, label: late ? `${late} piece${s(late)} of work overdue` : due ? `${due} piece${s(due)} of work due today` : 'Nothing due today', view: 'learn' });
  }
  if (on('inbox')) {
    const n = inboxBadge(data);
    out.push({ key: 'inbox', name: 'Inbox', tone: n ? 'caution' : null, count: n ? String(n) : undefined, label: n ? `${n} email${s(n)} need${n === 1 ? 's' : ''} you` : 'No email needs you', view: 'inbox' });
  }
  if (on('money')) {
    const n = data.bills?.length ?? 0;
    out.push({ key: 'bills', name: 'Bills', tone: n ? 'caution' : null, count: n ? String(n) : undefined, label: n ? `${n} bill${s(n)} to check` : 'No bills to check', view: 'money' });
  }
  if (on('learn')) {
    const t = data.learn.timer;
    out.push({ key: 'timer', name: 'Timer', tone: t ? 'ok' : null, count: t ? fmtStudy(timerMinutes(t, now)) : undefined, label: t ? 'Study timer running' : 'Study timer off', view: 'learn' });
  }
  if (on('server')) {
    // A source that can't sync is the top bar's (its row of lights); this is the database, the copies and the disk.
    const n = (data.health ?? []).filter((w) => !(w.key in data.sync)).length;
    out.push({ key: 'server', name: 'Server', tone: n ? 'warning' : null, count: n ? String(n) : undefined, label: n ? `${n} server warning${s(n)}` : 'The server is well', view: 'server' });
  }
  return out;
}
