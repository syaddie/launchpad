import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** A line in a point's readout: what it is, its value, and a mark matching the chart's legend. */
export type ReadoutRow = {
  label?: string;
  value: string;
  /** After the value, quieter: "· forecast", "· 3 planned". */
  note?: string;
  /** The legend's mark for this series, so you can tell which line it is. */
  mark?: 'line' | 'dash' | 'swatch';
  /** The mark's colour (a line's is the accent unless given). */
  color?: string;
  /** A value worth flagging: below zero, a slow test. */
  warn?: boolean;
};

/** What the readout says about one point: a heading (the day, the time) and a line for each series. */
export type Readout = { title: string; rows: ReadoutRow[] };

/** A dot on a line at the point, `y` from the top of the box (0 to 1). */
export type HoverDot = { y: number; color: string };

/** The readout as plain text, for Copy and for a screen reader. */
export const readoutText = (r: Readout) => [r.title, ...r.rows.map((row) => `${row.label ? `${row.label} ` : ''}${row.value}${row.note ? ` · ${row.note}` : ''}`)].join(', ');

/** Gap between the line and the readout beside it, and from the window's edges. */
const GAP = 12;
const EDGE = 8;

/** The point nearest `f` across the box (0 to 1), of `n` points `at` their places across it. */
export function nearestPoint(n: number, at: (i: number) => number, f: number): number {
  let best = 0;
  for (let k = 1; k < n; k++) if (Math.abs(at(k) - f) < Math.abs(at(best) - f)) best = k;
  return best;
}

/**
 * Where the readout goes, `w` by `h`, for a point `f` across a chart's `box` in a `vw` by `vh` window. Beside the line, on
 * the side with more room, level with the top of the chart (above it, if the chart is too short for it). Where it fits
 * beside on neither side (a phone), above the chart, centred on the point, so it never covers the line. Below the chart
 * if there's no room above; never out of the window.
 */
export function placeReadout(box: { left: number; top: number; width: number; height: number }, f: number, w: number, h: number, vw: number, vh: number): { left: number; top: number } {
  const x = box.left + f * box.width;
  const right = x + GAP + w <= vw - EDGE;
  const leftward = x - GAP - w >= EDGE;
  let left: number;
  let top: number;
  if (right || leftward) {
    left = right && (!leftward || f <= 0.5) ? x + GAP : x - GAP - w;
    top = h + GAP <= box.height ? box.top : box.top - h - GAP;
  } else {
    left = x - w / 2;
    top = box.top - h - GAP;
  }
  left = Math.max(EDGE, Math.min(vw - EDGE - w, left));
  if (top < EDGE) top = box.top + box.height + GAP;
  top = Math.max(EDGE, Math.min(vh - EDGE - h, top));
  return { left, top };
}

/**
 * Hovering along a chart's lines shows the nearest point's figures: a line down the chart at it, a dot on each line, and
 * a readout beside it. It sits over the plot (`style` places it there; the whole box it's in by default) and works out
 * the point from where the pointer is across it. A tap on a touch screen shows one, and dragging sideways runs along
 * the line (scrolling up and down still scrolls); it stays until you tap elsewhere or scroll. With `keys`, it's also a
 * stop for the keyboard: ← and → step through the points, Home and End jump to the ends, Esc lets go. A right-click (or
 * a long press) while one shows offers to copy its figures (the app-wide menu's `data-copy`).
 *
 * The readout is drawn on the page itself, not in the chart, so a list that scrolls (Your lifts) can't cut it off.
 */
