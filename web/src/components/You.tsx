import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { DOW, MON, addDays, dayDiff, parseYmd, startOfDay, ymd } from '../../../shared/dates';
import { fmtMoney } from '../../../shared/money';
import {
  MAX_JOURNAL, MOOD_WORDS, cigPrice, countdownNext, countdownPhrase, countdownProgress, dailyCounts, fmtDuration,
  longestGapMs, moodMonth, moodYear, savedUnderLimit, searchJournal, smokeCountMap, smokeSpend, smokesOn, sortCountdowns,
} from '../../../shared/trackers';
import type { AppState, Countdown, DesignKey, Mood, Prefs } from '../../../shared/types';
import { localGet, localSet } from '../api';
import { fmtDay, hm, newId } from '../util';
import { addedOne, liftoffs, periodStep } from '../motion';
import { daysText, elapsedText } from '../mission';
import { menuProps } from './ContextMenu';
import { NoteLines, toggleLine } from './Notes';
import { Glyphs, Readout, usePageVisible, usePeriodScan, useSettled } from './Motion';
import { EmptyArt } from './mission/EmptyArt';

interface Props {
  data: AppState;
  now: Date;
  /** The layout in use: Mission ticks the time since the last cigarette and lifts a countdown off on its day. */
  design: DesignKey;
  /** Bumped by ⌘K › Add a countdown to open the form. */
  addSignal: number;
  onCountdowns: (list: Countdown[]) => void;
  onLogSmoke: () => void;
  onUndoSmoke: (at: string) => void;
  onMood: (date: string, mood: Mood | null) => void;
  onOpenSettings: () => void;
}

