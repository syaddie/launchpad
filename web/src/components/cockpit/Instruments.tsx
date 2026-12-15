import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { addDays, DOW, MON, parseYmd, startOfDay, ymd } from '../../../../shared/dates';
import { upcomingExams } from '../../../../shared/learn';
import { countdownNext } from '../../../../shared/trackers';
import type { AppState, ViewKey } from '../../../../shared/types';
import { dialAngle, dialArc, dialReadings, lampStates, onDial, sunElevation, SWEEP, type DialReading, type Lamp } from '../../cockpit';
import { sunTimes } from '../../mission';
import { hm } from '../../util';
import { menuProps } from '../ContextMenu';
import { Readout, useChanges } from '../Motion';
import { VIEWS } from '../Rail';
import { todayAgenda } from '../Today';
import { fresh } from '../TopBar';

const viewName = (v: ViewKey) => VIEWS.find((x) => x.key === v)!;

interface Props {
  data: AppState;
  now: Date;
  smokesToday: number;
  weatherOn: boolean;
  onView: (v: ViewKey) => void;
  onLogSmoke: () => void;
  /** Opens the Today panel's add-an-event field, when there is one. */
  onAddEvent?: () => void;
}

/**
 * Cockpit's instruments on Home (docs/cockpit-layout.md): the primary display, the round gauges and the warning panel.
 * All of it is read from what the page already has; nothing here asks the server for anything.
 */
export function Instruments({ data, now, smokesToday, weatherOn, onView, onLogSmoke, onAddEvent }: Props) {
  const weather = weatherOn && data.weather.now && fresh(data.weather.now.issuedAt, now) ? data.weather.now : null;
  const air = weather?.air && !data.prefs.hidden.includes('top:air') && fresh(weather.air.at, now) ? weather.air : null;
  const dials = dialReadings(data, now, smokesToday, air);
  const lamps = lampStates(data, now);
  const changed = useChanges(lamps.map((l) => [l.key, l.tone ?? 'off']));
  return (
    <section className="ck" style={{ gridArea: 'hero' }} aria-label="Instruments">
      <PrimaryDisplay data={data} now={now} weather={weather} weatherOn={weatherOn} onView={onView} onAddEvent={onAddEvent} />
      {dials.length > 0 && (
        <div className="ck-dials" style={{ '--n': dials.length } as CSSProperties}>
          {dials.map((d, i) => (
            <Dial key={d.key} d={d} i={i} onView={onView} onLogSmoke={d.key === 'cigs' ? onLogSmoke : undefined} />
          ))}
        </div>
      )}
      {lamps.length > 0 && (
        <div className="ck-lamps" role="group" aria-label="Warning lights">
          {lamps.map((l, i) => (
            <LampButton key={l.key} l={l} i={i} lit={!!l.tone && changed.has(l.key)} onView={onView} />
          ))}
        </div>
      )}
    </section>
  );
}

// ---------- the primary display ----------

/** How far apart things are on the tapes and the horizon, in pixels. */
const PX_MIN = 1.1;
const PX_DEG_C = 16;
const PX_DAY = 72;
/** The tapes' reach either side of now; more than the display ever shows. */
const TAPE_MIN = 720;
const DAYS_BACK = 7;
const DAYS_ON = 45;

/** The horizon leans a little away from the pointer, like an instrument in the hand. Written straight to the page, as it moves. */
function useBank(on: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !window.matchMedia('(hover: hover)').matches) return;
    let raf = 0;
    let x = 0.5;
    const set = () => {
      raf = 0;
      on.current?.style.setProperty('--bank', `${((0.5 - x) * 9).toFixed(2)}deg`);
    };
    const move = (e: PointerEvent) => {
      x = e.clientX / window.innerWidth;
      raf ||= requestAnimationFrame(set);
    };
    const leave = () => {
      x = 0.5;
      raf ||= requestAnimationFrame(set);
    };
    window.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [on]);
}

