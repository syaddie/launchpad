import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { WebSocketServer } from 'ws';
import { accessGate, makeAccess } from './access';
import { config, googleConfigured } from './config';
import { authUrl, completeTask, createEvent, createTask, deleteTask, exchangeCode, GoogleError, modifyEmails, moveTask, revoke, updateTask } from './google';
import { asTab, checkDb, docVersion, store, updatePackages } from './store';
import { copyDailyToDrive, copyToDriveNow, driveOn } from './drive';
import { health } from './health';
import { dbSnapshot, describeRestored, exportBackup, readBackupUpload, restoreBackup, RestoreError, zipBackup } from './backup';
import { listSnapshots, removeSnapshot, snapshotBackup, snapshotFile, startSnapshots, takeSnapshot } from './snapshots';
import { cleanCountdowns, cleanMood, cleanPrefs, cleanSnippet, isStr, isYmd, MAX_SNIPPETS, validBookmarks, validNotes } from './clean';
import { answerRecall, askCard, DigestError, markCard, swapCard } from './digest';
import { checkLinks, favicon } from './bookmarks';
import { keepVersion, MAX_NOTE_IMAGE, readNoteImage, recordVersions, writeNoteImage } from './notes';
import { bumpOpen, cleanOpens } from '../../shared/bookmarks';
import { sameUrl } from '../../shared/news';
import { searchArchive } from '../../shared/digest';
import { eventStream, tabOf } from './events';
import { recentSmokes, state, stateFor } from './state';
import { MAX_PHOTOS, MAX_PHOTO_BYTES, readPhoto, removePhotoFile, sniffImage, writePhoto } from './photos';
import { isRunning, newPackage, refreshPackage, refreshSummaries, refreshWeather, runAllGoogle, runIfStale, runSource, signOutGoogle, startScheduler } from './sync';
import { attachTerminal, cleanPath, FileError, listDir, makeDir, MAX_TEXT, readFileStream, readText, rename, sftpSession, shellInfo, trustHostKey, abandonUpload, uploadPiece, UPLOAD_CHUNK, writeText } from './shell';
import { downloadHeaders, etagOf, ifRangeOk, inlineHeaders, parseRange, rangeHeaders } from './fileserve';
import { cleanPaths, deleteItems, emptyTrash, listTrash, restoreItems, trashPaths } from './trash';
import { checkCompress, checkExtract, compressPaths, extractArchive } from './archive';
import { cancelJob, dismissJob, listJobs, startJob } from './filejobs';
import { deleteForGood, folderSizes, takeTicket, transfer, zipTicket } from './fileops';
import { zipPaths } from './zipstream';
import { cancelSearch, cleanQuery, searchFiles } from './filesearch';
import { serverStats, startSampler } from './system';
import { cleanMcServer, diagnose, findMc, listCrashes, MAX_MC, mcStatuses, readCrash, readLog, sendCommand, serverFacts, startMcWatch, startServer } from './minecraft';
import { meters, playerAction, players } from './mc-players';
import { backups, deleteBackup, dismissJob as dismissMcJob, startBackup, startRestore } from './mc-backups';
import { explainLog, explainStatus } from './explain';
import { cancelDownload, clearDownloads, listDownloads, startDownload } from './downloads';
import { instagramInfo, signInInstagram, signOutInstagram, startInstagram } from './instagram';
import { parseInstagram } from '../../shared/instagram';
import { addTorrentFile, addTorrentLinks, MAX_TORRENT_FILE, QbitError, setFilePriority, setRatio, setSpeedCaps, setTurtle, startTorrentWatch, torrentAction, torrentFiles, torrentOptions, torrents } from './qbit';
import { startVideo, videoInfo, videoSite } from './ytdlp';
import { wantsVideo } from '../../shared/video';
import { containerLogs, DockerError, restartContainer } from './docker';
import { diskHealth } from './disks';
import { startCleanup } from './cleanup';
import { alertsInfo, sendTest, setTopicUrl } from './notify';
import { startAlerts } from './alerts';
import { startMcAlerts } from './mc-alerts';
import { startUnpacking, unpackRecords } from './unpack';
import { addPlace, addWatch, editPlaces, guestNacStatus, lookupPlace, NacError, nacStatus, rawNacStatus, removeWatch, requestNacCheck, startNac } from './nac';
import { CARRIERS, detectCarrier } from '../../shared/carriers';
import { cleanLearn } from '../../shared/learn';
import { cleanMoney } from '../../shared/money';
import { cleanAsk, MAX_SPAN_DAYS, statementContext } from './statement';
import { MAX_KG, MIN_KG, cleanKg, cleanTraining } from '../../shared/training';
import { refreshLearnNote } from './learn';
import { refreshReviewNote, startReviewNotes } from './review';
import { cleanCraving } from '../../shared/trackers';
import { refreshTraining } from './training';
import { ask, MAX_ASK } from './ask';
import { claudeEnabled } from './claude';
import { shellAskRequest, shellAskStatus } from './shellask';
import { summariseUsage } from '../../shared/claudeUsage';
import type { DownloadsInfo, GuestMusic, Mood, NewsLists, Package, Photo, Prefs, SavedDoc, SourceKey } from '../../shared/types';
import { knownDesign, knownTheme } from '../../shared/types';

const app = new Hono();

// ---------- Cloudflare Access (optional) ----------

// Who's asking (access.ts): your own sign-in reaches everything; a music-only one (CF_ACCESS_MUSIC_AUD)
// gets the Music-only page and its two API routes, and nothing else.
const access = makeAccess(config.access);
const accessOn = access.on;

/** The Music-only page (web/guest.html), read once it's asked for. Null without a built web app (development). */
let guestPage: string | null | undefined;
function guestHtml(): string | null {
  if (guestPage === undefined) {
    const file = path.join(config.webDir, 'guest.html');
    guestPage = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  }
  return guestPage;
}

if (accessOn) app.use('*', accessGate(access, guestHtml));

// Docker's HEALTHCHECK restarts the container when this fails, so it only checks what a restart could fix: the database.
// It skips Cloudflare Access, so it says nothing about what went wrong; /api/health does.
app.get('/healthz', (c) => (checkDb() ? c.text('database unavailable', 503) : c.text('ok')));

// Writes are credited to the tab that sent them, so /api/events doesn't send that tab its own change back.
app.use('/api/*', (c, next) => asTab(tabOf(c.req.header('x-launchpad-tab')), next));

/** Changes as they happen; see events.ts. */
app.get('/api/events', (c) => eventStream(c));

// ---------- state ----------

/** Everything, or with `keys` (store keys the change stream named) just the parts they feed. */
app.get('/api/state', (c) => {
  const keys = c.req.query('keys');
  return c.json(keys ? stateFor(keys.split(',').filter(Boolean)) : state());
});

// ---------- bookmarks, notes, prefs ----------

/**
 * A whole-document save says, in X-Base-Version, which version the page's copy started from.
 * When another tab or device has saved since, it's refused with the current copy, which the
 * page merges its edits into (shared/merge.ts) and saves again. A save without the header
 * (a tab closing mid-save, or a page from before this) simply wins, as before.
 */
function staleSave(c: Context, key: SavedDoc, current: () => unknown): Response | null {
  const base = c.req.header('x-base-version');
  if (base === undefined || base === docVersion(key)) return null;
  return c.json({ error: 'Changed on another device', conflict: true, version: docVersion(key), value: current() }, 409);
}
const saved = (c: Context, key: SavedDoc) => c.json({ ok: true, version: docVersion(key) });

app.put('/api/bookmarks', async (c) => {
  const body = await c.req.json();
  if (!validBookmarks(body)) return c.json({ error: 'Invalid bookmarks' }, 400);
  const stale = staleSave(c, 'bookmarks', store.bookmarks);
  if (stale) return stale;
  store.setBookmarks(body);
  return saved(c, 'bookmarks');
});

/** A bookmark was opened (from a tile, the search box, ⌘K or 1–9): counted for ranking results. */
app.post('/api/bookmarks/:id/opened', (c) => {
  const id = c.req.param('id');
  const ids = new Set(store.bookmarks().flatMap((g) => g.items.map((b) => b.id)));
  if (!ids.has(id)) return c.json({ error: 'Not found' }, 404);
  const opens = cleanOpens(store.bookmarkOpens(), ids);
  opens[id] = bumpOpen(opens[id]);
  store.setBookmarkOpens(opens);
  return c.json({ ok: true });
});

