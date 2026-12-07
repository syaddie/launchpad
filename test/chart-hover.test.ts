import { describe, expect, it } from 'vitest';
import { nearestPoint, placeReadout, readoutText } from '../web/src/components/ChartHover';

describe('the point under the pointer', () => {
  const even = (n: number) => (i: number) => (n > 1 ? i / (n - 1) : 0.5);

  it('is the nearest point across the chart', () => {
    expect(nearestPoint(5, even(5), 0)).toBe(0);
    expect(nearestPoint(5, even(5), 0.3)).toBe(1);
    expect(nearestPoint(5, even(5), 0.4)).toBe(2);
    expect(nearestPoint(5, even(5), 1)).toBe(4);
  });

  it('is the end one when the pointer is past either end', () => {
    expect(nearestPoint(5, even(5), -0.2)).toBe(0);
    expect(nearestPoint(5, even(5), 1.3)).toBe(4);
  });

  it('works on points spaced by time, not evenly (speed tests)', () => {
    const at = [0.05, 0.1, 0.7, 0.72].map((x) => () => x);
    expect(nearestPoint(4, (i) => at[i](), 0.35)).toBe(1);
    expect(nearestPoint(4, (i) => at[i](), 0.45)).toBe(2);
    expect(nearestPoint(4, (i) => at[i](), 0.715)).toBe(3);
  });

  it('is the only one when there is one', () => {
    expect(nearestPoint(1, even(1), 0.9)).toBe(0);
  });
});

describe('where the readout goes', () => {
  const chart = { left: 100, top: 300, width: 600, height: 200 };

  it('sits beside the line, level with the top of the chart, on the side with more room', () => {
    // Left half: to the right of the line.
    expect(placeReadout(chart, 0.25, 160, 70, 1440, 900)).toEqual({ left: 100 + 150 + 12, top: 300 });
    // Right half: to the left of it.
    expect(placeReadout(chart, 0.75, 160, 70, 1440, 900)).toEqual({ left: 100 + 450 - 12 - 160, top: 300 });
  });

  it('goes to whichever side it fits when only one does', () => {
    // Near the window's left edge, in the right half of a narrow chart: still to the right.
    const narrow = { left: 20, top: 300, width: 200, height: 200 };
    expect(placeReadout(narrow, 0.6, 160, 70, 1440, 900).left).toBe(20 + 120 + 12);
  });

  it('goes above a chart too short for it (a sparkline)', () => {
    const spark = { left: 500, top: 400, width: 96, height: 28 };
    expect(placeReadout(spark, 0.5, 120, 50, 1440, 900)).toEqual({ left: 548 + 12, top: 400 - 50 - 12 });
  });

  it('goes above the chart, centred on the point, when it fits beside on neither side (a phone)', () => {
    const phone = { left: 60, top: 500, width: 280, height: 130 };
    const p = placeReadout(phone, 0.5, 250, 75, 390, 844);
    expect(p.top).toBe(500 - 75 - 12);
    expect(p.left).toBe(60 + 140 - 125);
  });

  it('never leaves the window', () => {
    // A chart at the very top: below it instead of above.
    const top = { left: 60, top: 20, width: 280, height: 30 };
    expect(placeReadout(top, 0.5, 250, 75, 390, 844).top).toBe(20 + 30 + 12);
    // Centred on a point near an edge (it fits beside on neither side): pushed back in.
    const nearLeft = { left: 125, top: 500, width: 10, height: 100 };
    expect(placeReadout(nearLeft, 0, 250, 75, 390, 844).left).toBe(8);
    const nearRight = { left: 260, top: 500, width: 10, height: 100 };
    expect(placeReadout(nearRight, 0, 250, 75, 390, 844).left).toBe(390 - 8 - 250);
  });
});

describe('the readout as text', () => {
  it('reads as one line, for Copy and a screen reader', () => {
    expect(
      readoutText({
        title: 'Mon 7 Dec, 07:56',
        rows: [
          { mark: 'line', label: 'Down', value: '941 Mbps', note: 'slow', warn: true },
          { label: 'Up', value: '467 Mbps' },
        ],
      }),
    ).toBe('Mon 7 Dec, 07:56, Down 941 Mbps · slow, Up 467 Mbps');
    expect(readoutText({ title: 'End of Mon 7 Dec', rows: [{ value: '$7,111.58' }] })).toBe('End of Mon 7 Dec, $7,111.58');
  });
});