/** The "You" view: countdowns, the cigarette log and what it costs, a daily mood and journal, and the year in pixels. */
export function You({ data, now, design, addSignal, onCountdowns, onLogSmoke, onUndoSmoke, onMood, onOpenSettings }: Props) {
  const counts = useMemo(() => smokeCountMap(data.smokes, data.smokeDays), [data.smokes, data.smokeDays]);
  // Cockpit shares Mission's counters (mission.css, YOU).
  const mission = design === 'mission' || design === 'cockpit';
  // The day open in the mood panel: today unless an earlier one was picked in its calendar or the year.
  const [picked, setPicked] = useState<string | null>(null);
  const moodRef = useRef<HTMLElement>(null);
  const openDay = (date: string) => {
    setPicked(date === ymd(now) ? null : date);
    moodRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  // A mood just picked lights its day, in the month and in the year (Mission, mission.css YOU).
  const [lit, setLit] = useState<Lit | null>(null);
  useEffect(() => {
    if (!lit) return;
    const t = window.setTimeout(() => setLit(null), LIT_MS);
    return () => window.clearTimeout(t);
  }, [lit]);
  const light = (date: string) => setLit((l) => ({ date, n: (l?.n ?? 0) + 1 }));
  return (
    <main className="you">
      {/* What's logged every day first, side by side; then what's coming up beside the year so far. */}
      <div className="you-row">
        <Cigarettes smokes={data.smokes} counts={counts} prefs={data.prefs} now={now} mission={mission} onLog={onLogSmoke} onUndo={onUndoSmoke} onOpenSettings={onOpenSettings} />
        <MoodPanel ref={moodRef} moods={data.moods} now={now} picked={picked} lit={lit} onPick={setPicked} onMood={onMood} onPicked={light} />
      </div>
      <div className="you-row">
        <Countdowns list={data.countdowns} now={now} mission={mission} addSignal={addSignal} onChange={onCountdowns} />
        <YearPixels moods={data.moods} now={now} selected={picked ?? ymd(now)} lit={lit} onOpen={openDay} />
      </div>
    </main>
  );
}

/** A day whose mood was just picked; `n` counts them, so the same day picked again lights afresh. */
type Lit = { date: string; n: number };
/** How long a picked day is marked: past the end of its light. */
const LIT_MS = 1800;

/** A day's light as its mood is picked: a fresh one each time (keyed by `n`), so it starts over. Mission only. */
const Flare = ({ lit, day }: { lit: Lit | null; day: string }) => (lit?.date === day ? <i key={lit.n} className="lp-flare" aria-hidden="true" /> : null);

// ---------- countdowns ----------

type Draft = { id: string | null; title: string; date: string; yearly: boolean };

/** How long a countdown lifting off is marked: past the end of its liftoff (mission.css, YOU). */
const LIFTOFF_MS = 3600;
/** How much later each further countdown due the same day goes. */
const LIFTOFF_EACH = 600;

/**
 * The countdowns due today that lift off now: each once a day, remembered on this device across reloads (liftoffs in
 * motion.ts), and only where it can be seen: in Mission, with the page in view and a card that's due on the screen (on
 * a phone the panel is far down, so it waits until you get there). `panel` is the countdowns' panel.
 */
function useLiftoffs(panel: React.RefObject<HTMLElement | null>, due: string[], today: string, on: boolean): ReadonlySet<string> {
  const visible = usePageVisible();
  const sig = `${today}|${due.join(',')}`;
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const cards = panel.current?.querySelectorAll('.cd-card.due');
    if (!on || seen || !cards?.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((list) => list.some((e) => e.intersectionRatio >= 0.6) && setSeen(true), { threshold: [0.6, 1] });
    cards.forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, [panel, sig, on, seen]);
  const [state, setState] = useState(() => ({ sig: null as string | null, record: null as string | null, lifting: new Set<string>() as ReadonlySet<string> }));
  if (on && visible && seen && state.sig !== sig) {
    const next = liftoffs(due, localGet('liftoffs'), today);
    setState({ sig, record: next.record, lifting: next.lift.length ? new Set([...state.lifting, ...next.lift]) : state.lifting });
  }
  useEffect(() => {
    if (state.record !== null) localSet('liftoffs', state.record);
  }, [state.record]);
  useEffect(() => {
    if (!state.lifting.size) return;
    const t = window.setTimeout(() => setState((s) => ({ ...s, lifting: new Set() })), LIFTOFF_MS + (state.lifting.size - 1) * LIFTOFF_EACH);
    return () => window.clearTimeout(t);
  }, [state.lifting]);
  return state.lifting;
}

function Countdowns({ list, now, mission, addSignal, onChange }: { list: Countdown[]; now: Date; mission: boolean; addSignal: number; onChange: (l: Countdown[]) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const today = startOfDay(now);
  const blank = (): Draft => ({ id: null, title: '', date: ymd(addDays(startOfDay(new Date()), 7)), yearly: false });
  useEffect(() => {
    if (addSignal) setDraft(blank());
  }, [addSignal]);
  const sorted = sortCountdowns(list, today);
  const panel = useRef<HTMLElement>(null);
  const lifting = useLiftoffs(
    panel,
    sorted.filter((c) => countdownNext(c, today).days === 0).map((c) => c.id),
    ymd(today),
    mission,
  );
  // Mission counts the nearest one still to come down in the launch clock's dot-matrix face (mission.css, YOU).
  const counting = sorted.find((c) => countdownNext(c, today).days >= 1)?.id;
  const edit = (c: Countdown) => setDraft({ id: c.id, title: c.title, date: c.date, yearly: c.yearly });
  const remove = (c: Countdown) => {
    onChange(list.filter((x) => x.id !== c.id));
    setDraft(null);
  };

  const save = () => {
    if (!draft || !draft.title.trim() || !draft.date) return;
    const item = { title: draft.title.trim(), date: draft.date, yearly: draft.yearly };
    onChange(
      draft.id
        ? list.map((c) => (c.id === draft.id ? { ...c, ...item } : c))
        : [...list, { id: newId('c'), createdAt: new Date().toISOString(), ...item }],
    );
    setDraft(null);
  };

  return (
    <section ref={panel} className="panel you-panel cds" aria-label="Countdowns">
      <div className="panel-head">
        <h2 className="panel-title">Countdowns</h2>
        <button className="btn btn-ghost btn-small" onClick={() => setDraft(blank())}>
          <i className="ph-duotone ph-plus" />
          Add countdown
        </button>
      </div>
      <div className="cd-grid">
        {draft && !draft.id && <CountdownForm draft={draft} onDraft={setDraft} onSave={save} onCancel={() => setDraft(null)} />}
        {sorted.map((c, i) => {
          if (draft?.id === c.id) {
            return (
              <CountdownForm
                key={c.id}
                draft={draft}
                onDraft={setDraft}
                onSave={save}
                onCancel={() => setDraft(null)}
                onDelete={() => remove(c)}
              />
            );
          }
          const next = countdownNext(c, today);
          const first = i === 0 && next.days >= 0;
          const face = mission && c.id === counting ? daysText(next.days) : null;
          const lift = lifting.has(c.id);
          return (
            <button
              key={c.id}
              className={'cd-card' + (first ? ' first' : '') + (next.days === 0 ? ' due' : '') + (next.days < 0 ? ' past' : '')}
              title="Edit"
              data-liftoff={lift ? '' : undefined}
              style={lift ? ({ '--i': [...lifting].indexOf(c.id) } as CSSProperties) : undefined}
              onClick={() => edit(c)}
              {...menuProps(
                () => [
                  { label: 'Edit', icon: 'ph-pencil-simple', onSelect: () => edit(c) },
                  'sep',
                  { label: 'Delete', icon: 'ph-trash', danger: true, confirm: `Delete the countdown “${c.title}”?`, onSelect: () => remove(c) },
                ],
                c.title,
              )}
            >
              <span className="cd-top">
                <span className="cd-title">{c.title}</span>
                <span className="meta">{fmtDay(next.date)}</span>
              </span>
              <span className="cd-num">
                {face ? (
                  <>
                    <span className="ms-matrix cd-met" data-ghost={face.replace(/\d/g, '8')} aria-hidden="true">
                      {[...face].map((ch, k) => (
                        <span key={`${k}${ch}`} className="ms-cell">
                          {ch}
                        </span>
                      ))}
                    </span>
                    <span className="cd-unit">
                      <span className="lp-sr">In {next.days} </span>
                      {next.days === 1 ? 'day' : 'days'}
                    </span>
                  </>
                ) : next.days > 1 ? (
                  <>
                    <span className="serif tnum">
                      <Readout text={String(next.days)} id="countdown-next" />
                    </span>
                    <span className="cd-unit">days</span>
                  </>
                ) : (
                  <span className="serif cd-word">{countdownPhrase(next.days)[0].toUpperCase() + countdownPhrase(next.days).slice(1)}</span>
                )}
                {c.yearly && <span className="chip chip-neutral" style={{ marginLeft: 'auto' }}>Every year</span>}
              </span>
              <span className="cd-bar">
                <span style={{ width: `${Math.round(countdownProgress(c, today) * 100)}%` }} />
              </span>
            </button>
          );
        })}
        {!list.length && !draft && (
          <div className="empty" style={{ padding: 0 }}>
            <EmptyArt kind="clear" />
            <p>Count down to trips, birthdays and deadlines. The nearest one also shows under the greeting.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function CountdownForm({ draft, onDraft, onSave, onCancel, onDelete }: {
  draft: Draft;
  onDraft: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  return (
    <form
      className="cd-card cd-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onCancel())}
    >
      <input className="input sm" autoFocus placeholder="What’s coming up?" aria-label="Countdown name" value={draft.title} onChange={(e) => onDraft({ ...draft, title: e.target.value })} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input className="input sm" type="date" aria-label="Date" value={draft.date} onChange={(e) => onDraft({ ...draft, date: e.target.value })} style={{ flex: 1, minWidth: 130 }} />
        <label className="cd-yearly">
          <input type="checkbox" checked={draft.yearly} onChange={(e) => onDraft({ ...draft, yearly: e.target.checked })} />
          Every year
        </label>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button type="submit" className="btn btn-primary btn-small" disabled={!draft.title.trim() || !draft.date}>
          Save
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
          Cancel
        </button>
        {onDelete && (
          <button type="button" className="btn btn-ghost btn-small" style={{ marginLeft: 'auto', color: 'var(--wn)' }} onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
    </form>
  );
}

// ---------- cigarettes ----------

const UNDO_FOR = 10 * 60_000;
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** How long a cigarette just logged is marked: past the end of the longest way a design brings it in. */
const LOGGED_MS = 2400;

/**
 * The cigarettes just logged today, for a moment: where each is among today's, in time (addedOne: one added at a time,
 * not a restore or a sync of many), and how many there were today before the latest, which today's bar rises from.
 * `rises` counts them for as long as the panel is open, so each one rises afresh; while it's above 0, today's bar no
 * longer plays the opening's sweep. Only when today's count goes up by one: the server answers a log with its own time
 * for it, which replaces the page's and isn't another. Worked out while rendering, so a new dot is marked from the
 * first frame it's drawn in, and not in the panel's first frames (useSettled): those were there.
 */
function useLogged(smokes: string[], now: Date): { drops: readonly number[]; from: number; rises: number } {
  const settled = useSettled();
  const [before, setBefore] = useState(smokes);
  const [state, setState] = useState({ drops: [] as readonly number[], from: 0, rises: 0 });
  if (smokes !== before) {
    setBefore(smokes);
    const was = smokesOn(before, now);
    const at = settled && smokesOn(smokes, now).length === was.length + 1 ? addedOne(before, smokes) : null;
    if (at && smokesOn([at], now).length) {
      const place = was.filter((d) => d.getTime() < Date.parse(at)).length;
      // Two close together: the first is still coming down, so it stays marked.
      setState({ drops: [...state.drops.map((i) => (i >= place ? i + 1 : i)), place], from: was.length, rises: state.rises + 1 });
    }
  }
  useEffect(() => {
    if (!state.drops.length) return;
    const t = window.setTimeout(() => setState((s) => ({ ...s, drops: [] })), LOGGED_MS);
    return () => window.clearTimeout(t);
  }, [state.drops]);
  return state;
}

/**
 * Mission: how long since the last one as mission elapsed time ("T+02:13:45") in the launch clock's dot-matrix face,
 * so the streak is alive. It steps once a second, on the second of the gap, and only while the page is in view; a
 * digit that changed relights (its key is its place and value), the others aren't touched.
 */
function SinceLast({ at }: { at: number }) {
  const visible = usePageVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    let t = 0;
    const tick = () => {
      const n = Date.now();
      setNow(n);
      const into = (((n - at) % 1000) + 1000) % 1000;
      t = window.setTimeout(tick, 1000 - into + 4);
    };
    tick();
    return () => window.clearTimeout(t);
  }, [visible, at]);
  const text = elapsedText(now - at);
  return (
    <span className="ms-matrix cig-met" data-ghost={text.replace(/\d/g, '8')} aria-hidden="true">
      {[...text].map((ch, i) => (
        <span key={`${i}${ch}`} className="ms-cell">
          {ch}
        </span>
      ))}
    </span>
  );
}

function Cigarettes({ smokes, counts, prefs, now, mission, onLog, onUndo, onOpenSettings }: {
  smokes: string[];
  counts: Map<string, number>;
  prefs: Prefs;
  now: Date;
  mission: boolean;
  onLog: () => void;
  onUndo: (at: string) => void;
  onOpenSettings: () => void;
}) {
  const limit = prefs.cigaretteLimit;
  const today = startOfDay(now);
  const todays = smokesOn(smokes, now).sort((a, b) => a.getTime() - b.getTime());
  const count = todays.length;
  const last = smokes[smokes.length - 1];
  const lastAt = last ? new Date(last) : null;
  const logged = useLogged(smokes, now);
  const dropping = new Set(logged.drops);
  const canUndo = !!lastAt && now.getTime() - lastAt.getTime() < UNDO_FOR;
  const days = dailyCounts(smokes, today, 14);
  const week = days.slice(7).reduce((a, d) => a + d.count, 0);
  const before = days.slice(0, 7).reduce((a, d) => a + d.count, 0);
  const gap = longestGapMs(smokes, now);
  const top = Math.max(4, limit, ...days.map((d) => d.count)) * 1.15;
  const over = limit > 0 && count > limit;
  const pct = (d: Date) => ((d.getTime() - today.getTime()) / 86_400_000) * 100;

  return (
    <section className="panel you-panel cig" aria-label="Cigarettes">
      <div className="panel-head">
        <h2 className="panel-title">Cigarettes</h2>
        <span className="meta">{limit ? `Daily limit ${limit}` : 'No daily limit · set one in Settings › Trackers'}</span>
      </div>

      <div className="cig-top">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span className="serif tnum cig-count" style={over ? { color: 'var(--wn)' } : undefined}>
              <Readout text={String(count)} id="cigarettes-today" />
            </span>
            <span style={{ fontSize: 13, color: 'var(--t2)' }}>{limit ? `today, of ${limit}` : 'today'}</span>
          </div>
          {limit > 0 && (
            <div className="pips" aria-hidden="true">
              {Array.from({ length: Math.max(limit, count) }, (_, i) => (
                <span key={i} style={{ background: i < count ? (i >= limit ? 'var(--wn)' : 'var(--t2)') : 'var(--ln)' }} />
              ))}
            </div>
          )}
        </div>
        <div className="cig-last" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="meta">Last one</span>
          <span className={'serif' + (mission && lastAt ? ' lp-sr' : '')} style={{ fontSize: 22, lineHeight: 1.1 }}>
            {lastAt ? (now.getTime() - lastAt.getTime() < 60_000 ? 'Just now' : `${fmtDuration(now.getTime() - lastAt.getTime())} ago`) : '—'}
          </span>
          {mission && lastAt && <SinceLast at={lastAt.getTime()} />}
          {lastAt && <span className="meta">{dayDiff(lastAt, today) === 0 ? `at ${hm(lastAt)}` : `${fmtDay(lastAt)}, ${hm(lastAt)}`}</span>}
        </div>
        <span style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {canUndo && (
            <button className="btn btn-ghost" onClick={() => onUndo(last!)}>
              Undo
            </button>
          )}
          <button className="btn btn-primary cig-log" onClick={onLog}>
            <i className="ph-duotone ph-plus" />
            Log one
            <span className="kbd on-accent">C</span>
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span className="sec-label">Today</span>
        <div className="day-line" role="img" aria-label={count ? `Today at ${todays.map(hm).join(', ')}` : 'None today'}>
          <span className="day-line-track" />
          <span className="day-line-past" style={{ width: `${pct(now)}%` }} />
          {/* One just logged drops onto the line (styles.css, YOU; each design its own way). By place, not time: the
              server's time for one just logged replaces the page's, and it's the same dot. */}
          {todays.map((d, i) => (
            <span key={i} className="day-line-dot" title={hm(d)} data-drop={dropping.has(i) ? '' : undefined} style={{ left: `${pct(d)}%` }} />
          ))}
          <span className="day-line-now" style={{ left: `${pct(now)}%` }} />
        </div>
        <div className="axis tnum">
          <span>00</span>
          <span>06</span>
          <span>12</span>
          <span>18</span>
          <span>24</span>
        </div>
      </div>

      <div className="cig-chart-wrap">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span className="sec-label">Last 14 days</span>
          {limit > 0 && (
            <span className="legend">
              <span className="legend-dash" />
              Limit
            </span>
          )}
        </div>
        <div className="cig-chart" role="img" aria-label={`Per day: ${days.map((d) => d.count).join(', ')}`}>
          {limit > 0 && <span className="cig-limit" style={{ bottom: `${(limit / top) * 100}%` }} />}
          {days.map((d, i) => {
            const isToday = i === days.length - 1;
            const high = limit > 0 && d.count > limit;
            // Today's bar rises from where it was as one is logged: a new column each time (keyed by how many have
            // risen), so it starts over; once one has, the opening's sweep is done with.
            const rise = isToday && logged.rises > 0;
            return (
              <div
                key={rise ? `rise-${logged.rises}` : d.date.getTime()}
                className="cig-col"
                title={`${fmtDay(d.date)} · ${d.count}`}
                data-rise={rise ? (logged.drops.length ? 'on' : 'done') : undefined}
                style={rise ? ({ '--from': d.count ? Math.min(1, logged.from / d.count) : 1 } as CSSProperties) : undefined}
              >
                <span className="cig-n tnum">{d.count || ''}</span>
                <span
                  className="cig-bar"
                  style={{
                    height: `${(d.count / top) * 100}%`,
                    background: high ? 'var(--wn)' : isToday ? 'var(--ac)' : 'var(--t3)',
                    opacity: high || isToday ? 1 : 0.55,
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="cig-days">
          {days.map((d, i) => (
            <span key={d.date.getTime()} style={i === days.length - 1 ? { color: 'var(--tx)', fontWeight: 600 } : undefined}>
              {DAY_LETTERS[d.date.getDay()]}
            </span>
          ))}
        </div>
      </div>

      <CigCost counts={counts} prefs={prefs} today={today} onOpenSettings={onOpenSettings} />

      <div className="you-foot">
        <span>
          Last 7 days <b>{week}</b> · {(week / 7).toFixed(1)} a day
        </span>
        <span>
          Week before <b>{before}</b>
        </span>
        {gap !== null && (
          <span>
            Longest gap, last 7 days <b>{fmtDuration(gap)}</b>
          </span>
        )}
      </div>
    </section>
  );
}

/** What they cost today, this week, this month and over the last year, and what staying under the limit saved. */
function CigCost({ counts, prefs, today, onOpenSettings }: { counts: Map<string, number>; prefs: Prefs; today: Date; onOpenSettings: () => void }) {
  const price = cigPrice(prefs);
  if (!price) {
    return (
      <button className="btn-link meta" style={{ alignSelf: 'flex-start' }} onClick={onOpenSettings}>
        Add what a pack costs in Settings to see what they cost
      </button>
    );
  }
  const spend = smokeSpend(counts, today, price);
  const limit = prefs.cigaretteLimit;
  const month = savedUnderLimit(counts, today, limit, price, ymd(new Date(today.getFullYear(), today.getMonth(), 1)));
  const year = savedUnderLimit(counts, today, limit, price, ymd(addDays(today, -365)));
  const cells: [string, { count: number; cost: number }][] = [
    ['Today', spend.today],
    ['This week', spend.week],
    ['This month', spend.month],
    ['Last year', spend.year],
  ];
  return (
    <div className="cig-cost">
      <div className="tr-totals">
        {cells.map(([name, s]) => (
          <div key={name} title={`${s.count} cigarette${s.count === 1 ? '' : 's'}`}>
            <b className="serif tnum">{fmtMoney(s.cost)}</b>
            {name}
          </div>
        ))}
      </div>
      <span className="meta">
        {fmtMoney(prefs.packPrice)} for {prefs.packSize}, so {fmtMoney(price)} each.
        {limit > 0 && year.days > 0 && ` Staying under ${limit} a day saved ${fmtMoney(month.saved)} this month and ${fmtMoney(year.saved)} over the last year, against smoking the limit every day.`}
      </span>
    </div>
  );
}

// ---------- mood and journal ----------

// Drawn in --mood: the accent, except where the accent means alarm (Poster, designs.css).
export const moodColor = (level: number) => `color-mix(in srgb, var(--mood, var(--ac)) ${[18, 36, 56, 78, 100][level - 1]}%, var(--sf))`;
const moodInk = (level: number) => (level >= 4 ? 'var(--on)' : 'var(--tx)');

function MoodPanel({ ref, moods, now, picked, lit, onPick, onMood, onPicked }: {
  ref: React.RefObject<HTMLElement | null>;
  moods: Record<string, Mood>;
  now: Date;
  picked: string | null;
  /** The day whose mood was just picked: it lights on the calendar. */
  lit: Lit | null;
  onPick: (date: string | null) => void;
  onMood: (date: string, mood: Mood | null) => void;
  /** A mood was picked for this day (not taken off). */
  onPicked: (date: string) => void;
}) {
  const todayKey = ymd(now);
  const selKey = picked && picked < todayKey ? picked : todayKey;
  const isToday = selKey === todayKey;
  const selDay = parseYmd(selKey);
  const mine = moods[selKey];
  const level = mine?.level ?? 0;
  const [offset, setOffset] = useState(0);
  // The arrows move the month the way you went (periodMotion.ts); a day picked elsewhere just shows its month.
  const scan = usePeriodScan();
  const toOffset = (o: number) => {
    scan.go(periodStep(offset, o));
    setOffset(o);
  };
  // A day picked elsewhere (the year in pixels, a search) brings its month into view.
  useEffect(() => {
    setOffset((selDay.getFullYear() - now.getFullYear()) * 12 + selDay.getMonth() - now.getMonth());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);

  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const y = month.getFullYear();
  const m = month.getMonth();
  const daysIn = new Date(y, m + 1, 0).getDate();
  const lead = (month.getDay() + 6) % 7;
  const { avg, logged } = moodMonth(moods, y, m);
  const elapsed = offset === 0 ? now.getDate() : daysIn;

  /** Picking the same mood again takes it off; the journal entry stays. */
  const pick = (l: number) => {
    const note = moods[selKey]?.note ?? '';
    const next = level === l ? 0 : l;
    onMood(selKey, next || note.trim() ? { level: next, note } : null);
    if (next) onPicked(selKey);
  };

  return (
    <section
      ref={(el) => {
        ref.current = el;
        scan.ref.current = el;
      }}
      className="panel you-panel mood lp-scan"
      aria-label="Mood and journal"
      data-arrive={scan.arrive}
    >
      <div className="panel-head">
        <h2 className="panel-title">Mood</h2>
        <span className="mood-month">
          <button className="icon-btn lp-step prev" aria-label="Previous month" onClick={() => toOffset(offset - 1)}>
            <i className="ph-duotone ph-caret-left" />
          </button>
          <span key={`${y}-${m}`} className="meta lp-period-label" style={{ minWidth: 64, textAlign: 'center' }}>
            <Glyphs text={`${MON[m]} ${y}`} />
          </span>
          <button className="icon-btn lp-step next" aria-label="Next month" disabled={offset >= 0} onClick={() => toOffset(offset + 1)}>
            <i className="ph-duotone ph-caret-right" />
          </button>
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 13, color: 'var(--t2)' }}>
          {isToday ? 'How’s today going?' : `How was ${DOW[selDay.getDay()]} ${selDay.getDate()} ${MON[selDay.getMonth()]}${selDay.getFullYear() !== now.getFullYear() ? ` ${selDay.getFullYear()}` : ''}?`}
          {!isToday && (
            <button className="btn-link" onClick={() => onPick(null)}>
              Back to today
            </button>
          )}
        </span>
        <div className="mood-pick">
          {MOOD_WORDS.map((w, i) => {
            const l = i + 1;
            const on = level === l;
            return (
              <button key={w} aria-pressed={on} className={'mood-btn' + (on ? ' on' : '')} style={on ? { background: moodColor(l), color: moodInk(l) } : undefined} onClick={() => pick(l)}>
                <span className="serif">{l}</span>
                <span>{w}</span>
              </button>
            );
          })}
        </div>
        <Journal key={selKey} date={selKey} mood={mine} isToday={isToday} onSave={(note) => onMood(selKey, level || note.trim() ? { level, note } : null)} />
      </div>

      {/* A new grid for each month, so it comes in whole. */}
      <div key={`${y}-${m}`} className="mood-grid lp-scan-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <span key={i} className="mood-dow">
            {d}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={'l' + i} />
        ))}
        {Array.from({ length: daysIn }, (_, i) => {
          const day = new Date(y, m, i + 1);
          const key = ymd(day);
          const v = moods[key];
          const rated = !!v && v.level >= 1;
          const diff = dayDiff(now, day);
          const title = `${DOW[day.getDay()]} ${i + 1} ${MON[m]}${rated ? ` · ${MOOD_WORDS[v.level - 1]}` : ''}${v?.note ? ` · ${firstLine(v.note)}` : ''}`;
          const cls =
            'mood-cell lp-scan-cell tnum' + (diff === 0 ? ' today' : '') + (diff > 0 ? ' future' : '') + (!rated && diff < 0 ? ' missed' : '') + (key === selKey && !isToday ? ' sel' : '') + (v?.note ? ' written' : '');
          const style = rated ? { background: moodColor(v.level), color: moodInk(v.level) } : undefined;
          // Today and earlier days can be picked to log or change their mood; future days can't.
          return diff > 0 ? (
            <span key={key} title={title} className={cls} style={style}>
              {i + 1}
            </span>
          ) : (
            <button key={key} title={title} aria-label={title} aria-pressed={key === selKey} className={cls} style={style} onClick={() => onPick(diff === 0 ? null : key)}>
              <Flare lit={lit} day={key} />
              {i + 1}
            </button>
          );
        })}
      </div>

      <div className="you-foot" style={{ marginTop: 'auto', justifyContent: 'space-between' }}>
        <span>
          {avg !== null ? (
            <>
              Average <b>{avg.toFixed(1)}</b> · logged {logged} of {elapsed} days
            </>
          ) : (
            'Nothing logged this month'
          )}
        </span>
        <span className="legend">
          Rough
          {[1, 2, 3, 4, 5].map((l) => (
            <span key={l} className="legend-swatch" style={{ background: moodColor(l) }} />
          ))}
          Great
        </span>
      </div>
    </section>
  );
}

const firstLine = (s: string) => {
  const line = s.trim().split('\n')[0];
  return line.length > 80 ? line.slice(0, 80) + '…' : line;
};

/** How long typing has to pause before the entry is saved. */
const JOURNAL_SAVE_AFTER = 800;

/** A day's journal entry: light Markdown like Notes, saved as you type. */
function Journal({ date, mood, isToday, onSave }: { date: string; mood: Mood | undefined; isToday: boolean; onSave: (note: string) => void }) {
  const stored = mood?.note ?? '';
  const [text, setText] = useState(stored);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const timer = useRef(0);
  const pending = useRef<string | null>(null);
  const save = useRef(onSave);
  save.current = onSave;

  // What another tab or device saved shows here, except while typing.
  useEffect(() => {
    if (!editing && pending.current === null) setText(stored);
  }, [stored, editing]);

  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current === null) return;
    const t = pending.current;
    pending.current = null;
    if (t.trimEnd() !== stored) {
      save.current(t.trimEnd());
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
    }
  };
  // Leaving the day (or the view) saves what's typed.
  useEffect(() => () => flush(), []);

  const change = (t: string) => {
    setText(t);
    setSaved(false);
    pending.current = t;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, JOURNAL_SAVE_AFTER);
  };
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return (
    <div className="journal">
      <div className="journal-head">
        <span className="sec-label">Journal</span>
        <span className="saved" style={{ opacity: saved ? 1 : 0 }}>
          Saved
        </span>
        {words > 0 && <span className="meta tnum">{words} word{words === 1 ? '' : 's'}</span>}
      </div>
      {editing ? (
        <textarea
          className="journal-text"
          autoFocus
          aria-label={`Journal for ${date}`}
          value={text}
          maxLength={MAX_JOURNAL}
          placeholder="What happened, what you’re thinking about. “- ” bullets, “- [ ]” checklists and **bold** work as in Notes."
          onChange={(e) => change(e.target.value)}
          onBlur={() => {
            flush();
            setEditing(false);
          }}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), e.currentTarget.blur())}
        />
      ) : (
        <div
          className="journal-view"
          data-selectable=""
          role="button"
          tabIndex={0}
          aria-label={`Write in the journal for ${date}`}
          onClick={() => setEditing(true)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setEditing(true))}
        >
          {text ? (
            <NoteLines text={text} onToggle={(i, c) => change(toggleLine(text, i, c))} />
          ) : (
            <span className="meta">{isToday ? 'Click to write about today.' : 'Nothing written for this day. Click to add to it.'}</span>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- year in pixels ----------

const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Every day of a year as a square, coloured by mood; click one to open it. With a search across the journal. */
function YearPixels({ moods, now, selected, lit, onOpen }: { moods: Record<string, Mood>; now: Date; selected: string; lit: Lit | null; onOpen: (date: string) => void }) {
  const thisYear = now.getFullYear();
  const first = Object.keys(moods).reduce((a, d) => Math.min(a, Number(d.slice(0, 4)) || a), thisYear);
  const [year, setYear] = useState(thisYear);
  // The arrows move the year the way you went (periodMotion.ts).
  const scan = usePeriodScan();
  const toYear = (to: number) => {
    scan.go(periodStep(year, to));
    setYear(to);
  };
  const [q, setQ] = useState('');
  const stats = moodYear(moods, year);
  const found = useMemo(() => (q.trim() ? searchJournal(moods, q) : []), [moods, q]);
  const todayKey = ymd(now);

  return (
    <section ref={scan.ref} className="panel you-panel pix lp-scan" aria-label="Year in pixels" data-arrive={scan.arrive}>
      <div className="panel-head">
        <h2 className="panel-title">Year in pixels</h2>
        <span className="mood-month">
          <button className="icon-btn lp-step prev" aria-label="Previous year" disabled={year <= first} onClick={() => toYear(year - 1)}>
            <i className="ph-duotone ph-caret-left" />
          </button>
          <span key={year} className="meta tnum lp-period-label" style={{ minWidth: 40, textAlign: 'center' }}>
            <Glyphs text={String(year)} />
          </span>
          <button className="icon-btn lp-step next" aria-label="Next year" disabled={year >= thisYear} onClick={() => toYear(year + 1)}>
            <i className="ph-duotone ph-caret-right" />
          </button>
        </span>
      </div>

      {/* A new grid for each year, so it comes in whole. */}
      <div key={year} className="pix-grid lp-scan-grid" role="grid" aria-label={`Moods in ${year}`}>
        <span />
        {Array.from({ length: 31 }, (_, d) => (
          <span key={d} className={'pix-num tnum' + ((d + 1) % 10 === 5 ? ' mid' : '')} aria-hidden="true">
            {(d + 1) % 5 === 0 || d === 0 ? d + 1 : ''}
          </span>
        ))}
        {MONTH_LETTERS.map((letter, mi) => (
          <div key={mi} role="row" style={{ display: 'contents' }}>
            <span className="pix-mon" title={MON[mi]}>
              {letter}
            </span>
            {Array.from({ length: 31 }, (_, d) => {
              const day = new Date(year, mi, d + 1);
              if (day.getMonth() !== mi) return <span key={d} className="pix-cell none" aria-hidden="true" />;
              const key = ymd(day);
              const v = moods[key];
              const rated = !!v && v.level >= 1;
              const future = key > todayKey;
              const title = `${DOW[day.getDay()]} ${d + 1} ${MON[mi]} ${year}${rated ? ` · ${MOOD_WORDS[v.level - 1]}` : ''}${v?.note ? ` · ${firstLine(v.note)}` : ''}`;
              const cls = 'pix-cell lp-scan-cell' + (rated ? '' : ' empty') + (future ? ' future' : '') + (v?.note ? ' written' : '') + (key === selected ? ' sel' : '') + (key === todayKey ? ' today' : '');
              return future ? (
                <span key={d} className={cls} aria-hidden="true" />
              ) : (
                <button key={d} role="gridcell" className={cls} title={title} aria-label={title} style={rated ? { background: moodColor(v.level) } : undefined} onClick={() => onOpen(key)}>
                  <Flare lit={lit} day={key} />
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <input className="input sm" type="search" aria-label="Search the journal" placeholder="Search the journal" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))} />
      {q.trim() && (
        <div className="pix-found">
          {found.length ? (
            found.map((f) => {
              const d = parseYmd(f.date);
              return (
                <button key={f.date} className="pix-hit" onClick={() => onOpen(f.date)}>
                  <span className="legend-swatch" style={{ background: f.level ? moodColor(f.level) : 'var(--ln)', flex: 'none' }} />
                  <span className="tnum pix-hit-day">
                    {fmtDay(d)}
                    {d.getFullYear() !== thisYear ? ` ${d.getFullYear()}` : ''}
                  </span>
                  <span className="pix-hit-text">{f.snippet}</span>
                </button>
              );
            })
          ) : (
            <span className="meta">Nothing in the journal mentions that.</span>
          )}
        </div>
      )}

      <div className="you-foot" style={{ marginTop: 'auto', justifyContent: 'space-between' }}>
        <span>
          {stats.avg !== null ? (
            <>
              Average <b>{stats.avg.toFixed(1)}</b> · {stats.logged} days rated
            </>
          ) : (
            'No moods this year'
          )}
          {stats.written > 0 && ` · ${stats.written} with an entry`}
        </span>
        <span className="legend">
          <span className="pix-cell written" style={{ width: 12, height: 12 }} />
          Has an entry
        </span>
      </div>
    </section>
  );
}