/** Check every bookmark for ones that no longer open. Runs in the background; the page hears when it's done. */
app.post('/api/bookmarks/check', (c) => {
  checkLinks();
  return c.json({ ...store.linkCheck(), running: true });
});

/** A bookmarked site's icon, kept on the server (see bookmarks.ts). */
app.get('/api/favicon', async (c) => {
  const host = c.req.query('host') ?? '';
  const icon = /^[a-z0-9.\-[\]:]{1,260}$/i.test(host) ? await favicon(host) : null;
  if (!icon) return c.body(null, 404, { 'Cache-Control': 'private, max-age=3600' });
  return c.body(new Uint8Array(icon.bytes), 200, {
    'Content-Type': icon.mime,
    'Cache-Control': 'private, max-age=604800',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened on its own can't run anything.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

app.put('/api/notes', async (c) => {
  const body = await c.req.json();
  if (!validNotes(body)) return c.json({ error: 'Invalid notes' }, 400);
  const stale = staleSave(c, 'notes', store.notes);
  if (stale) return stale;
  recordVersions(store.notes(), body);
  store.setNotes(body);
  return saved(c, 'notes');
});

/** A notepad's earlier versions, newest first. */
app.get('/api/notes/:id/history', (c) => c.json(store.noteHistory()[c.req.param('id')] ?? []));

/** Keep the notepad's text as it is now among its versions (the page does this before putting back an older one). */
app.post('/api/notes/:id/history', (c) => c.json(keepVersion(c.req.param('id'))));

/** An image pasted or dropped into a note. Its file is removed a week after no note shows it any more. */
app.post(
  '/api/note-images',
  bodyLimit({ maxSize: MAX_NOTE_IMAGE, onError: (c) => c.json({ error: 'That image is over 10 MB.' }, 413) }),
  async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!sniffImage(bytes)) return c.json({ error: 'Use a JPEG, PNG, WebP or GIF image.' }, 415);
    return c.json({ id: writeNoteImage(bytes) });
  },
);

app.get('/api/note-images/:id', (c) => {
  const img = readNoteImage(c.req.param('id'));
  if (!img) return c.json({ error: 'Not found' }, 404);
  // Ids are never reused, so the browser can keep an image for good.
  return c.body(new Uint8Array(img.bytes), 200, {
    'Content-Type': img.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
});

app.put('/api/prefs', async (c) => {
  const body = (await c.req.json()) as Partial<Prefs>;
  const prev = store.prefs();
  const next = cleanPrefs(body, prev);
  store.setPrefs(next);
  // A source switched back on should sync straight away.
  for (const k of ['calendar', 'tasks', 'gmail'] as const) {
    if (next.sources[k] && !prev.sources[k]) runSource(k);
  }
  const inboxOn = (p: Prefs) => p.sources.gmail && !p.hidden.includes('view:inbox');
  if (inboxOn(next) && !inboxOn(prev)) runSource('inbox');
  if (next.driveBackup && !prev.driveBackup) copyDailyToDrive();
  // A new area should show straight away; the page refreshes after saving.
  if (next.weatherArea && next.weatherArea !== prev.weatherArea) await refreshWeather();
  return c.json(next);
});

// ---------- phone alerts (notify.ts, alerts.ts) ----------

// The test sends to an outside address, so a page from another site can't ask for it.
app.use('/api/alerts/*', async (c, next) => (foreignOrigin(c.req.header('origin'), c.req.header('host')) ? c.json({ error: 'Cross-site request refused' }, 403) : next()));
app.use('/api/alerts', async (c, next) => (foreignOrigin(c.req.header('origin'), c.req.header('host')) ? c.json({ error: 'Cross-site request refused' }, 403) : next()));

/** Where alerts go and how sending is going. The topic isn't in the page's state, so Settings › Alerts asks for it here. */
app.get('/api/alerts', (c) => c.json(alertsInfo()));

app.put('/api/alerts', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    setTopicUrl(body.topicUrl);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  return c.json(alertsInfo());
});

app.post('/api/alerts/test', async (c) => {
  try {
    await sendTest();
  } catch (e) {
    // Not 502: the page reads that as Launchpad itself being down.
    return c.json({ error: (e as Error).message }, 422);
  }
  return c.json(alertsInfo());
});

// ---------- the daily digest ----------

async function digestReply(c: Context, run: () => void | Promise<void>): Promise<Response> {
  try {
    await run();
    return c.json(stateFor(['digest']));
  } catch (e) {
    return e instanceof DigestError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 422);
  }
}

/** Star a lesson, say it was too basic or too deep, or answer its quick check. */
app.patch('/api/digest/cards/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  return digestReply(c, () => markCard(c.req.param('id'), b));
});

/** Today's lesson on that subject, on a different concept. Not 502 when Claude fails: the page reads that as Launchpad being down. */
app.post('/api/digest/cards/:id/swap', async (c) => {
  if (!claudeEnabled()) return c.json({ error: 'The digest needs ANTHROPIC_API_KEY on the server.' }, 400);
  return digestReply(c, () => swapCard(c.req.param('id')));
});

/** A follow-up question on a lesson. The lesson comes back too: older ones aren't in the page's state. */
app.post('/api/digest/cards/:id/ask', async (c) => {
  if (!claudeEnabled()) return c.json({ error: 'Follow-up questions need ANTHROPIC_API_KEY on the server.' }, 400);
  const b = await c.req.json().catch(() => ({}));
  try {
    const lesson = await askCard(c.req.param('id'), b.question);
    return c.json({ ...stateFor(['digest']), lesson });
  } catch (e) {
    return e instanceof DigestError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 422);
  }
});

/** An answer to today's Quick recall question. */
app.post('/api/digest/recall', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (!isStr(b.cardId)) return c.json({ error: 'Which question?' }, 400);
  return digestReply(c, () => answerRecall(b.cardId, b.choice));
});

/** Past lessons: words to find, a subject, starred only, and where to carry on from. */
app.get('/api/digest/archive', (c) => {
  const q = c.req.query();
  return c.json(
    searchArchive(store.digest(), {
      q: (q.q ?? '').slice(0, 200),
      subject: q.subject ? q.subject.slice(0, 100) : undefined,
      starred: q.starred === '1',
      offset: Number(q.offset) || 0,
      limit: Number(q.limit) || 40,
    }),
  );
});

// ---------- the reading list kept from the old News view ----------

const updateLists = (fn: (l: NewsLists) => NewsLists) => {
  store.setNewsLists(fn(store.newsLists()));
  return store.newsLists();
};

/** Keep a story or headline to read later. Saving one already there leaves it as it is. */
app.post('/api/news/saved', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (!isStr(b.url) || !/^https?:\/\//i.test(b.url) || !isStr(b.title)) return c.json({ error: 'A title and a web address are needed.' }, 400);
  return c.json(
    updateLists((l) => (l.saved.some((s) => sameUrl(s.url, b.url) && !s.readAt)
      ? l
      : {
          ...l,
          saved: [
            { id: randomBytes(8).toString('hex'), title: b.title, url: b.url, source: isStr(b.source) ? b.source : '', topic: isStr(b.topic) ? b.topic : '', summary: isStr(b.summary) ? b.summary : '', savedAt: new Date().toISOString(), readAt: null },
            ...l.saved.filter((s) => !sameUrl(s.url, b.url)),
          ],
        })),
  );
});

/** Mark a saved story read, or not read again. */
app.patch('/api/news/saved/:id', async (c) => {
  const id = c.req.param('id');
  const b = await c.req.json().catch(() => ({}));
  const readAt = b.read === true ? new Date().toISOString() : null;
  return c.json(updateLists((l) => ({ ...l, saved: l.saved.map((s) => (s.id === id ? { ...s, readAt } : s)) })));
});

app.delete('/api/news/saved/:id', (c) => {
  const id = c.req.param('id');
  return c.json(updateLists((l) => ({ ...l, saved: l.saved.filter((s) => s.id !== id) })));
});

// ---------- tasks ----------

app.post('/api/tasks', async (c) => {
  const { listId, title, due, notes, parent } = await c.req.json();
  if (!isStr(listId) || !isStr(title) || !title.trim()) return c.json({ error: 'listId and title are required' }, 400);
  const task = await createTask(listId, title.trim().slice(0, 1000), isYmd(due) ? due : null, {
    notes: isStr(notes) ? notes.slice(0, 8000) : undefined,
    parent: isStr(parent) && parent ? parent : undefined,
  });
  const cache = store.tasks();
  store.setTasks({ ...cache, tasks: [task, ...cache.tasks] });
  return c.json(task);
});