export function ChartHover({ n, at, dots, readout, label, style, keys = true, touch = true, className }: {
  /** How many points there are. */
  n: number;
  /** How far across the box point `i` is, 0 to 1. */
  at: (i: number) => number;
  /** Where the point sits on each line (a series with nothing there gives null). */
  dots: (i: number) => (HoverDot | null)[];
  readout: (i: number) => Readout;
  /** The chart's name, for the keyboard stop. */
  label: string;
  style?: CSSProperties;
  /** Whether it's a stop for the keyboard (not inside a button, say). */
  keys?: boolean;
  /** Whether a tap shows a point (not where a tap already does something, say). */
  touch?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [i, setI] = useState<number | null>(null);
  // The point the keyboard was last on, so coming back (from the menu, or Tab) carries on from it.
  const last = useRef<number | null>(null);
  // Whether the point came from the keyboard (it follows a scroll) or a pointer (a scroll lets go of it).
  const byKey = useRef(false);
  // The box on the screen, for placing the readout; taken when a point is picked.
  const [box, setBox] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const shown = i !== null && i < n ? i : null;

  const pick = (clientX: number) => {
    const el = ref.current;
    if (!el || !n) return;
    const r = el.getBoundingClientRect();
    const best = nearestPoint(n, at, r.width ? (clientX - r.left) / r.width : 0);
    byKey.current = false;
    setBox(r);
    setI((last.current = best));
  };
  const step = (k: number) => {
    const el = ref.current;
    if (!el || !n) return;
    byKey.current = true;
    setBox(el.getBoundingClientRect());
    setI((last.current = Math.max(0, Math.min(n - 1, k))));
  };
  const clear = () => setI(null);

  // A tapped point stays until a tap somewhere else. A scroll lets go of one under the pointer (the chart has moved from
  // under it); one from the keyboard follows the chart, as focusing a chart below the fold scrolls it into view.
  useEffect(() => {
    if (shown === null) return;
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && clear();
    // Only a scroll that moves the chart: the page, or a list it's in (not some other list on the page).
    const scrolled = (e: Event) => {
      const t = e.target;
      if (t !== document && !(t instanceof Node && ref.current && t.contains(ref.current))) return;
      if (byKey.current && ref.current) setBox(ref.current.getBoundingClientRect());
      else clear();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', clear);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', clear);
    };
  }, [shown !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Placed once it's drawn and its size is known (placeReadout), before the frame is painted.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (shown === null || !box || !tip) return setPos(null);
    const { left, top } = placeReadout(box, at(shown), tip.offsetWidth, tip.offsetHeight, document.documentElement.clientWidth, document.documentElement.clientHeight);
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });

  const r = shown !== null ? readout(shown) : null;
  const text = r ? readoutText(r) : '';

  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.key;
    const now = shown ?? n - 1;
    if (k === 'ArrowRight' || k === 'ArrowUp') step(shown === null ? n - 1 : now + 1);
    else if (k === 'ArrowLeft' || k === 'ArrowDown') step(shown === null ? n - 1 : now - 1);
    else if (k === 'PageUp') step(now - 10);
    else if (k === 'PageDown') step(now + 10);
    else if (k === 'Home') step(0);
    else if (k === 'End') step(n - 1);
    else if (k === 'Escape' && shown !== null) clear();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className={'chart-hover' + (touch ? ' touch' : '') + (className ? ` ${className}` : '')}
      style={style}
      data-on={shown !== null ? '' : undefined}
      data-copy={shown !== null ? 'this point' : undefined}
      // The latest point's, kept after it lets go: moving onto the menu lets go of it before Copy reads this.
      data-copy-text={shown !== null ? text : last.current !== null && last.current < n ? readoutText(readout(last.current)) : undefined}
      onPointerMove={(e: PointerEvent) => (e.pointerType !== 'touch' || touch) && pick(e.clientX)}
      onPointerDown={(e: PointerEvent) => e.pointerType === 'touch' && touch && pick(e.clientX)}
      onPointerLeave={(e: PointerEvent) => e.pointerType !== 'touch' && clear()}
      {...(keys
        ? {
            tabIndex: 0,
            role: 'slider',
            'aria-label': `${label}, each point`,
            'aria-valuemin': 0,
            'aria-valuemax': Math.max(0, n - 1),
            'aria-valuenow': shown ?? n - 1,
            'aria-valuetext': text || 'Arrow keys read each point',
            onKeyDown,
            onFocus: () => ref.current?.matches(':focus-visible') && step(last.current !== null && last.current < n ? last.current : n - 1),
            onBlur: clear,
          }
        : { 'aria-hidden': true })}
    >
      {shown !== null && r && (
        <>
          <span className="chart-cross" style={{ left: `${at(shown) * 100}%` }} />
          {dots(shown).map((d, k) => d && <span key={k} className="chart-dot" style={{ left: `${at(shown) * 100}%`, top: `${d.y * 100}%`, background: d.color }} />)}
          {createPortal(
            <div ref={tipRef} className="popover chart-tip chart-read" aria-hidden="true" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
              <span className="meta">{r.title}</span>
              {r.rows.map((row, k) => (
                <span key={k} className="tnum">
                  {row.mark === 'line' && <span className="legend-line" style={row.color ? { background: row.color } : undefined} />}
                  {row.mark === 'dash' && <span className="legend-dash" style={row.color ? { borderTopColor: row.color } : undefined} />}
                  {row.mark === 'swatch' && <span className="legend-swatch" style={{ display: 'inline-block', verticalAlign: 'middle', marginRight: 6, background: row.color ?? 'var(--t3)' }} />}
                  {row.label && `${row.label} `}
                  <b style={row.warn ? { color: 'var(--wn)' } : undefined}>{row.value}</b>
                  {row.note && <span className="meta"> · {row.note}</span>}
                </span>
              ))}
            </div>,
            document.body,
          )}
        </>
      )}
    </div>
  );
}

/** A box over an SVG drawn in pixels: its plot area, between the margins. */
export const plotBox = (W: number, H: number, m: { L: number; R: number; T: number; B: number }): CSSProperties => ({
  left: m.L,
  top: m.T,
  width: Math.max(0, W - m.L - m.R),
  height: Math.max(0, H - m.T - m.B),
});
