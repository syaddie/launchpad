// What pulls each of the Orbit map's bodies in: how much it needs you right now (0 to 1), and one line saying why. The
// nearer to 1, the closer, bigger and brighter it is on the map (orbit.ts). Only what the page already knows goes in, so
// the map never asks the server for more than the views do; `live` is what it reads while it's open.
//
// The scale, so the areas can be compared: 0.7 and up needs you today, 0.4 and up is coming, below that can wait.

import { dayDiff, parseYmd, startOfDay, ymd, addDays } from '../../shared/dates';
import { fmtStudy, openWork, timerMinutes } from '../../shared/learn';
import { calcMonths, fmtMoney, invoiceRows, lowestAhead, monthKeys, toReview } from '../../shared/money';
import { fmtNacDay } from '../../shared/nac';
import { countdownNext, countdownPhrase, smokesOn, sortCountdowns } from '../../shared/trackers';
import { lastTrained, workoutLabel } from '../../shared/training';
import type { AppState, NacWatch } from '../../shared/types';
import { todayAgenda } from './components/Today';
import { powerText } from './mission';
import type { Place } from './orbit';
import { fmtDay, hm, inboxBadge, inMinutes } from './util';

export interface Pull {
  /** How much it needs you, 0 to 1. */
  u: number;
  /** Why, in a few words. */
  line: string;
  /** Something's late or broken, not only close. */
  warn?: boolean;
}