app.post('/api/tasks/:listId/:taskId/complete', async (c) => {
  const { listId, taskId } = c.req.param();
  await completeTask(listId, taskId);
  const cache = store.tasks();
  store.setTasks({ ...cache, tasks: cache.tasks.filter((t) => t.id !== taskId) });
  return c.json({ ok: true });
});

/** A new title or due date (null clears it). */
app.patch('/api/tasks/:listId/:taskId', async (c) => {
  const { listId, taskId } = c.req.param();
  const { title, due } = await c.req.json();
  const patch: { title?: string; due?: string | null } = {};
  if (isStr(title) && title.trim()) patch.title = title.trim().slice(0, 1000);
  if (due === null || isYmd(due)) patch.due = due;
  if (!Object.keys(patch).length) return c.json({ error: 'Nothing to change' }, 400);
  const task = await updateTask(listId, taskId, patch);
  const cache = store.tasks();
  store.setTasks({ ...cache, tasks: cache.tasks.map((t) => (t.id === taskId ? { ...t, ...task, parent: t.parent } : t)) });
  return c.json(task);
});

/** To another list, subtasks and all. A sync afterwards picks up what Google made of them. */
app.post('/api/tasks/:listId/:taskId/move', async (c) => {
  const { listId, taskId } = c.req.param();
  const { toList } = await c.req.json();
  if (!isStr(toList) || !store.tasks().lists.some((l) => l.id === toList)) return c.json({ error: 'Unknown list' }, 400);
  const task = await moveTask(listId, taskId, toList);
  const cache = store.tasks();
  store.setTasks({
    ...cache,
    tasks: cache.tasks.map((t) => (t.id === taskId ? { ...task, parent: undefined } : t.parent === taskId ? { ...t, listId: toList } : t)),
  });
  runSource('tasks');
  return c.json(task);
});

/** The task and its subtasks. The page waits out its undo before calling this. */
app.delete('/api/tasks/:listId/:taskId', async (c) => {
  const { listId, taskId } = c.req.param();
  const subtasks = store.tasks().tasks.filter((t) => t.parent === taskId);
  for (const t of subtasks) await deleteTask(listId, t.id).catch(() => {});
  await deleteTask(listId, taskId);
  const cache = store.tasks();
  store.setTasks({ ...cache, tasks: cache.tasks.filter((t) => t.id !== taskId && t.parent !== taskId) });
  return c.json({ ok: true });
});

// ---------- calendar ----------

/** A new event: all day with YYYY-MM-DD dates (end exclusive), or timed with ISO date-times. */
app.post('/api/calendar/events', async (c) => {
  const { calendarId, title, allDay, start, end } = await c.req.json();
  const cal = store.calendar();
  if (!isStr(calendarId) || !cal.calendars.some((x) => x.id === calendarId)) return c.json({ error: 'Pick a calendar.' }, 400);
  if (!isStr(title) || !title.trim()) return c.json({ error: 'The event needs a title.' }, 400);
  const ok = allDay === true ? isYmd(start) && isYmd(end) && start < end : isStr(start) && isStr(end) && !Number.isNaN(Date.parse(start)) && Date.parse(start) < Date.parse(end);
  if (!ok) return c.json({ error: 'That start and end don’t make sense.' }, 400);
  const ev = await createEvent(calendarId, { title: title.trim().slice(0, 500), allDay: allDay === true, start, end });
  const fresh = store.calendar();
  store.setCalendar({ ...fresh, events: [...fresh.events, ev].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)) });
  return c.json(ev);
});

// ---------- inbox actions ----------

const INBOX_CHANGES = {
  archive: { remove: ['INBOX'] },
  unarchive: { add: ['INBOX'] },
  read: { remove: ['UNREAD'] },
  unread: { add: ['UNREAD'] },
} as const;

/** Archive or mark read (and their undos) in Gmail, then in the cached inbox so the digest and counts change at once. */
app.post('/api/inbox/modify', async (c) => {
  const { ids, action } = await c.req.json();
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(isStr) || !Object.hasOwn(INBOX_CHANGES, action)) return c.json({ error: 'ids and action are required' }, 400);
  const change = INBOX_CHANGES[action as keyof typeof INBOX_CHANGES];
  await modifyEmails(ids, { add: 'add' in change ? [...change.add] : [], remove: 'remove' in change ? [...change.remove] : [] });
  const inbox = store.inbox();
  const set = new Set<string>(ids);
  const at = new Date().toISOString();
  if (action === 'read' || action === 'unread') {
    const unread = action === 'unread';
    store.setInbox({
      ...inbox,
      emails: inbox.emails.map((e) => (set.has(e.id) ? { ...e, unread } : e)),
      marks: { ...inbox.marks, ...Object.fromEntries(ids.map((id: string) => [id, { unread, at }])) },
    });
  } else {
    const archived = inbox.archived.filter((id) => !set.has(id));
    store.setInbox({ ...inbox, archived: action === 'archive' ? [...archived, ...ids] : archived });
  }
  return c.json({ ok: true });
});

// ---------- bills from email ----------

/** Keep (the page has already added it to Money) or Dismiss: either way it's not suggested again. */
app.delete('/api/bills/:id', (c) => {
  const id = c.req.param('id');
  store.setBills(store.bills().filter((b) => b.id !== id));
  return c.json({ ok: true });
});

// ---------- packages ----------

app.post('/api/packages', async (c) => {
  const body = await c.req.json();
  const number = isStr(body.number) ? body.number.replace(/\s+/g, '').toUpperCase() : '';
  const carrier = isStr(body.carrier) && body.carrier ? body.carrier : detectCarrier(number);
  if (!number || !carrier) return c.json({ error: 'A tracking number and carrier are required' }, 400);
  const existing = store.packages().find((p) => p.number === number);
  // Two items can ship under one number, so say so rather than quietly relabelling the one that's there.
  if (existing && !existing.archived && !existing.isNew) {
    return c.json({ error: `Already added as “${existing.label}”. Items shipped together share a tracking number.` }, 409);
  }
  let id: string;
  if (existing) {
    id = existing.id;
    updatePackages((pkgs) => pkgs.map((p) => (p.id === id ? { ...p, archived: false, isNew: false, label: body.label?.trim() || p.label } : p)));
  } else {
    const pkg = newPackage({ number, carrier, label: (isStr(body.label) && body.label.trim()) || `${carrier} parcel`, source: 'manual' });
    id = pkg.id;
    updatePackages((pkgs) => [pkg, ...pkgs]);
  }
  await refreshPackage(id).catch(() => {});
  return c.json(store.packages().find((p) => p.id === id));
});

app.patch('/api/packages/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const patch: Partial<Package> = {};
  if (isStr(body.label)) patch.label = body.label;
  if (typeof body.isNew === 'boolean') patch.isNew = body.isNew;
  if (typeof body.archived === 'boolean') patch.archived = body.archived;
  const pkgs = updatePackages((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const pkg = pkgs.find((p) => p.id === id);
  return pkg ? c.json(pkg) : c.json({ error: 'Not found' }, 404);
});

app.post('/api/packages/:id/refresh', async (c) => {
  await refreshPackage(c.req.param('id')).catch(() => {});
  return c.json(store.packages().find((p) => p.id === c.req.param('id')) || null);
});

// ---------- countdowns, cigarettes, mood ----------

app.put('/api/countdowns', async (c) => {
  const body = await c.req.json();
  if (!Array.isArray(body)) return c.json({ error: 'Expected a list of countdowns' }, 400);
  const list = cleanCountdowns(body);
  store.setCountdowns(list);
  return c.json(list);
});

/** Log a cigarette now (or at `at`, for one logged late). Returns the recent log. */
app.post('/api/smokes', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const at = isStr(body.at) && !Number.isNaN(Date.parse(body.at)) ? new Date(body.at) : new Date();
  if (at.getTime() > Date.now() + 60_000) return c.json({ error: 'That time is in the future' }, 400);
  store.setSmokes([...store.smokes(), at.toISOString()].sort());
  return c.json(recentSmokes());
});

