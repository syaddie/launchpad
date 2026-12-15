# The Orbit map layout

Design key `orbit`. There are no pages and no panels side by side: everything is one space with a camera in it. A star
in the middle holds the clock, the day, the search box and the trackers, and each area is a body round it. Chosen in
Settings › Layout or with ⌘K "Layout: Orbit map", per browser like every layout.

## How it works

- **Distance means need.** Each body has a pull from 0 to 1 (`web/src/orbitPull.ts`). 0.7 and up needs you today, 0.4
  and up is coming, below that can wait. The pull sets how far out it is, how big, and how brightly lit, and one line
  under the name says why (orange when something is late or broken). Only what the page already has goes in; the map
  asks the server for nothing the views don't, apart from your busking watches every five minutes.
- **The bearing never changes.** Money is always to the lower right, whatever its distance, so you learn where things
  are.
- **Landing is the view.** Zooming in on a body lands on it: the horizon rises and the real view (the same component as
  in every other layout) stands on its ground. The page takes the ground's colours while you're there.
- **Moons** are the parts of a place (Money's tabs, the server's tabs, notepads, courses). They open out with their
  names as you get near, and they're in the body's right-click menu.
- **The star's dial** is the day, noon at the top: today's events are arcs in their calendar's colour. An arc, and the
  "Next" line under the clock, fly to Calendar; the countdown line flies to You.

## Getting about

| | |
|---|---|
| Mouse | scroll to zoom on what's under the pointer, click to land, drag to look around, double-click the sky to zoom in (Shift for out), right-click for a menu |
| Landed | scroll up past the top, Esc or **Map** to leave; the small bodies in the sky go straight to the others |
| Keyboard | arrows between bodies, Enter to land, `+` `-` to zoom, `0` for the whole map, `[` `]` to the place on the left or right, and every shortcut the other layouts have |
| Touch | tap to land, pinch to zoom, drag to look around, long press for a menu; landed, pull down from the top to leave, and the other places are at the foot of the page |

Home's panels are places too, with addresses: `#calendar`, `#notepad` and `#photos`. Hiding a panel or view (Settings ›
Panels, or a body's menu) takes it off the map; ⌘K and the shortcuts still fly there.

## Where the code is

| What | Where |
|---|---|
| Where bodies go, the camera, the flight, arrow keys, colours, the dial: the maths with no page in it | `web/src/orbit.ts`, tested in `test/orbit.test.ts` |
| What needs you, and the line that says why | `web/src/orbitPull.ts` (same test) |
| Moons | `web/src/orbitMoons.ts` |
| The frame loop, pointers, wheel and keys, and the page over the canvas | `web/src/components/orbit/OrbitSpace.tsx` |
| The planets, rings, star and sky, in WebGL2 with no library | `web/src/components/orbit/planets.ts` |
| `#calendar` and the like; the busking watches | `web/src/hooks/useOrbit.ts` |
| Styles | `web/src/orbit.css` |

To add a view: give it an entry in `WORLDS` (a bearing, a surface, colours, what hides it) and a pull in `pulls()`.
TypeScript asks for the second once the first is there. `arrange()` makes room for it.

## Things to know

- The frame loop writes styles straight to the elements; React only renders when the place or the data changes. It stops
  while you're landed and still, and while the tab is hidden.
- A view is built while the camera is still flying, in slices between frames (`useDeferredValue`), so a big one doesn't
  hold the flight up. On the ground it's the view itself, with no delay. The first flight a browser ever makes can still
  catch once or twice while the browser prepares its own drawing; it keeps that for next time.
- A trackpad goes on scrolling after the fingers lift. What's left over when a flight ends is ignored until it has been
  quiet for a moment (`coast`), or landing would bounce straight back off.
- The view's scroller has a mask, for the fade at the horizon. A mask clips `position: fixed` too, so anything that
  covers the window from inside a view has to be a portal.
- Buttons, names and links are real HTML over the canvas, so the keyboard, screen readers and menus work as elsewhere.
- Without WebGL2 the bodies are plain discs, and everything else is the same.
- With less motion asked for there are no flights or drifting.
- The flight is van Wijk and Nuij's "Smooth and efficient zooming and panning" (2003).
