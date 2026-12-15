// The Orbit map's moons: what's inside each body that you can fly straight to (a tab, a course, a notepad). They show
// as you come near one, and in its menu. A handful each: past that they'd be a list, which is what the view is for.
import { openWork } from '../../shared/learn';
import { countdownNext, sortCountdowns } from '../../shared/trackers';
import { startOfDay } from '../../shared/dates';
import type { AppState } from '../../shared/types';
import type { ServerTab } from './components/Server';
import { todayAgenda } from './components/Today';
import type { Place } from './orbit';
import { hm } from './util';

export interface Moon {
  id: string;
  name: string;
  open: () => void;
}

export interface MoonActions {
  fly: (p: Place) => void;
  openNote: (id: string) => void;
  openServerTab: (tab: ServerTab) => void;
  openMoneyTab: (tab: string) => void;
  openDigestTab: (tab: 'archive' | 'reading') => void;
  openCourse: (id: string) => void;
  openLift: (title: string) => void;
}

const MOST = 5;
// The same names as the views' own tabs. Written out, since those are in the views' code, which loads later.
const SERVER: [ServerTab, string][] = [['terminal', 'Terminal'], ['files', 'Files'], ['minecraft', 'Minecraft'], ['downloads', 'Downloads']];
const MONEY: [string, string][] = [['overview', 'Overview'], ['month', 'Month'], ['wishlist', 'Goals & wishlist'], ['subs', 'Subscriptions'], ['owed', 'Owed']];

export function orbitMoons(p: Place, data: AppState, now: Date, go: MoonActions): Moon[] {
  switch (p) {
    case 'today':
      if (!data.google.connected || !data.prefs.sources.calendar) return [];
      return todayAgenda(data, now).todays.filter((e) => e.e > now).slice(0, 4).map((e) => ({ id: e.id, name: `${hm(e.s)} ${e.title}`, open: () => go.fly('today') }));
    case 'notes':
      return data.notes.slice(0, MOST).map((n) => ({ id: n.id, name: n.name || 'Untitled', open: () => go.openNote(n.id) }));
    case 'server':
      return SERVER.map(([id, name]) => ({ id, name, open: () => go.openServerTab(id) }));
    case 'money':
      return MONEY.map(([id, name]) => ({ id, name, open: () => go.openMoneyTab(id) }));
    case 'digest':
      return [
        { id: 'archive', name: 'Archive', open: () => go.openDigestTab('archive') },
        ...(data.newsLists.saved.length ? [{ id: 'reading', name: 'Reading list', open: () => go.openDigestTab('reading') }] : []),
      ];
    case 'learn': {
      // The course with the nearest work first.
      const due = openWork(data.learn).map((a) => a.courseId);
      const rank = (id: string) => (due.indexOf(id) + 1 || 99);
      return data.learn.courses.filter((c) => !c.archived).sort((a, b) => rank(a.id) - rank(b.id)).slice(0, MOST).map((c) => ({ id: c.id, name: c.code || c.name, open: () => go.openCourse(c.id) }));
    }
    case 'training':
      return data.prefs.pinnedLifts.slice(0, MOST).map((t) => ({ id: t, name: t.replace(/ \(.*\)$/, ''), open: () => go.openLift(t) }));
    case 'you': {
      const today = startOfDay(now);
      return sortCountdowns(data.countdowns, today).filter((c) => countdownNext(c, today).days >= 0).slice(0, 4).map((c) => ({ id: c.id, name: c.title, open: () => go.fly('you') }));
    }
    default:
      return [];
  }
}