/** Undo: remove one logged cigarette, by its time, or the latest one. */
app.delete('/api/smokes', async (c) => {
  const at = c.req.query('at');
  const list = store.smokes();
  // The page undoes with the time it logged locally, which can be a moment off the server's.
  const near = (s: string) => Math.abs(Date.parse(s) - Date.parse(at!));
  let i = at ? list.lastIndexOf(at) : list.length - 1;
  if (at && i < 0) {
    const best = list.reduce((b, s, j) => (near(s) < 120_000 && (b < 0 || near(s) < near(list[b])) ? j : b), -1);
    i = best;
  }
  if (i >= 0) store.setSmokes([...list.slice(0, i), ...list.slice(i + 1)]);
  return c.json(recentSmokes());
});

/** Set a day's mood; level 0 clears it. */
app.put('/api/moods/:date', async (c) => {
  const date = c.req.param('date');
  if (!isYmd(date)) return c.json({ error: 'Expected a YYYY-MM-DD date' }, 400);
  const body = (await c.req.json()) as Partial<Mood>;
  const moods = { ...store.moods() };
  const mood = cleanMood(body, moods[date]?.note ?? '');
  if (!mood) delete moods[date];
  else moods[date] = mood;
  store.setMoods(moods);
  return c.json(moods);
});

/** Add a craving that wasn't acted on, or change one, by its id. Returns every craving. */
app.put('/api/cravings/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const craving = cleanCraving({ ...body, id: c.req.param('id') });
  if (!craving) return c.json({ error: 'Expected a craving with a time that isn’t in the future' }, 400);
  const list = store.cravings().filter((x) => x.id !== craving.id);
  store.setCravings([...list, craving].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));
  return c.json(store.cravings());
});

/** Remove a craving (undo). Returns every craving. */
app.delete('/api/cravings/:id', (c) => {
  const list = store.cravings();
  const next = list.filter((x) => x.id !== c.req.param('id'));
  if (next.length !== list.length) store.setCravings(next);
  return c.json(next);
});

/** Log body weight for a day; `kg` of 0 or null removes it. Returns every entry. */
app.put('/api/weights/:date', async (c) => {
  const date = c.req.param('date');
  if (!isYmd(date)) return c.json({ error: 'Expected a YYYY-MM-DD date' }, 400);
  const body = (await c.req.json().catch(() => ({}))) as { kg?: unknown };
  const weights = { ...store.weights() };
  if (body.kg === 0 || body.kg === null) delete weights[date];
  else {
    const kg = cleanKg(body.kg);
    if (kg === null) return c.json({ error: `Expected a weight between ${MIN_KG} and ${MAX_KG} kg` }, 400);
    weights[date] = kg;
  }
  store.setWeights(weights);
  return c.json(weights);
});

// ---------- money ----------

/** The whole tracker (starting balance, entries) and wishlist; the page works out the balances. */
app.put('/api/money', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: 'That’s too much to save at once.' }, 413) }), async (c) => {
  const body = await c.req.json();
  if (!body || typeof body !== 'object' || !Array.isArray(body.entries)) return c.json({ error: 'Invalid money tracker' }, 400);
  const stale = staleSave(c, 'money', store.money);
  if (stale) return stale;
  store.setMoney(cleanMoney(body));
  return saved(c, 'money');
});

/**
 * For importing a bank statement: busking sessions and bill emails in its dates, and Claude's
 * names for its shops. The page reads the statement itself and sends only the dates and shops.
 */
app.post('/api/money/statement', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'That statement has too many shops to look up at once.' }, 413) }), async (c) => {
  const ask = cleanAsk(await c.req.json().catch(() => null));
  if (!ask) return c.json({ error: `Expected the statement’s first and last day, at most ${MAX_SPAN_DAYS} days apart` }, 400);
  return c.json(await statementContext(ask));
});

// ---------- training ----------

/** Every workout, as the page has them after reading Hevy's export (or undoing that). It replaces what's here. */
app.put('/api/training', bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: 'That’s too many workouts to save at once.' }, 413) }), async (c) => {
  const body = await c.req.json();
  if (!body || typeof body !== 'object' || !Array.isArray(body.workouts)) return c.json({ error: 'Invalid workouts' }, 400);
  const training = cleanTraining(body);
  store.setTraining(training);
  // Claude labels new exercises in the background; the page waits for them with the route below.
  refreshTraining();
  return c.json(training);
});

/** Wait for new exercises to be labelled, then send the whole state. */
app.post('/api/training/refresh', async (c) => {
  await refreshTraining();
  return c.json(state());
});

// ---------- learn ----------

/** Courses, their graded work, study sessions, learning on the side and the timer, all at once. */
app.put('/api/learn', bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: 'That’s too much to save at once.' }, 413) }), async (c) => {
  const body = await c.req.json();
  if (!body || typeof body !== 'object' || !Array.isArray(body.courses)) return c.json({ error: 'Invalid learn data' }, 400);
  const stale = staleSave(c, 'learn', store.learn);
  if (stale) return stale;
  store.setLearn(cleanLearn(body));
  return saved(c, 'learn');
});

/** Write the note on the week ahead when today's isn't written yet (or again, with ?force=1), then send the whole state. */
app.post('/api/learn/refresh', async (c) => {
  await refreshLearnNote(c.req.query('force') === '1');
  return c.json(state());
});

// ---------- review ----------

/** Write Claude's recap of the week starting ?week=YYYY-MM-DD again, then send the whole state. */
app.post('/api/review/refresh', async (c) => {
  const week = c.req.query('week');
  if (!isYmd(week)) return c.json({ error: 'Expected a YYYY-MM-DD week' }, 400);
  // A failure is kept on the recap state, which the page shows.
  await refreshReviewNote(week, true).catch(() => {});
  return c.json(state());
});

// ---------- Claude: ⌘K's Ask Launchpad, the usage meter ----------

/** What's typed in ⌘K → one checked action and how to say it. Nothing is done until the page sends it. */
app.post('/api/ask', async (c) => {
  if (!claudeEnabled()) return c.json({ error: 'Add an Anthropic API key on the server to use Ask Launchpad.' }, 400);
  const body = await c.req.json().catch(() => null);
  const typed = isStr(body?.text) ? body.text.trim() : '';
  if (!typed) return c.json({ error: 'Type what you want to do.' }, 400);
  if (typed.length > MAX_ASK) return c.json({ error: `That’s over ${MAX_ASK} characters.` }, 400);
  return c.json(await ask(typed));
});

/** This month and last month per feature, the last 30 days, and the budget. */
app.get('/api/claude/usage', (c) => c.json({ enabled: claudeEnabled(), budget: store.prefs().claudeBudget ?? 0, ...summariseUsage(store.claudeUsage(), new Date()) }));

// ---------- server health ----------

/** The database, the daily copies, Drive and every sync, with what's wrong. */
app.get('/api/health', (c) => c.json(health()));

const speedInfo = () => ({ tests: store.speedTests(), running: isRunning('speedtest') });

app.get('/api/server', async (c) => c.json(await serverStats(c.req.query('iface'), speedInfo())));

// Restarts and SMART reads act on the server, so a page from another site can't ask for them.
app.use('/api/server/*', async (c, next) => (foreignOrigin(c.req.header('origin'), c.req.header('host')) ? c.json({ error: 'Cross-site request refused' }, 403) : next()));

/** A container's last lines (?tail=), or only those since a line's timestamp (?since=), for following along. */
app.get('/api/server/containers/:id/logs', async (c) => c.json(await containerLogs(c.req.param('id'), c.req.query('tail'), c.req.query('since'))));

/** Explain the end of a container's log. The page sends the name it shows, for Claude's context. */
app.post('/api/server/containers/:id/explain', async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { name?: unknown };
  const name = typeof body.name === 'string' && /^[\w./-]{1,128}$/.test(body.name) ? body.name : 'a Docker container';
  const lines = await containerLogs(c.req.param('id'), 1000, undefined);
  return c.json(await explainLog(`the Docker container ${name}`, lines.map((l) => (l.stream === 'err' ? '[stderr] ' : '') + l.text).join('\n')));
});

/** The only change Launchpad makes to Docker; see docker.ts. */
app.post('/api/server/containers/:id/restart', async (c) => {
  await restartContainer(c.req.param('id'));
  return c.json({ ok: true });
});

/** The disks' SMART health, read at most every 30 minutes, or now with /refresh. */
app.get('/api/server/disks', async (c) => c.json(await diskHealth()));
app.post('/api/server/disks/refresh', async (c) => c.json(await diskHealth(true)));

