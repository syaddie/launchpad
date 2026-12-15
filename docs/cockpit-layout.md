# The Cockpit layout

Launchpad's default layout (design key `cockpit`): the page is a flight deck. Dark instruments are set in a matte panel,
their figures glow, and colour means something. It changes how Launchpad looks and moves, not what it does: every view,
tab, number and shortcut is where it was.

It builds on Mission ([`mission-layout.md`](mission-layout.md)): the launch clock, the source lights, and the motion of
the meters, timers and calendars are Mission's, in Cockpit's colours.

## Where the code is

| What | Where |
|---|---|
| Tokens, rail, panels, instruments, motion | `web/src/cockpit.css` (loaded last) |
| What the instruments read, and their maths | `web/src/cockpit.ts` (tested in `test/cockpit.test.ts`) |
| Drawing the instruments | `web/src/components/cockpit/Instruments.tsx` |
| The motion it shares with Mission | rules under `:is([data-design='mission'], [data-design='cockpit'])` in `web/src/mission.css` |
| Home's columns | `COCKPIT` in `web/src/layout.ts` |

## The instruments on Home

- **The horizon** sits where the sun is: each rung is ten degrees, and the line meets the wings at sunrise and sunset.
  It leans a few degrees as the pointer crosses the page.
- **The time tape** runs past its window, later above. Today's events are bars on it; the one on now, or next, is magenta.
- **The temperature tape** has the next forecast day's low to high as a bar. With no fresh reading it is crossed out and flagged, as a
  real instrument is when it loses its signal, rather than showing an old figure.
- **The day tape** marks countdowns and exams, and names the nearest.
- **The dials** are cigarettes today, study and gym sessions this week, and the PSI. The pink bug is the limit, the goal
  or your usual. A dial opens its view.
- **The warning lights** are dark until something wants you: work due or overdue, email that needs you, bills to check,
  the study timer, the server. Each opens what it's about.

Views that are switched off take their dial and lights with them.

## Colour

| Colour | Means |
|---|---|
| The accent (green, cyan or coral) | What you can read or press. Settings › Accent picks it |
| Magenta | Now, or next: the leg being flown |
| Green, amber, red | Fine, look when you can, look now |

Cockpit is always dark, so `data-mode` is always `dark`. Theme sets the cabin instead: `data-cabin='day'` is a blue-grey
panel round the same dark displays, `night` is near black.

## Type

B612, drawn for Airbus's cockpit displays. Figures use the plain face, whose digits are all one width; the mono one
(for code and the terminal) sets its colons and stops too far apart for a clock.

## Motion

Everything that moves reports something. On opening, the instruments test themselves once: needles sweep, tapes run up,
lamps light in turn. After that a needle swings when its value changes and a lamp flashes when it comes on. With less
motion asked for, nothing moves.