/** What the map reads from the server while it's open, beyond the app's own state. */
export interface Live {
  /** Containers that are down (mission.ts, powerDown). */
  down: string[];
  /** The server can't be reached. */
  lost: boolean;
  /** Busking slots being watched for a cancellation. */
  watches: NacWatch[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Straight from `a` at `x0` to `b` at `x1`, flat outside. */
const ramp = (x: number, x0: number, x1: number, a: number, b: number) => a + (b - a) * clamp((x - x0) / (x1 - x0), 0, 1);
const n = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;
/** "today", "tomorrow", "in 4 days". */
const inDays = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);

function calendar(data: AppState, now: Date): Pull {
  if (data.google.signedOut) return { u: 0.72, line: 'Google signed out', warn: true };
  if (!data.google.connected) return { u: 0.5, line: 'Connect Google to see your day' };
  if (!data.prefs.sources.calendar) return { u: 0.04, line: 'Switched off' };
  const { cur, next, timed } = todayAgenda(data, now);
  const mins = next ? Math.max(1, Math.round((next.s.getTime() - now.getTime()) / 60_000)) : Infinity;
  if (next && (!cur || mins <= 15)) return { u: mins <= 60 ? ramp(mins, 10, 60, 1, 0.86) : ramp(mins, 60, 300, 0.86, 0.5), line: `${next.title} ${inMinutes(mins)}` };
  if (cur) return { u: 0.82, line: `${cur.title} now, until ${hm(cur.e)}` };
  const tomorrow = addDays(startOfDay(now), 1);
  const first = timed.filter((e) => e.s >= tomorrow && e.s < addDays(tomorrow, 1)).sort((a, b) => a.s.getTime() - b.s.getTime())[0];
  return first ? { u: 0.24, line: `Tomorrow ${hm(first.s)}: ${first.title}` } : { u: 0.12, line: 'Nothing else today' };
}

/** Boxes not ticked yet, however the line is indented or bulleted. */
const openBoxes = (text: string) => (text.match(/^\s*(?:[-*]\s+)?\[ \]\s*\S/gm) ?? []).length;

function notepad(data: AppState): Pull {
  const todo = data.notes.map((x) => ({ name: x.name, left: openBoxes(x.text) })).filter((x) => x.left);
  const left = todo.reduce((t, x) => t + x.left, 0);
  if (left) return { u: clamp(0.3 + left * 0.04, 0.3, 0.55), line: todo.length === 1 ? `${left} left to tick in ${todo[0].name}` : `${left} left to tick` };
  return { u: 0.08, line: n(data.notes.length, 'notepad') };
}

function inbox(data: AppState): Pull {
  if (!data.google.connected) return { u: 0.05, line: 'Needs Google' };
  if (!data.prefs.sources.gmail) return { u: 0.03, line: 'Switched off' };
  const count = inboxBadge(data);
  if (count) {
    const unread = new Set(data.inbox.emails.filter((e) => e.unread && !e.archived).map((e) => e.id));
    const first = (data.inbox.digests['2d']?.items ?? []).find((i) => i.kind === 'action' && i.emails.some((id) => unread.has(id)));
    return { u: clamp(0.62 + count * 0.08, 0, 0.9), line: first ? first.headline + (count > 1 ? `, and ${count - 1} more` : '') : `${count} to deal with` };
  }
  const unread = data.inbox.emails.filter((e) => e.unread && !e.archived).length;
  return unread ? { u: 0.2, line: `${unread} unread, nothing to do` } : { u: 0.06, line: 'All read' };
}

function digest(data: AppState, now: Date): Pull {
  if (!data.newsSummaries || !data.prefs.digestSubjects.length) return { u: 0.02, line: 'No lessons set up' };
  const today = data.digest.days.find((d) => d.date === ymd(now));
  const left = today?.cards.filter((c) => c.check && c.checked < 0).length ?? 0;
  if (left) return { u: 0.24 + Math.min(0.14, left * 0.04), line: `${n(left, 'lesson')} today` };
  return today ? { u: 0.06, line: 'Done for today' } : { u: 0.14, line: 'Today’s aren’t in yet' };
}

function server(data: AppState, live: Live): Pull {
  if (live.lost) return { u: 1, line: 'Can’t reach it', warn: true };
  if (live.down.length) return { u: clamp(0.86 + live.down.length * 0.04, 0, 1), line: powerText(live.down, 34), warn: true };
  // A source that can't sync is the server's to show, unless it's Google's (that's the calendar's).
  const bad = data.health?.[0];
  if (bad) return { u: 0.66, line: `${bad.name}: ${bad.text}`, warn: true };
  return { u: 0.1, line: 'All running' };
}

function review(now: Date): Pull {
  const d = now.getDay();
  if ((d === 0 && now.getHours() >= 17) || d === 1) return { u: 0.46, line: 'Your week is ready to look over' };
  return { u: 0.04, line: 'Your week so far' };
}

function money(data: AppState, now: Date): Pull {
  const m = { ...data.money, subs: data.money.subs ?? [], goals: data.money.goals ?? [] };
  const today = ymd(now);
  const late = invoiceRows(m, today).filter((r) => !r.paidOn && r.daysLeft < 0).sort((a, b) => a.daysLeft - b.daysLeft);
  if (late.length) return { u: clamp(0.72 + late.length * 0.04, 0, 0.88), line: late.length === 1 ? `${late[0].inv.num} is ${n(-late[0].daysLeft, 'day')} late` : `${late.length} invoices are late`, warn: true };
  if (m.entries.length) {
    const low = lowestAhead(calcMonths(m, monthKeys(m, today)), today);
    if (low && low.balance < 0) return { u: 0.8, line: `Goes below zero on ${fmtDay(parseYmd(low.date))}`, warn: true };
  }
  const bill = (data.bills ?? []).filter((b) => b.status === 'due' && !b.noDate).map((b) => ({ b, d: dayDiff(startOfDay(now), parseYmd(b.date)) })).filter((x) => x.d >= 0 && x.d <= 7).sort((x, y) => x.d - y.d)[0];
  if (bill) return { u: ramp(bill.d, 0, 7, 0.76, 0.44), line: `${bill.b.payee}, due ${inDays(bill.d)}` };
  const check = toReview(m, today).length;
  if (check) return { u: 0.44, line: `${n(check, 'entry', 'entries')} to check off` };
  const soon = m.entries.find((e) => e.planned && e.kind === 'out' && e.date >= today && dayDiff(startOfDay(now), parseYmd(e.date)) <= 2);
  if (soon) return { u: 0.34, line: `${soon.note || soon.category || 'Money out'}, ${fmtMoney(soon.amount)} ${inDays(dayDiff(startOfDay(now), parseYmd(soon.date)))}` };
  return { u: 0.12, line: 'Nothing due' };
}

function training(data: AppState, now: Date): Pull {
  const last = lastTrained(data.training.workouts, startOfDay(now));
  if (!last) return { u: 0.05, line: 'No sessions yet' };
  const what = workoutLabel(last.workout, data.exerciseMuscles);
  if (last.days <= 0) return { u: 0.07, line: `${what} done today` };
  if (last.days === 1) return { u: 0.18, line: `${what} yesterday` };
  // The same four days after which the top bar's button turns orange.
  return { u: last.days < 4 ? ramp(last.days, 2, 3, 0.32, 0.46) : ramp(last.days, 4, 9, 0.7, 0.8), line: `${last.days} days since ${what}`, warn: last.days >= 4 };
}

function you(data: AppState, now: Date, smokesHidden: boolean): Pull {
  const today = startOfDay(now);
  const limit = data.prefs.cigaretteLimit;
  const smoked = smokesOn(data.smokes, now).length;
  if (!smokesHidden && limit && smoked > limit) return { u: 0.6, line: `${smoked} cigarettes, over your ${limit}`, warn: true };
  const next = sortCountdowns(data.countdowns, today).map((c) => ({ c, days: countdownNext(c, today).days })).find((x) => x.days >= 0);
  if (next && next.days <= 3) return { u: ramp(next.days, 0, 3, 0.78, 0.56), line: `${next.c.title} ${inDays(next.days)}` };
  if (now.getHours() >= 20 && !data.moods[ymd(now)]) return { u: 0.42, line: 'How was today?' };
  return next ? { u: ramp(next.days, 4, 30, 0.36, 0.12), line: `${next.c.title}, ${countdownPhrase(next.days)}` } : { u: 0.08, line: data.moods[ymd(now)] ? 'Mood logged' : 'No mood logged yet' };
}

function learn(data: AppState, now: Date): Pull {
  const t = data.learn.timer;
  if (t) {
    const course = data.learn.courses.find((c) => c.id === t.courseId)?.name;
    return { u: 0.86, line: `Studying${course ? ` ${course}` : ''}, ${fmtStudy(timerMinutes(t, now))}` };
  }
  const today = startOfDay(now);
  const work = openWork(data.learn).filter((a) => a.due).map((a) => ({ a, d: dayDiff(today, parseYmd(a.due)) }));
  const late = work.filter((x) => x.d < 0);
  if (late.length) return { u: clamp(0.8 + late.length * 0.03, 0, 0.92), line: late.length === 1 ? `${late[0].a.title} is overdue` : `${late.length} pieces overdue`, warn: true };
  const next = work[0];
  if (!next) return { u: 0.08, line: data.learn.courses.some((c) => !c.archived) ? 'Nothing due' : 'No courses yet' };
  return { u: next.d <= 1 ? ramp(next.d, 0, 1, 0.86, 0.74) : ramp(next.d, 2, 14, 0.62, 0.16), line: `${next.a.title}, due ${inDays(next.d)}` };
}

function music(live: Live, now: Date): Pull {
  const today = ymd(now);
  const ahead = live.watches.filter((w) => w.date >= today);
  const freed = ahead.filter((w) => w.freed);
  if (freed.length) return { u: 0.92, line: freed.length === 1 ? `A slot freed up on ${fmtNacDay(freed[0].date)}` : `${freed.length} slots freed up` };
  return ahead.length ? { u: 0.26, line: `Watching ${n(ahead.length, 'slot')}` } : { u: 0.14, line: 'Busking slots' };
}

/** Every body's pull at `now`. */
export function pulls(data: AppState, now: Date, live: Live): Record<Place, Pull> {
  return {
    today: calendar(data, now),
    notes: notepad(data),
    inbox: inbox(data),
    digest: digest(data, now),
    server: server(data, live),
    review: review(now),
    money: money(data, now),
    photos: { u: 0.02, line: data.photos.length ? n(data.photos.length, 'photo') : 'None added yet' },
    training: training(data, now),
    you: you(data, now, data.prefs.hidden.includes('top:cig')),
    learn: learn(data, now),
    music: music(live, now),
  };
}