/** Start a speed test now; it takes 10–30 s, so this returns at once and the page polls. */
app.post('/api/speedtest', (c) => {
  runSource('speedtest', true);
  return c.json(speedInfo());
});

// ---------- terminal and files ----------

/** Browsers send Origin with WebSockets and writes. One from another site is refused, so a page elsewhere can't drive the shell or change files. */
function foreignOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return false;
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

for (const p of ['/api/shell/*', '/api/files/*', '/api/backup', '/api/backup/*', '/api/minecraft', '/api/minecraft/*', '/api/downloads', '/api/downloads/*', '/api/torrents', '/api/torrents/*']) {
  app.use(p, async (c, next) => (foreignOrigin(c.req.header('origin'), c.req.header('host')) ? c.json({ error: 'Cross-site request refused' }, 403) : next()));
}

/**
 * Switched off by the owner: anything that moves a file's bytes to or from the browser (upload, download,
 * zip, preview), and starting new link downloads or torrents. Lists, cancelling and the rest still work.
 * Delete this block to turn them back on.
 */
const OFF: [method: string, path: string][] = [
  ['POST', '/api/files/upload'],
  ['POST', '/api/files/upload/*'],
  ['GET', '/api/files/download'],
  ['GET', '/api/files/preview'],
  ['POST', '/api/files/zip'],
  ['GET', '/api/files/zip/*'],
  ['POST', '/api/downloads'],
  ['POST', '/api/torrents'],
  ['POST', '/api/torrents/file'],
];
for (const [method, p] of OFF) {
  app.on(method, p, (c) => c.json({ error: 'Uploads and downloads are switched off.' }, 403));
}

app.get('/api/shell', (c) => c.json(shellInfo(accessOn)));

app.post('/api/shell/trust', (c) => {
  trustHostKey();
  return c.json(shellInfo(accessOn));
});

// The terminal's "Ask for a command": one command back for the page to type at the prompt. Nothing runs here.
app.get('/api/shell/ask', (c) => c.json(shellAskStatus()));
app.post('/api/shell/ask', async (c) => {
  const [res, status] = await shellAskRequest(await c.req.json().catch(() => null));
  return c.json(res, status);
});

// The terminal's saved commands, changed one at a time so two pages can't overwrite each other's.
app.get('/api/shell/snippets', (c) => c.json(store.snippets()));

app.post('/api/shell/snippets', async (c) => {
  const list = store.snippets();
  if (list.length >= MAX_SNIPPETS) return c.json({ error: `That’s ${MAX_SNIPPETS} snippets already.` }, 400);
  const s = cleanSnippet(await c.req.json(), randomBytes(9).toString('base64url'));
  if (!s) return c.json({ error: 'A snippet needs a name and a command.' }, 400);
  store.setSnippets([...list, s]);
  return c.json(store.snippets());
});

app.put('/api/shell/snippets/:id', async (c) => {
  const id = c.req.param('id');
  const list = store.snippets();
  if (!list.some((x) => x.id === id)) return c.json({ error: 'That snippet was deleted, maybe on another device.' }, 404);
  const s = cleanSnippet(await c.req.json(), id);
  if (!s) return c.json({ error: 'A snippet needs a name and a command.' }, 400);
  store.setSnippets(list.map((x) => (x.id === id ? s : x)));
  return c.json(store.snippets());
});

app.delete('/api/shell/snippets/:id', (c) => {
  store.setSnippets(store.snippets().filter((x) => x.id !== c.req.param('id')));
  return c.json(store.snippets());
});

app.get('/api/files/list', async (c) => c.json(await listDir(c.req.query('path'))));

/** A file, or the part a Range header asks for, so big downloads can resume and videos can seek. */
async function sendFile(c: Context, inline: boolean) {
  const p = cleanPath(c.req.query('path'));
  const kind = inline ? inlineHeaders(path.posix.basename(p)) : downloadHeaders(path.posix.basename(p));
  if (!kind) throw new FileError('That kind of file can’t be shown here. Download it instead.', 415);
  // A Range for a version of the file that's since changed gets the whole new file.
  const f = await readFileStream(p, (size, mtime) => (ifRangeOk(c.req.header('if-range'), etagOf(size, mtime)) ? parseRange(c.req.header('range'), size) : null));
  const { status, headers } = rangeHeaders(f.size, f.part, f.mtime);
  if (status === 416 || !f.body) return c.body(null, 416, { ...kind, ...headers });
  return c.body(f.body, status, { ...kind, ...headers });
}

app.get('/api/files/download', (c) => sendFile(c, false));

/** Images, PDFs, audio and video, shown in the page; see fileserve.ts for what's allowed and the headers that keep it safe. */
app.get('/api/files/preview', (c) => sendFile(c, true));

app.get('/api/files/text', async (c) => c.json(await readText(c.req.query('path'))));

app.put('/api/files/text', bodyLimit({ maxSize: MAX_TEXT * 2, onError: (c) => c.json({ error: 'That’s over 1 MB.' }, 413) }), async (c) => {
  const body = await c.req.json();
  await writeText(body?.path, body?.text);
  return c.json({ ok: true });
});

/** One piece of a file, its bytes as the body; see UPLOAD_CHUNK. */
app.post(
  '/api/files/upload',
  bodyLimit({ maxSize: UPLOAD_CHUNK, onError: (c) => c.json({ error: 'That piece of the upload is too big.' }, 413) }),
  async (c) => {
    const q = c.req.query();
    const r = await uploadPiece({ dir: q.dir, name: q.name, id: q.id, offset: q.offset, total: q.total, overwrite: q.overwrite === '1', body: c.req.raw.body });
    return c.json({ ok: true, ...r });
  },
);

app.post('/api/files/upload/abandon', async (c) => {
  const body = await c.req.json();
  await abandonUpload(body?.dir, body?.id);
  return c.json({ ok: true });
});

app.post('/api/files/mkdir', async (c) => {
  const body = await c.req.json();
  await makeDir(body?.path);
  return c.json({ ok: true });
});

app.post('/api/files/rename', async (c) => {
  const body = await c.req.json();
  await rename(body?.from, body?.to);
  return c.json({ ok: true });
});

/** To the trash (trash.ts), or with `permanent` for good, as a job. Takes `paths`, or one `path`. */
app.post('/api/files/delete', async (c) => {
  const body = await c.req.json();
  const paths = body?.paths ?? body?.path;
  if (body?.permanent === true) return c.json({ job: deleteForGood(paths) });
  return c.json(await trashPaths(paths));
});

app.get('/api/files/trash', async (c) => c.json(await listTrash()));

app.post('/api/files/trash/restore', async (c) => c.json(await restoreItems((await c.req.json())?.items)));

/** Items in the trash, for good; a job, as a big folder takes a while. */
app.post('/api/files/trash/delete', async (c) => {
  const items = (await c.req.json())?.items;
  const n = Array.isArray(items) ? items.length : 0;
  const what = n === 1 ? 'one thing' : `${n} things`;
  return c.json({ job: startJob('empty', `Deleting ${what} from the trash`, '', async (ctx) => (await deleteItems(items, ctx.signal), { message: `Deleted ${what} for good.` })) });
});

app.post('/api/files/trash/empty', (c) =>
  c.json({
    job: startJob('empty', 'Emptying the trash', '', async (ctx) => {
      ctx.progress('Deleting everything in the trash…');
      await emptyTrash(ctx.signal);
      return { message: 'The trash is empty.' };
    }),
  }),
);

/** Folder sizes from du, for up to 50 folders at once. */
app.post('/api/files/size', async (c) => c.json(await folderSizes((await c.req.json())?.paths, c.req.raw.signal)));

/** Copy or move into a folder; a move on one disk is done at once, anything else is a job. */
app.post('/api/files/transfer', async (c) => {
  const body = await c.req.json();
  if (body?.mode !== 'copy' && body?.mode !== 'move') return c.json({ error: 'Copy or move?' }, 400);
  return c.json(await transfer(body.mode, body.paths, body.to));
});

app.post('/api/files/extract', async (c) => {
  const file = cleanPath((await c.req.json())?.path);
  const dir = path.posix.dirname(file);
  await checkExtract(file);
  return c.json({
    job: startJob('extract', `Unpacking ${path.posix.basename(file)}`, dir, async (ctx) => {
      const r = await extractArchive(file, dir, { signal: ctx.signal, progress: ctx.progress });
      return { message: `Unpacked into ${path.posix.basename(r.folder)}.`, result: r.folder };
    }),
  });
});