function PrimaryDisplay({ data, now, weather, weatherOn, onView, onAddEvent }: {
  data: AppState;
  now: Date;
  weather: AppState['weather']['now'];
  weatherOn: boolean;
  onView: (v: ViewKey) => void;
  onAddEvent?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useBank(ref);
  const sun = sunElevation(now);
  const { rise, set } = sunTimes(now);
  const nextSun = now < rise ? { up: true, at: rise } : now < set ? { up: false, at: set } : { up: true, at: sunTimes(addDays(now, 1)).rise };
  const temp = weather?.tempC ?? null;
  return (
    <div ref={ref} className="ck-pfd" data-notemp={weatherOn ? undefined : ''}>
      <TimeTape data={data} now={now} menu={onAddEvent} />
      <div className="ck-horizon" role="img" aria-label={`The sun is ${Math.abs(Math.round(sun))}° ${sun >= 0 ? 'above' : 'below'} the horizon. ${nextSun.up ? 'Sunrise' : 'Sunset'} at ${hm(nextSun.at)}.`} style={{ '--pitch': sun.toFixed(1) } as CSSProperties}>
        <div className="ck-ball">
          <div className="ck-ground" />
          <Ladder />
        </div>
        <BankScale />
        {/* The aircraft: fixed, so it's the world that moves. */}
        <svg className="ck-plane" viewBox="0 0 200 40" aria-hidden="true">
          <path d="M2 17h40v12h-6v-6H2zM198 17h-40v12h6v-6h34z" />
          <rect x="97" y="17" width="6" height="6" />
        </svg>
        <span className="ck-note ck-note--sun" aria-hidden="true">
          SUN <b>{sun >= 0 ? '+' : '−'}{Math.abs(Math.round(sun))}°</b>
        </span>
        <span className="ck-note ck-note--set" aria-hidden="true">
          {nextSun.up ? 'RISE' : 'SET'} <b>{hm(nextSun.at)}</b>
        </span>
      </div>
      {weatherOn && <TempTape temp={temp} weather={weather} now={now} />}
      <DayTape data={data} now={now} onView={onView} />
    </div>
  );
}

/** The pitch ladder: a rung each ten degrees from the horizon, each third one numbered. It's static; the ball carries it. */
const RUNGS = Array.from({ length: 18 }, (_, i) => (i < 9 ? i - 9 : i - 8) * 10);
function Ladder() {
  return (
    <>
      {RUNGS.map((d) => (
        <i key={d} className={'ck-rung' + (d % 30 === 0 ? ' big' : '')} style={{ '--d': d } as CSSProperties} data-d={d % 30 === 0 ? Math.abs(d) : undefined} />
      ))}
    </>
  );
}

/** The arc over the horizon with its bank marks; the pointer under it turns with the ball. */
function BankScale() {
  const at = (deg: number, r: number) => `${(100 + r * Math.sin((deg * Math.PI) / 180)).toFixed(2)} ${(100 - r * Math.cos((deg * Math.PI) / 180)).toFixed(2)}`;
  return (
    <svg className="ck-bank" viewBox="0 0 200 200" aria-hidden="true">
      <path className="ck-bank-arc" d={`M${at(-60, 88)}A88 88 0 0 1 ${at(60, 88)}`} />
      {[-60, -45, -30, -20, -10, 10, 20, 30, 45, 60].map((d) => (
        <path key={d} d={`M${at(d, 88)}L${at(d, d % 30 === 0 ? 97 : 93)}`} />
      ))}
      <path className="ck-bank-zero" d="M100 11l-5-8h10z" />
      <path className="ck-bank-sky" d="M100 13l-5 8h10z" />
    </svg>
  );
}

/** The time as a tape running past a window, later above: today's events are bars along it, the one on now lit. */
function TimeTape({ data, now, menu }: { data: AppState; now: Date; menu?: () => void }) {
  const calOn = data.google.connected && data.prefs.sources.calendar;
  // The tape is drawn round the hour, so it slides as the minutes go and is only redrawn on the hour.
  const base = new Date(now);
  base.setMinutes(0, 0, 0);
  const baseAt = base.getTime();
  const ticks = useMemo(() => {
    const out: { min: number; label?: string }[] = [];
    for (let m = -TAPE_MIN; m <= TAPE_MIN + 60; m += 15) out.push({ min: m, label: m % 60 === 0 ? String(new Date(baseAt + m * 60_000).getHours()).padStart(2, '0') : undefined });
    return out;
  }, [baseAt]);
  const { timed, cur, next } = todayAgenda(data, now);
  const near = calOn ? timed.filter((e) => Math.abs(e.s.getTime() - now.getTime()) < TAPE_MIN * 60_000 || (e.s <= now && e.e > now)) : [];
  const y = (t: Date) => -((t.getTime() - baseAt) / 60_000) * PX_MIN;
  return (
    <div
      className="ck-tape ck-tape--time"
      {...menuProps(() => [menu && { label: 'Add an event…', icon: 'ph-calendar-plus', onSelect: menu }, { label: 'Check the time on time.is', icon: 'ph-clock', href: 'https://time.is/', newTab: true }], 'Time')}
    >
      <div className="ck-strip" aria-hidden="true" style={{ transform: `translateY(${((now.getTime() - baseAt) / 60_000) * PX_MIN}px)` }}>
        {ticks.map((t) => (
          <i key={t.min} className={'ck-tick' + (t.label ? ' ck-tick--big' : '')} style={{ top: -t.min * PX_MIN }}>
            {t.label}
          </i>
        ))}
        {near.map((e) => (
          <i key={e.id} className={'ck-slot' + (e.id === (cur ?? next)?.id ? ' on' : '')} style={{ top: y(e.e), height: Math.max(4, y(e.s) - y(e.e)) }} />
        ))}
      </div>
      <span className="ck-window">
        <Readout text={hm(now)} id="ck-time" />
      </span>
      <span className="ck-placard" aria-hidden="true">Time</span>
    </div>
  );
}

/** The temperature as a tape, hotter above, with the next forecast day's low to high as a bar. With no reading it's flagged, as an instrument that's lost its signal is. */
function TempTape({ temp, weather, now }: { temp: number | null; weather: AppState['weather']['now']; now: Date }) {
  if (temp === null) {
    return (
      <div className="ck-tape ck-tape--temp ck-tape--off" role="img" aria-label="No temperature reading">
        <span className="ck-flag" aria-hidden="true">TEMP</span>
      </div>
    );
  }
  const day = weather?.outlook?.[0];
  const mid = Math.round(temp);
  const ticks = [];
  for (let d = mid - 36; d <= mid + 36; d++) ticks.push(d);
  return (
    <div className="ck-tape ck-tape--temp" title={day ? `${day.date === ymd(now) ? 'Today' : DOW[parseYmd(day.date).getDay()]}: ${day.low} to ${day.high}°` : undefined}>
      <div className="ck-strip" aria-hidden="true" style={{ transform: `translateY(${((temp - mid) * PX_DEG_C).toFixed(1)}px)` }}>
        {ticks.map((d) => (
          <i key={d} className={'ck-tick' + (d % 2 === 0 ? ' ck-tick--big' : '')} style={{ top: (mid - d) * PX_DEG_C }}>
            {d % 2 === 0 ? d : undefined}
          </i>
        ))}
        {day && <i className="ck-range" style={{ top: (mid - day.high) * PX_DEG_C, height: Math.max(4, (day.high - day.low) * PX_DEG_C) }} />}
      </div>
      <span className="ck-window">
        <Readout text={temp.toFixed(1)} id="ck-temp" />
      </span>
      <span className="ck-placard" aria-hidden="true">°C</span>
    </div>
  );
}

/** The days as a heading tape: today under the line, countdowns and exams as bugs, and the nearest one named at the end when it's off the tape. */
function DayTape({ data, now, onView }: { data: AppState; now: Date; onView: (v: ViewKey) => void }) {
  const today = startOfDay(now);
  const on = (v: ViewKey) => !data.prefs.hidden.includes(`view:${v}`);
  const marks: { key: string; title: string; days: number; view: ViewKey }[] = [
    ...(on('you') ? data.countdowns.map((c) => ({ key: 'c' + c.id, title: c.title, days: countdownNext(c, today).days, view: 'you' as const })) : []),
    ...(on('learn') ? upcomingExams(data.learn, today).map((e) => ({ key: 'e' + e.id, title: e.title, days: e.days, view: 'learn' as const })) : []),
  ]
    .filter((m) => m.days >= 0)
    .sort((a, b) => a.days - b.days);
  const next = marks[0];
  const into = (now.getTime() - today.getTime()) / 86_400_000;
  const days = [];
  for (let d = -DAYS_BACK; d <= DAYS_ON; d++) days.push(addDays(today, d));
  return (
    <div className="ck-days">
      <div className="ck-days-tape" aria-hidden="true">
        <div className="ck-strip" style={{ transform: `translateX(${(-into * PX_DAY).toFixed(1)}px)` }}>
          {days.map((d, i) => (
            <i key={d.getTime()} className={'ck-day' + (i === DAYS_BACK ? ' on' : '')} style={{ left: (i - DAYS_BACK) * PX_DAY, width: PX_DAY }}>
              {DOW[d.getDay()]} <b>{d.getDate()}</b>
              {d.getDate() === 1 && <em>{MON[d.getMonth()]}</em>}
            </i>
          ))}
          {marks.filter((m) => m.days <= DAYS_ON).map((m) => (
            <i key={m.key} className="ck-bug" style={{ left: (m.days + 0.5) * PX_DAY }} />
          ))}
        </div>
        <span className="ck-lubber" />
      </div>
      {next && (
        <button
          className="ck-next"
          title={`${next.title}: ${next.days === 0 ? 'today' : `${next.days} day${next.days === 1 ? '' : 's'} to go`}`}
          onClick={() => onView(next.view)}
          {...menuProps(() => [{ label: `Open ${viewName(next.view).name}`, icon: viewName(next.view).icon, onSelect: () => onView(next.view) }], next.title)}
        >
          <span>{next.title}</span>
          <b>{next.days === 0 ? 'TODAY' : `${next.days}D`}</b>
        </button>
      )}
    </div>
  );
}

// ---------- the round gauges ----------

const TICKS = Array.from({ length: 25 }, (_, i) => i);

function Dial({ d, i, onView, onLogSmoke }: { d: DialReading; i: number; onView: (v: ViewKey) => void; onLogSmoke?: () => void }) {
  const needle = dialAngle(d.value, d.max);
  const body = (
    <>
      <svg viewBox="0 0 120 104" aria-hidden="true">
        <path className="ck-dial-track" d={dialArc(48, -SWEEP, SWEEP)} />
        {d.bands.filter((b) => b.to > b.from).map((b) => (
          <path key={b.from} className={'ck-band ck-' + b.tone} d={dialArc(48, dialAngle(b.from, d.max), dialAngle(b.to, d.max))} />
        ))}
        {TICKS.map((t) => {
          const deg = -SWEEP + (t * 2 * SWEEP) / (TICKS.length - 1);
          const a = onDial(44, deg);
          const b = onDial(t % 4 === 0 ? 36 : 40, deg);
          return <path key={t} className={'ck-dial-tick' + (t % 4 === 0 ? ' big' : '')} d={`M${a.x.toFixed(2)} ${a.y.toFixed(2)}L${b.x.toFixed(2)} ${b.y.toFixed(2)}`} />;
        })}
        {d.mark !== undefined && <path className="ck-dial-bug" d="M60 8l-4.5-7h9z" transform={`rotate(${dialAngle(d.mark, d.max).toFixed(2)} 60 60)`} />}
        <g className="ck-needle" style={{ '--a': `${needle.toFixed(2)}deg` } as CSSProperties}>
          <path d="M60 19l2.6 33h-5.2z" />
        </g>
        <circle className="ck-hub" cx="60" cy="60" r="9" />
      </svg>
      <span className="ck-dial-fig" aria-hidden="true">
        <Readout text={d.text} id={`ck-${d.key}`} />
      </span>
      <span className="ck-dial-name" aria-hidden="true">{d.name}</span>
      <span className="ck-dial-sub" aria-hidden="true">{d.sub}</span>
    </>
  );
  const props = { className: 'ck-dial', 'data-tone': d.tone, style: { '--i': i } as CSSProperties };
  // A reading with no view of its own (the air) is only a gauge.
  if (!d.view) return <div {...props} role="img" aria-label={d.label}>{body}</div>;
  const v = viewName(d.view);
  return (
    <button
      {...props}
      aria-label={`${d.label}. Opens ${v.name}.`}
      title={d.label}
      onClick={() => onView(v.key)}
      {...menuProps(() => [{ label: `Open ${v.name}`, icon: v.icon, onSelect: () => onView(v.key) }, onLogSmoke && { label: 'Log a cigarette', icon: 'ph-cigarette', onSelect: onLogSmoke }], d.name)}
    >
      {body}
    </button>
  );
}

// ---------- the warning panel ----------

function LampButton({ l, i, lit, onView }: { l: Lamp; i: number; /** It came on just now. */ lit: boolean; onView: (v: ViewKey) => void }) {
  const v = viewName(l.view);
  return (
    <button
      className="ck-lamp"
      data-tone={l.tone ?? undefined}
      data-lit={lit ? '' : undefined}
      style={{ '--i': i } as CSSProperties}
      aria-label={`${l.label}. Opens ${v.name}.`}
      title={l.label}
      onClick={() => onView(l.view)}
      {...menuProps(() => [{ label: `Open ${v.name}`, icon: v.icon, onSelect: () => onView(l.view) }], l.name)}
    >
      <span>{l.name}</span>
      {l.count && <b>{l.count}</b>}
    </button>
  );
}

