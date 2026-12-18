import { useEffect } from 'react';
import { VIEWS } from './Rail';
import { ARCHIVED_VIEWS } from '../util';

type Row = { keys: string[][]; what: string };

/** Each row's `keys` are alternatives; the keys inside one are pressed together or one after another, as written. */
export const SHORTCUT_GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: 'Anywhere',
    rows: [
      { keys: [['⌘', 'K'], ['Ctrl', 'K']], what: 'Command palette: views, actions, “weight 72.4”, “study 45 …”' },
      { keys: [['/']], what: 'Search the web' },
      { keys: [['?']], what: 'This list' },
      { keys: [['Esc']], what: 'Close what’s open, then back to Home' },
      { keys: [['C']], what: 'Log a cigarette (with undo)' },
      { keys: [['M']], what: 'You: today’s mood' },
      { keys: [['D']], what: 'Today’s digest, and back' },
    ],
  },
  {
    title: 'Go to a view',
    rows: [
      ...VIEWS.map((v) => ({ keys: [['G', v.letter]], what: v.name })),
    ],
  },
  {
    title: 'Orbit map',
    rows: [
      { keys: [['←'], ['→'], ['↑'], ['↓']], what: 'Move between places; Tab takes them by what needs you most' },
      { keys: [['Enter']], what: 'Fly to the one picked' },
      { keys: [['+'], ['−']], what: 'Zoom in and out' },
      { keys: [['0']], what: 'Show the whole map' },
      { keys: [['['], [']']], what: 'Landed: fly to the place on the left or right' },
      { keys: [['Esc']], what: 'Landed: back up to the map' },
    ],
  },
  {
    title: 'Search and the palette',
    rows: [
      { keys: [['↑'], ['↓']], what: 'Move through the results' },
      { keys: [['Enter']], what: 'Open the one picked' },
      { keys: [['Esc']], what: 'Close' },
    ],
  },
  {
    title: 'Money spreadsheet',
    rows: [
      { keys: [['Enter'], ['↓']], what: 'Next row, same column' },
      { keys: [['Shift', 'Enter'], ['↑']], what: 'Previous row, same column' },
      { keys: [['Esc']], what: 'Leave the cell' },
    ],
  },
  ...(ARCHIVED_VIEWS.has('server')
    ? []
    : [
        {
          title: 'Server',
          rows: [
            { keys: [['⌘', 'S'], ['Ctrl', 'S']], what: 'Save the file being edited' },
            { keys: [['Ctrl', 'Shift', 'C']], what: 'Terminal: copy the selection' },
            { keys: [['Ctrl', 'Shift', 'V']], what: 'Terminal: paste' },
          ],
        },
      ]),
];

/** A row's keys: "G then H", "⌘ K or Ctrl K", "1 – 9" for a range. */
function Keys({ keys }: { keys: string[][] }) {
  const range = keys.length === 2 && keys.every((k) => k.length === 1) && /^\d+$/.test(keys[0][0]) && /^\d+$/.test(keys[1][0]);
  const between = range ? '–' : 'or';
  const sep = (combo: string[]) => (combo[0] === 'G' && combo.length === 2 ? 'then' : '');
  return (
    <span className="shortcut-keys">
      {keys.map((combo, i) => (
        <span key={i} className="shortcut-combo">
          {i > 0 && <span className="shortcut-or">{between}</span>}
          {combo.map((k, j) => (
            <span key={j} className="shortcut-combo">
              {j > 0 && sep(combo) && <span className="shortcut-or">{sep(combo)}</span>}
              <kbd className="kbd">{k}</kbd>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

/** Every keyboard shortcut in one place, opened with ? (and from ⌘K). */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    // Capture, so Esc closes this before the page's own Esc goes back to Home.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <>
      <div className="scrim palette-scrim" onClick={onClose} />
      <div className="popover palette shortcuts" role="dialog" aria-label="Keyboard shortcuts" aria-modal="true">
        <div className="shortcuts-head">
          <h2>Keyboard shortcuts</h2>
          <button className="icon-btn md" aria-label="Close" onClick={onClose} autoFocus>
            <i className="ph-duotone ph-x" />
          </button>
        </div>
        <div className="shortcuts-body">
          {SHORTCUT_GROUPS.map((g) => (
            <section key={g.title} className="shortcuts-group">
              <h3>{g.title}</h3>
              {g.rows.map((r) => (
                <div key={r.what} className="shortcut-row">
                  <span className="shortcut-what">{r.what}</span>
                  <Keys keys={r.keys} />
                </div>
              ))}
            </section>
          ))}
        </div>
        <div className="palette-foot">Single-letter keys work when you’re not typing in a box.</div>
      </div>
    </>
  );
}