app.post('/api/files/compress', async (c) => {
  const body = await c.req.json();
  const paths = cleanPaths(body?.paths);
  const format = body?.format === 'tar.gz' ? 'tar.gz' : 'zip';
  const dir = path.posix.dirname(paths[0]);
  const what = paths.length === 1 ? path.posix.basename(paths[0]) : `${paths.length} items`;
  await checkCompress(paths, format);
  return c.json({
    job: startJob('compress', `Packing ${what} into a .${format}`, dir, async (ctx) => {
      const r = await compressPaths(paths, format, { signal: ctx.signal, progress: ctx.progress });
      return { message: `Made ${path.posix.basename(r.file)}.`, result: r.file };
    }),
  });
});

app.get('/api/files/jobs', (c) => c.json(listJobs()));
app.post('/api/files/jobs/:id/cancel', (c) => c.json(cancelJob(c.req.param('id'))));
app.post('/api/files/jobs/:id/dismiss', (c) => c.json(dismissJob(c.req.param('id'))));

/** A link to fetch a zip of these with; see zipTicket. */
app.post('/api/files/zip', async (c) => c.json(await zipTicket((await c.req.json())?.paths)));

app.get('/api/files/zip/:ticket', async (c) => {
  const t = takeTicket(c.req.param('ticket'));
  if (!t) return c.json({ error: 'That download link has expired. Try again.' }, 404);
  const { sftp } = await sftpSession();
  const stream = zipPaths(sftp, t.paths);
  return c.body(Readable.toWeb(stream) as ReadableStream, 200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(t.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
});

/** Names or contents under a folder, as lines of JSON: each hit as it's found, then how it ended. */
app.post('/api/files/search', async (c) => {
  const body = await c.req.json();
  const dir = cleanPath(body?.dir);
  const query = cleanQuery(body?.query);
  const mode = body?.mode === 'content' ? 'content' : 'name';
  const id = typeof body?.id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.id) ? body.id : undefined;
  const signal = c.req.raw.signal;
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctl) {
      const send = (v: unknown) => {
        try {
          ctl.enqueue(enc.encode(JSON.stringify(v) + '\n'));
        } catch {
          // The page went away.
        }
      };
      searchFiles(dir, query, mode, send, { id, signal })
        .then(send, (e: Error) => send({ done: true, count: 0, more: false, timedOut: false, tool: 'find', error: e.message }))
        .finally(() => {
          try {
            ctl.close();
          } catch {
            // Already closed.
          }
        });
    },
    cancel() {
      if (id) cancelSearch(id);
    },
  });
  return c.body(stream, 200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
});

app.post('/api/files/search/cancel', async (c) => {
  const id = (await c.req.json())?.id;
  if (typeof id === 'string') cancelSearch(id);
  return c.json({ ok: true });
});

// ---------- Minecraft ----------

/** Saved servers and any others found running, over SSH. ?fresh=1 looks again now. */
app.get('/api/minecraft', async (c) => c.json(await mcStatuses(c.req.query('fresh') === '1')));

app.post('/api/minecraft/servers', async (c) => {
  const list = store.minecraft();
  if (list.length >= MAX_MC) return c.json({ error: `That’s ${MAX_MC} servers already.` }, 400);
  store.setMinecraft([...list, cleanMcServer(await c.req.json(), randomBytes(9).toString('base64url'))]);
  return c.json(await mcStatuses(true));
});

app.put('/api/minecraft/servers/:id', async (c) => {
  const id = c.req.param('id');
  const list = store.minecraft();
  if (!list.some((x) => x.id === id)) return c.json({ error: 'That server was removed, maybe on another device.' }, 404);
  const s = cleanMcServer(await c.req.json(), id);
  store.setMinecraft(list.map((x) => (x.id === id ? s : x)));
  return c.json(await mcStatuses(true));
});

app.delete('/api/minecraft/servers/:id', async (c) => {
  store.setMinecraft(store.minecraft().filter((x) => x.id !== c.req.param('id')));
  return c.json(await mcStatuses(true));
});

/** The console: new lines of logs/latest.log since ?offset=, or the last part of it without. */
app.get('/api/minecraft/:id/log', async (c) => c.json(await readLog(c.req.param('id'), c.req.query('offset'))));

app.post('/api/minecraft/:id/command', async (c) => {
  const body = await c.req.json();
  await sendCommand(c.req.param('id'), body?.command);
  return c.json({ ok: true });
});

/** Why a server won't start: its folder, start script, Java, EULA and port, and what its terminal and log last said. */
app.get('/api/minecraft/:id/diagnose', async (c) => c.json(await diagnose(c.req.param('id'))));

app.post('/api/minecraft/:id/start', async (c) => {
  await startServer(c.req.param('id'));
  return c.json({ ok: true });
});

/** Who's online (?fresh=1 asks the console's list again), with ops and the whitelist. */
app.get('/api/minecraft/:id/players', async (c) => c.json(await players(c.req.param('id'), c.req.query('fresh') === '1')));

/** Kick, op, de-op, whitelist or teleport: one console command, built here from a checked name. */
app.post('/api/minecraft/:id/players', async (c) => {
  await playerAction(c.req.param('id'), (await c.req.json()) ?? {});
  return c.json({ ok: true });
});

/** Memory and CPU, the ping's player count, and TPS where the server says (?tps=1 lets it be asked). */
app.get('/api/minecraft/:id/meters', async (c) => c.json(await meters(c.req.param('id'), c.req.query('tps') === '1')));

/** World backups: the list, and any backup or restore under way. */
app.get('/api/minecraft/:id/backups', async (c) => c.json(await backups(c.req.param('id'))));
app.post('/api/minecraft/:id/backups', async (c) => c.json(await startBackup(c.req.param('id'))));
app.post('/api/minecraft/:id/backups/dismiss', async (c) => {
  dismissMcJob(c.req.param('id'));
  return c.json(await backups(c.req.param('id')));
});
app.post('/api/minecraft/:id/backups/:name/restore', async (c) => c.json(await startRestore(c.req.param('id'), c.req.param('name'))));
app.delete('/api/minecraft/:id/backups/:name', async (c) => c.json(await deleteBackup(c.req.param('id'), c.req.param('name'))));

/** Crash reports, newest first, and what Restart if it crashes has done. */
app.get('/api/minecraft/:id/crashes', async (c) => c.json(await listCrashes(c.req.param('id'))));
app.get('/api/minecraft/:id/crashes/:name', async (c) => c.json(await readCrash(c.req.param('id'), c.req.param('name'))));

/** Whether Explain this log can run, and why not. */
app.get('/api/explain', (c) => c.json(explainStatus()));

/** Explain the end of the server's log, or one crash report ({ crash: name }). */
app.post('/api/minecraft/:id/explain', async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { crash?: unknown };
  const id = c.req.param('id');
  const s = await findMc(id);
  const kind = await serverFacts(s).then((f) => (f.spark ? 'with Spark' : f.paper ? 'Paper' : f.bukkit ? 'Spigot or Bukkit' : 'vanilla or modded'), () => 'unknown kind');
  if (typeof body.crash === 'string') {
    const r = await readCrash(id, body.crash);
    return c.json(await explainLog(`the crash report ${r.name} of the Minecraft server "${s.name}" (${kind})`, r.text, { crashReport: true }));
  }
  const log = await readLog(id, undefined);
  if (log.missing) throw new FileError(`There’s no logs/latest.log in ${s.dir || 'its folder'} to explain.`, 409);
  return c.json(await explainLog(`logs/latest.log of the Minecraft server "${s.name}" (${kind}, ${s.running ? 'running' : 'stopped'})`, log.text));
});

// ---------- downloads and torrents ----------

app.get('/api/downloads', async (c) => {
  const [list, instagram, video] = await Promise.all([listDownloads(), instagramInfo(), videoInfo()]);
  return c.json({ ...list, instagram, video, unpacks: unpackRecords() } satisfies DownloadsInfo);
});

/** Fetch a link into a folder on the server, an Instagram post's or profile's photos and videos, or (via: 'video') a video with yt-dlp; the page polls the list for progress. */
app.post('/api/downloads', async (c) => {
  const body = await c.req.json();
  if (wantsVideo(body)) return c.json(await startVideo(body));
  const ig = typeof body?.url === 'string' ? parseInstagram(body.url) : null;
  if (ig && 'error' in ig) throw new FileError(ig.error);
  return c.json(ig ? startInstagram(body, ig) : startDownload(body));
});

/** Whether yt-dlp knows the site a link is on (worked out without fetching it). */
app.get('/api/downloads/video', async (c) => c.json(await videoSite(c.req.query('url'))));

/** Sign Instagram downloads in with a browser's session cookie, checked with Instagram first. */
app.post('/api/downloads/instagram', async (c) => c.json(await signInInstagram((await c.req.json())?.cookie)));

app.delete('/api/downloads/instagram', async (c) => c.json(await signOutInstagram()));

app.post('/api/downloads/:id/cancel', (c) => c.json(cancelDownload(c.req.param('id'))));

app.post('/api/downloads/clear', (c) => c.json(clearDownloads()));

app.get('/api/torrents', async (c) => c.json(await torrents()));

/** Magnet links (or links to .torrent files), one a line. */
app.post('/api/torrents', async (c) => {
  const body = await c.req.json();
  await addTorrentLinks(body?.urls, { paused: body?.paused === true, category: body?.category, tags: body?.tags, ratio: body?.ratio });
  return c.json(await torrents());
});

/** A .torrent file, its bytes as the body; its category, tags (comma-separated) and ratio in the query. */
app.post(
  '/api/torrents/file',
  bodyLimit({ maxSize: MAX_TORRENT_FILE, onError: (c) => c.json({ error: 'That .torrent file is over 10 MB.' }, 413) }),
  async (c) => {
    await addTorrentFile(await c.req.arrayBuffer(), c.req.query('name') ?? 'file.torrent', { category: c.req.query('category'), tags: c.req.query('tags'), ratio: c.req.query('ratio') });
    return c.json(await torrents());
  },
);

/** qBittorrent's categories and tags, to add a torrent with. */
app.get('/api/torrents/options', async (c) => c.json(await torrentOptions()));

/** Turtle mode (qBittorrent's alternative speed limits) on or off. */
app.post('/api/torrents/turtle', async (c) => {
  await setTurtle((await c.req.json())?.on);
  return c.json(await torrents());
});

/** Speed caps in bytes a second, 0 for none: dl, up, turtleDl, turtleUp (only the ones given change). */
app.post('/api/torrents/caps', async (c) => {
  await setSpeedCaps(await c.req.json());
  return c.json(await torrents());
});

app.get('/api/torrents/:hash/files', async (c) => c.json(await torrentFiles(c.req.param('hash'))));

/** Skip a torrent's files, or download them at normal or high priority. */
app.post('/api/torrents/:hash/files', async (c) => {
  const body = await c.req.json();
  return c.json(await setFilePriority(c.req.param('hash'), body?.ids, body?.priority));
});

/** The ratio a torrent seeds to before Launchpad takes it out of qBittorrent (its files kept), or null to seed on. */
app.post('/api/torrents/:hash/ratio', async (c) => {
  await setRatio(c.req.param('hash'), (await c.req.json())?.ratio);
  return c.json(await torrents());
});

app.post('/api/torrents/action', async (c) => {
  const body = await c.req.json();
  await torrentAction(body?.hashes, body?.action);
  return c.json(await torrents());
});

// ---------- backup ----------

app.get('/api/backup', (c) => {
  const day = new Date().toISOString().slice(0, 10);
  return c.body(JSON.stringify(exportBackup(), null, 2), 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="launchpad-backup-${day}.json"`,
    'Cache-Control': 'no-store',
  });
});

/**
 * Restore a backup and say what came back. A copy of the database is taken first, and its id
 * returned as `undo`, so the page can offer to put everything back as it was.
 */
function restoreWithUndo(c: Context, body: () => unknown) {
  const before = takeSnapshot('before-restore');
  try {
    const parts = restoreBackup(body());
    return c.json({ restored: describeRestored(parts), undo: before.id, state: state() });
  } catch (e) {
    removeSnapshot(before.id);
    if (e instanceof RestoreError) return c.json({ error: e.message }, 400);
    throw e;
  }
}

/** Restore from a backup file: the JSON, or a .zip with photos (sent as the raw file). Parts it has replace what's here; parts it doesn't are kept. */
app.post('/api/backup', bodyLimit({ maxSize: 100 * 1024 * 1024, onError: (c) => c.json({ error: 'That backup is over 100 MB, more than Cloudflare lets through.' }, 413) }), async (c) => {
  const bytes = Buffer.from(await c.req.arrayBuffer());
  return restoreWithUndo(c, () => readBackupUpload(bytes));
});

/** Everything you've entered and the photo files, as one .zip that Restore takes back. */
app.get('/api/backup/zip', (c) => {
  const day = new Date().toISOString().slice(0, 10);
  return c.body(zipBackup(), 200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="launchpad-backup-${day}.zip"`,
    'Cache-Control': 'no-store',
  });
});

// The copies Launchpad takes by itself (see snapshots.ts).
app.get('/api/backup/snapshots', (c) => c.json(listSnapshots()));

app.post('/api/backup/snapshots', (c) => {
  takeSnapshot('manual');
  return c.json(listSnapshots());
});

app.get('/api/backup/snapshots/:id', (c) => {
  const id = c.req.param('id');
  const file = snapshotFile(id);
  if (!file) return c.json({ error: 'That copy is gone.' }, 404);
  return c.body(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, 200, {
    'Content-Type': 'application/vnd.sqlite3',
    'Content-Length': String(fs.statSync(file).size),
    'Content-Disposition': `attachment; filename="launchpad-${id}.db"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
});

/** Put back what you'd entered when this copy was taken. Undoable like any restore. */
app.post('/api/backup/snapshots/:id/restore', (c) => {
  const id = c.req.param('id');
  if (!snapshotFile(id)) return c.json({ error: 'That copy is gone.' }, 404);
  return restoreWithUndo(c, () => snapshotBackup(id));
});

/** "Copy to Drive now": a copy of how things are now, kept here too, uploaded to Google Drive. Waits for the upload. */
app.post('/api/backup/drive', async (c) => {
  if (!driveOn()) return c.json({ error: 'Switch on copying to Drive first. It needs Google connected with the Drive permission.' }, 400);
  await copyToDriveNow();
  return c.json(state());
});

/** The whole SQLite database, Google sign-in and caches included. Photos are files beside it, so aren't in it. */
app.get('/api/backup/db', (c) => {
  const snap = dbSnapshot();
  const day = new Date().toISOString().slice(0, 10);
  const file = fs.createReadStream(snap.path);
  file.on('close', snap.cleanup);
  return c.body(Readable.toWeb(file) as ReadableStream, 200, {
    'Content-Type': 'application/vnd.sqlite3',
    'Content-Length': String(snap.size),
    'Content-Disposition': `attachment; filename="launchpad-${day}.db"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
});

// ---------- photos ----------

app.post(
  '/api/photos',
  bodyLimit({ maxSize: MAX_PHOTO_BYTES, onError: (c) => c.json({ error: 'That photo is over 15 MB.' }, 413) }),
  async (c) => {
    if (store.photos().length >= MAX_PHOTOS) return c.json({ error: `Launchpad keeps up to ${MAX_PHOTOS} photos. Remove some first.` }, 400);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime) return c.json({ error: 'Use a JPEG, PNG, WebP or GIF image.' }, 415);
    const photo = writePhoto(bytes, mime);
    store.setPhotos([...store.photos(), photo]);
    return c.json({ id: photo.id, focus: photo.focus } satisfies Photo);
  },
);

app.get('/api/photos/:id', (c) => {
  const meta = store.photos().find((p) => p.id === c.req.param('id'));
  const file = meta && readPhoto(meta.id);
  if (!meta || !file) return c.json({ error: 'Not found' }, 404);
  // Ids are never reused, so the browser can keep a photo for good.
  return c.body(new Uint8Array(file), 200, {
    'Content-Type': meta.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
});

/** Saves the order and focus points. Photos missing from the body stay, at the end. */
app.put('/api/photos', async (c) => {
  const body = await c.req.json();
  if (!Array.isArray(body)) return c.json({ error: 'Expected a list of photos' }, 400);
  const prev = store.photos();
  const clamp = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : d);
  const ids = new Set<string>();
  const next = body.flatMap((b: Partial<Photo>) => {
    const p = b && !ids.has(b.id!) && prev.find((x) => x.id === b.id);
    if (!p) return [];
    ids.add(p.id);
    return [{ ...p, focus: { x: clamp(b.focus?.x, p.focus.x), y: clamp(b.focus?.y, p.focus.y) } }];
  });
  store.setPhotos([...next, ...prev.filter((p) => !ids.has(p.id))]);
  return c.json({ ok: true });
});

app.delete('/api/photos/:id', (c) => {
  const id = c.req.param('id');
  store.setPhotos(store.photos().filter((p) => p.id !== id));
  removePhotoFile(id);
  return c.json({ ok: true });
});

// ---------- sync ----------

app.post('/api/sync/:source', async (c) => {
  const key = c.req.param('source') as SourceKey;
  if (!['calendar', 'tasks', 'gmail', 'carriers', 'digest', 'inbox', 'weather', 'speedtest', 'hevy'].includes(key)) return c.json({ error: 'Unknown source' }, 400);
  if (key === 'digest' || key === 'inbox') {
    await refreshSummaries(key);
    return c.json(state());
  }
  // ?ifOlderThan=30 lets the page ask for a refresh on focus without hammering Google.
  const minAge = Number(c.req.query('ifOlderThan') || 0) * 1000;
  // Asking for Hevy by hand downloads everything again, whether or not it reports a change.
  await (minAge ? runIfStale(key, minAge) : runSource(key, key === 'hevy'));
  return c.json(state());
});

// ---------- Google OAuth ----------

const oauthStates = new Map<string, number>();

app.get('/api/auth/google', (c) => {
  if (!googleConfigured()) {
    return c.html(`<p style="font-family:system-ui;padding:40px">Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> and <code>PUBLIC_URL</code> in <code>.env</code>, restart the container, then try again. See <code>docs/setup.md</code>.</p>`, 503);
  }
  const s = randomBytes(16).toString('hex');
  oauthStates.set(s, Date.now());
  return c.redirect(authUrl(s));
});

app.get('/api/auth/google/callback', async (c) => {
  const { code, state: s, error } = c.req.query();
  const issued = s ? oauthStates.get(s) : undefined;
  if (s) oauthStates.delete(s);
  if (error) return c.redirect('/?google=' + encodeURIComponent(error));
  if (!code || !issued || Date.now() - issued > 10 * 60_000) return c.text('Sign-in link expired. Go back and press Connect Google again.', 400);
  try {
    await exchangeCode(code);
  } catch (e) {
    return c.text(`Couldn't connect Google: ${(e as Error).message}`, 500);
  }
  store.setGoogleSignedOut(null);
  store.resetSync();
  await runAllGoogle();
  // A reconnect that added the Drive permission copies today's copy straight away.
  copyDailyToDrive();
  return c.redirect('/');
});

app.post('/api/auth/google/disconnect', async (c) => {
  await revoke();
  store.clearGoogle();
  store.setGoogleSignedOut(null);
  store.resetSync();
  return c.json(state());
});

app.get('/api/carriers', (c) => c.json(CARRIERS));

// ---------- Music › Busking slots (NAC Slot Finder) ----------

/** The last check's free slots, or why it failed, and whether Check now can be used. */
app.get('/api/nac', (c) => c.json(nacStatus()));

// A page on another site can't make the server ask NAC (Check now, a lookup) or change the list.
app.use('/api/nac/*', async (c, next) => (foreignOrigin(c.req.header('origin'), c.req.header('host')) ? c.json({ error: 'Cross-site request refused' }, 403) : next()));

/** Check now: one check soon, unless one ran in the last few minutes or it's backing off after a failure (nac.ts refusal). */
app.post('/api/nac/check', (c) => {
  const r = requestNacCheck();
  return r.ok ? c.json({ at: r.at }) : c.json({ error: r.error }, 409);
});

/** A NacError is something to tell the page (a bad link, NAC blocking the lookup), not a crash. */
const nacTry = async (c: Context, fn: () => Promise<Response> | Response) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof NacError) return c.json({ error: e.message }, 400);
    throw e;
  }
};

/** Reads one location's NAC page, so it can be added: what NAC calls it, its hours and names to start from. One request, in turn with the checks'. */
app.post('/api/nac/lookup', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return nacTry(c, async () => c.json(await lookupPlace(String(body?.link ?? ''))));
});

/** Adds a location that was just looked up; it's checked from the next check on. */
app.post('/api/nac/places', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return nacTry(c, () => (addPlace(body ?? {}), c.json(nacStatus())));
});

/** The list's order and names; locations left out are removed. */
app.put('/api/nac/places', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return nacTry(c, () => (editPlaces(body?.places), c.json(nacStatus())));
});

/** Watch a slot: the phone is told once when any of it frees up (nac.ts alertWatches). */
app.post('/api/nac/watches', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return nacTry(c, () => (addWatch(body ?? {}), c.json(nacStatus())));
});

app.delete('/api/nac/watches/:id', (c) => (removeWatch(c.req.param('id')), c.json(nacStatus())));

// ---------- Music, for a music-only sign-in ----------

// The busking slots with their bookings as theirs, yours as taken and none of your watches (nac.ts guestNacStatus), and your look so the
// page matches the app. These two are all a music-only sign-in can reach (access.ts); your own
// sign-in can use them too, for the preview at /guest.
app.get('/api/guest/nac', (c) => {
  const p = store.prefs();
  const look: GuestMusic['look'] = { design: knownDesign(p.design), accent: p.accent || 'sage', theme: knownTheme(p.theme) };
  return c.json({ nac: guestNacStatus(rawNacStatus()), look } satisfies GuestMusic);
});

app.post('/api/guest/nac/check', (c) => {
  if (foreignOrigin(c.req.header('origin'), c.req.header('host'))) return c.json({ error: 'Cross-site request refused' }, 403);
  const r = requestNacCheck();
  return r.ok ? c.json({ at: r.at }) : c.json({ error: r.error }, 409);
});

// ---------- errors ----------

app.onError((err, c) => {
  if (err instanceof FileError || err instanceof DockerError || err instanceof QbitError) return c.json({ error: err.message }, err.status);
  console.error(`[api] ${c.req.method} ${c.req.path}:`, err.message);
  if (err instanceof GoogleError && err.authExpired) signOutGoogle(err.message);
  return c.json({ error: err.message }, 500);
});

// ---------- web app ----------

if (fs.existsSync(config.webDir)) {
  const root = path.relative(process.cwd(), config.webDir) || '.';
  app.use('*', async (c, next) => {
    await next();
    if (c.req.path.startsWith('/api/')) return;
    // Hashed bundles never change; index.html must always be revalidated so deploys show up.
    c.header('Cache-Control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  });
  app.use('*', serveStatic({ root }));
  const index = fs.readFileSync(path.join(config.webDir, 'index.html'), 'utf8');
  // The Music-only page, as a music-only sign-in sees it (access.ts serves it to them at every address).
  app.get('/guest', (c) => {
    const html = guestHtml();
    return html ? c.html(html) : c.notFound();
  });
  // A bundle that's gone (renamed by a deploy a tab opened before) is a 404, not the page: a script that
  // turns out to be HTML fails to load and, with the service worker, would be kept in its place.
  app.get('*', (c) => (c.req.path.startsWith('/assets/') ? c.notFound() : c.html(index)));
}

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Launchpad listening on :${info.port} (data in ${config.dataDir})`);
  if (!googleConfigured()) console.log('Google is not configured: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable Calendar, Tasks and Gmail.');
}) as http.Server;

// The terminal's WebSocket. Upgrades skip Hono, so the Access and origin checks happen here too.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://launchpad');
  const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  if (url.pathname !== '/api/terminal') return refuse('404 Not Found');
  const token = req.headers['cf-access-jwt-assertion'];
  // Your own sign-in only: a music-only one never reaches the terminal.
  if (foreignOrigin(req.headers.origin, req.headers.host) || (await access.scope(Array.isArray(token) ? token[0] : token)) !== 'full') return refuse('403 Forbidden');
  wss.handleUpgrade(req, socket, head, (ws) => {
    attachTerminal(ws, url.searchParams.get('session'), Number(url.searchParams.get('cols')), Number(url.searchParams.get('rows'))).catch((e) => {
      console.error('[terminal]', e.message);
      ws.close(1011);
    });
  });
});

startScheduler();
startMcWatch();
startReviewNotes();
startSampler();
startCleanup();
startTorrentWatch();
startSnapshots(copyDailyToDrive);
startAlerts();
startMcAlerts();
startUnpacking();
startNac();
