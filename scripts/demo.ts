// `npm run demo`: Launchpad on made-up data, for looking at a design without your own server, accounts or keys.
//
// It fills a throwaway database in data/demo (wiped and written again each run, so the dates are always this week's),
// answers as Docker with a handful of pretend containers, then runs the real server on it and Vite's page in front:
// http://localhost:5173. Nothing here reads .env, so it can't reach Google, Claude, Hevy, SSH or your server. The only
// things it asks the internet for are the public weather and the fonts.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { knownDesign } from '../shared/types';
import type { CalEvent, DigestCard, Money, Training, Workout } from '../shared/types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data', 'demo');
const API_PORT = 8787;
const FAKE_PORT = 2399;

const DAY = 86_400_000;
const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
/** `n` days from today at h:mm. */
const at = (n: number, h: number, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, h, m);
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
/** The same "random" numbers every run, so two screenshots can be compared. */
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// ---------- pictures: dusk over hills, drawn here so no photo has to be kept in the repo ----------

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};
function picture(top: number[], low: number[], hill: number[], phase: number): Buffer {
  const w = 960;
  const h = 640;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = top.map((t, i) => t + (low[i] - t) * Math.min(1, y / (h * 0.7)));
      for (let k = 0; k < 4; k++) {
        const ridge = h * (0.5 + k * 0.12) + Math.sin(x / (170 - k * 24) + phase + k * 2) * 34 + Math.sin(x / (61 - k * 7) + phase * 3 + k) * 13;
        if (y > ridge) c = hill.map((t, i) => t * (1 - k * 0.24) + low[i] * 0.22 * (1 - k / 4));
      }
      const o = y * (w * 3 + 1) + 1 + x * 3;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.max(0, Math.min(255, Math.round(c[i])));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- the data ----------

const event = (id: string, calendarId: string, title: string, s: Date, e: Date, more: Partial<CalEvent> = {}): CalEvent => ({ id, calendarId, title, start: s.toISOString(), end: e.toISOString(), allDay: false, ...more });

const lesson = (id: string, subject: string, title: string, gist: string, formula: string, points: string[]): DigestCard => ({
  id, subject, title, hook: 'Two minutes, and you’ll use it this week.', gist, formula, where: '', points, body: [], example: '', exampleCode: false, takeaway: '', search: title,
  check: { question: `Which of these is true of ${title.toLowerCase()}?`, options: ['It only holds at rest', points[0] ?? gist, 'It needs no assumptions'], answer: 1, why: gist },
  checked: -1, quiz: null, starred: false, feedback: '', recalls: [], asks: [],
});

function workouts(): Workout[] {
  const plan: [string, [string, number, number][]][] = [
    ['Push', [['Bench Press (Barbell)', 60, 8], ['Overhead Press (Barbell)', 37.5, 8], ['Triceps Pushdown', 25, 12]]],
    ['Pull', [['Deadlift (Barbell)', 100, 5], ['Lat Pulldown (Cable)', 52.5, 10], ['Bicep Curl (Dumbbell)', 12.5, 12]]],
    ['Legs', [['Squat (Barbell)', 80, 6], ['Leg Press (Machine)', 140, 10], ['Seated Leg Curl (Machine)', 40, 12]]],
  ];
  return Array.from({ length: 30 }, (_, i) => {
    const s = at(-(1 + Math.round(i * 2.4)), 18, 10 + (i % 4) * 5);
    const [title, lifts] = plan[i % 3];
    return {
      id: `w${i}`, title, start: s.toISOString(), end: new Date(s.getTime() + (52 + (i % 5) * 6) * 60_000).toISOString(),
      exercises: lifts.map(([t, kg, reps]) => ({ title: t, notes: '', sets: Array.from({ length: 4 }, (_, k) => ({ type: k ? 'normal' as const : 'warmup' as const, kg: k ? kg - Math.floor(i / 3) * 1.25 : kg * 0.5, reps: reps - (k > 2 ? 1 : 0), km: null, sec: null, rpe: null })) })),
    };
  });
}

function money(): Money {
  const start = ymd(new Date(now.getFullYear(), now.getMonth() - 3, 1));
  const entries: Money['entries'] = [];
  const add = (d: Date, kind: 'in' | 'out' | 'move', amount: number, note: string, category: Money['entries'][number]['category'], more = {}) =>
    entries.push({ id: `e${entries.length}`, date: ymd(d), kind, amount, note, category, planned: d > now, account: 'bank', to: '', ...more });
  for (let m = -3; m <= 2; m++) {
    const on = (d: number) => new Date(now.getFullYear(), now.getMonth() + m, d);
    add(on(1), 'in', 1850, 'Pay', 'Pay');
    add(on(2), 'move', 300, 'To savings', '', { to: 'save' });
    add(on(4), 'out', 42.9, 'Phone plan', 'Bills', { series: 'phone' });
    add(on(6), 'out', 13.98, 'Music streaming', 'Fun', { series: 'music' });
    add(on(12), 'in', 220, 'Wedding set', 'Pay');
    add(on(20), 'out', 150, 'Family', 'Family');
    for (const [d, a, n, c] of [[3, 12.4, 'Hawker lunch', 'Food'], [7, 38.2, 'Groceries', 'Food'], [9, 20, 'Transit top-up', 'Transport'], [14, 64, 'Guitar strings', 'Shopping'], [17, 18.5, 'Dinner', 'Food'], [24, 46, 'Movie night', 'Fun']] as const) add(on(d), 'out', a, n, c);
  }
  entries.push({ id: 'inv1', date: ymd(day(6)), kind: 'in', amount: 450, note: 'Corporate dinner', category: 'Pay', planned: true, account: 'bank', to: '', invoice: 'i1' });
  entries.push({ id: 'inv2', date: ymd(day(-4)), kind: 'in', amount: 180, note: 'Café set', category: 'Pay', planned: true, account: 'bank', to: '', invoice: 'i2' });
  return {
    start,
    accounts: [
      { id: 'bank', name: 'Everyday', kind: 'bank', spendable: true, opening: 1240, goal: null, goalBy: '', archived: false },
      { id: 'cash', name: 'Cash', kind: 'cash', spendable: true, opening: 85, goal: null, goalBy: '', archived: false },
      { id: 'save', name: 'Japan trip', kind: 'pot', spendable: false, opening: 900, goal: 3000, goalBy: ymd(new Date(now.getFullYear(), now.getMonth() + 5, 1)).slice(0, 7), archived: false },
    ],
    entries: entries.sort((a, b) => a.date.localeCompare(b.date)),
    wishlist: [
      { id: 'x1', name: 'In-ear monitors', category: 'Music', priority: 'High', status: 'Saving up', price: 320, target: '', notes: '' },
      { id: 'x2', name: 'Running shoes', category: 'Gym', priority: 'Medium', status: 'Wanted', price: 189, target: '', notes: '' },
    ],
    invoices: [
      { id: 'i1', num: 'INV-041', event: 'Corporate dinner', amount: 450, due: ymd(day(6)) },
      { id: 'i2', num: 'INV-040', event: 'Café set', amount: 180, due: ymd(day(-4)) },
    ],
    subs: [{ id: 'phone', every: 'month', review: false, since: '' }, { id: 'music', every: 'month', review: true, since: '' }],
    goals: [{ id: 'g1', name: 'New amp', target: 600, by: '', account: '', saved: 390 }],
  };
}

async function seedStore(): Promise<void> {
  const { store } = await import('../server/src/store');
  const { DEFAULT_PREFS } = await import('../shared/defaults');
  const { writePhoto } = await import('../server/src/photos');
  // `npm run demo -- vista` opens on another design.
  const design = process.argv[2] ? knownDesign(process.argv[2]) : DEFAULT_PREFS.design;

  store.setPrefs({
    ...DEFAULT_PREFS, name: 'Captain', theme: 'dark', accent: 'slate', design, weatherArea: 'Tampines', cigaretteLimit: 8, speedTestHours: 24, speedPlanMbps: 1000, packPrice: 15.5, gymMonthly: 90,
    digestSubjects: ['Aerodynamics', 'Propulsion', 'Statistics'], pinnedLifts: ['Bench Press (Barbell)'],
  });

  // Signed in as far as the page can tell; with no client id there's nothing to sync with, so nothing is asked.
  store.setGoogle({ refreshToken: 'demo', email: 'demo@example.com', name: 'Demo', scopes: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/drive.file'] });
  const h = now.getHours();
  const soon = new Date(now.getTime() + 47 * 60_000);
  const events = [
    event('a', 'main', 'Aero lab write-up', at(0, 9), at(0, 10, 30), { location: 'Library, level 3' }),
    event('b', 'uni', 'ASE 301 Flight mechanics', at(0, 11), at(0, 12, 30), { location: 'LT 4' }),
    event('d', 'gigs', 'Busking: Tampines', at(0, 19), at(0, 21), { location: 'Tampines Interchange' }),
    event('e', 'main', 'Wind down', at(0, 22, 30), at(0, 23)),
    event('f', 'uni', 'ASE 305 Propulsion', at(1, 9, 30), at(1, 11), { location: 'LT 2' }),
    event('g', 'main', 'Dentist', at(1, 15), at(1, 15, 45), { location: 'Tampines' }),
    event('i', 'gigs', 'Wedding set', at(3, 18), at(3, 21), { location: 'East Coast' }),
    { id: 'j', calendarId: 'main', title: 'Dad’s birthday', start: ymd(day(0)), end: ymd(day(1)), allDay: true },
  ];
  if (h < 23) events.push(event('c', 'main', 'Gym: push day', soon, new Date(soon.getTime() + 70 * 60_000), { location: 'ActiveSG', conferenceUrl: 'https://meet.example.com/demo', conferenceType: 'Meet', description: 'Warm up first.' }));
  events.sort((x, y) => x.start.localeCompare(y.start));
  store.setCalendar({ calendars: [{ id: 'main', name: 'Personal', color: '#4fd8ff', writable: true }, { id: 'uni', name: 'University', color: '#ffb454', writable: true }, { id: 'gigs', name: 'Gigs', color: '#b48bff', writable: true }], events });
  for (const k of ['calendar', 'gmail', 'inbox', 'digest', 'weather', 'speedtest'] as const) store.setSync(k, { lastSuccess: ago(k === 'speedtest' ? 90 : 6), lastAttempt: ago(k === 'speedtest' ? 90 : 6), lastError: null });

  store.setNotes([
    { id: 'n1', name: 'Today', pinned: true, text: '# Pre-flight\n[x] Charge the amp battery\n[x] Print the set list\n[ ] Email the prof about the lab data\n[ ] Book the dentist for Dad\n\n## Set list\n- Sunday morning\n- Golden hour\n- Slow dancing\n- Riptide\n\nBring the **short** mic stand.', tags: [] },
    { id: 'n2', name: 'Ideas', text: 'Loop pedal intro for the second set.\n\nAsk about the Paya Lebar slot.', tags: ['music'] },
    { id: 'n3', name: 'Server', text: 'Upgrade the NAS disk in January.', tags: ['home'] },
  ]);

  store.setPhotos([
    writePhoto(picture([24, 30, 74], [246, 150, 96], [46, 36, 74], 0.4), 'image/png'),
    writePhoto(picture([18, 66, 110], [190, 226, 232], [24, 74, 78], 2.1), 'image/png'),
    writePhoto(picture([58, 22, 70], [250, 110, 120], [40, 18, 52], 4.2), 'image/png'),
  ]);

  store.setWeather({
    areas: ['City', 'Tampines'],
    now: {
      area: 'Tampines', forecast: 'Partly Cloudy (Day)', validUntil: new Date(now.getTime() + 80 * 60_000).toISOString(), tempC: 30.4, station: 'Tampines Ave 5', observedAt: ago(4), issuedAt: ago(20),
      air: { region: 'east', psi: 58, pm25: 14, at: ago(30) }, uv: { value: 6, at: ago(30), peak: 9, peakAt: ago(150) },
      rain: { station: 'Tampines Ave 10', steps: Array.from({ length: 12 }, (_, i) => ({ at: ago((11 - i) * 5), mm: [0, 0, 0.2, 0.8, 1.4, 0.6, 0.2, 0, 0, 0, 0, 0][i] })), mmLastHour: 3.2, raining: false },
      outlook: [0, 1, 2, 3].map((n) => ({ date: ymd(day(n + 1)), forecast: ['Thundery Showers', 'Partly Cloudy', 'Cloudy', 'Thundery Showers'][n], low: 25, high: 31 + (n % 3) })),
    },
  });

  store.setCountdowns([
    { id: 'c1', title: 'Japan trip', date: ymd(day(24)), yearly: false, createdAt: day(-60).toISOString() },
    { id: 'c2', title: 'Propulsion final', date: ymd(day(9)), yearly: false, createdAt: day(-20).toISOString() },
    { id: 'c3', title: 'Anniversary', date: ymd(day(71)), yearly: true, createdAt: day(-90).toISOString() },
  ]);
  const smokes: string[] = [];
  for (let d = 40; d >= 0; d--) for (let k = 0; k < (d ? 3 + Math.floor(rnd() * 6) : 4); k++) {
    const t = at(-d, 8 + Math.floor(k * 1.7), Math.floor(rnd() * 59));
    if (t < now) smokes.push(t.toISOString());
  }
  store.setSmokes(smokes.sort());
  store.setMoods(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [ymd(day(-i - 1)), { level: 1 + Math.min(4, Math.floor(1 + rnd() * 4)), note: i % 9 ? '' : 'Good set tonight, and the rain held off.' }])));
  store.setWeights(Object.fromEntries(Array.from({ length: 34 }, (_, i) => [ymd(day(-(i * 2 + 1))), Math.round((71.4 + i * 0.05 + (rnd() - 0.5) * 0.8) * 10) / 10])));

  store.setMoney(money());
  const training: Training = { workouts: workouts(), source: 'csv', importedAt: ago(700) };
  store.setTraining(training);
  store.setExerciseMuscles({
    'Bench Press (Barbell)': { primary: 'chest', secondary: ['triceps', 'shoulders'] }, 'Overhead Press (Barbell)': { primary: 'shoulders', secondary: ['triceps'] }, 'Triceps Pushdown': { primary: 'triceps', secondary: [] },
    'Deadlift (Barbell)': { primary: 'lower_back', secondary: ['glutes', 'hamstrings'] }, 'Lat Pulldown (Cable)': { primary: 'lats', secondary: ['biceps'] }, 'Bicep Curl (Dumbbell)': { primary: 'biceps', secondary: [] },
    'Squat (Barbell)': { primary: 'quadriceps', secondary: ['glutes'] }, 'Leg Press (Machine)': { primary: 'quadriceps', secondary: ['glutes'] }, 'Seated Leg Curl (Machine)': { primary: 'hamstrings', secondary: [] },
  });

  store.setLearn({
    calendarId: 'uni', timer: null,
    courses: [
      { id: 'k1', code: 'ASE 301', name: 'Flight mechanics', color: '#5f8fa3', target: 80, goalMin: 240, links: [], topics: [{ name: 'Stability', conf: 2 }, { name: 'Trim', conf: 3 }], archived: false },
      { id: 'k2', code: 'ASE 305', name: 'Propulsion', color: '#b08844', target: 75, goalMin: 300, links: [], topics: [{ name: 'Nozzles', conf: 1 }, { name: 'Cycles', conf: 2 }], archived: false },
      { id: 'k3', code: 'MA 210', name: 'Statistics', color: '#7a6a9e', target: 85, goalMin: 120, links: [], topics: [], archived: false },
    ],
    assessments: [
      { id: 's1', courseId: 'k1', title: 'Lab report 3', kind: 'Lab', weight: 10, due: ymd(day(2)), time: '23:59', status: 'doing', score: null },
      { id: 's2', courseId: 'k2', title: 'Final exam', kind: 'Exam', weight: 50, due: ymd(day(9)), time: '09:00', status: 'todo', score: null },
      { id: 's3', courseId: 'k3', title: 'Problem set 5', kind: 'Problem set', weight: 5, due: ymd(day(-1)), time: '', status: 'todo', score: null },
      { id: 's4', courseId: 'k1', title: 'Midterm', kind: 'Test', weight: 30, due: ymd(day(-30)), time: '', status: 'done', score: 78 },
      { id: 's5', courseId: 'k2', title: 'Engine cycle essay', kind: 'Essay', weight: 20, due: ymd(day(5)), time: '', status: 'todo', score: null },
      { id: 's6', courseId: 'k3', title: 'Quiz 2', kind: 'Quiz', weight: 10, due: ymd(day(-12)), time: '', status: 'done', score: 91 },
    ],
    sessions: Array.from({ length: 22 }, (_, i) => ({ id: `t${i}`, courseId: ['k1', 'k2', 'k3'][i % 3], start: at(-Math.floor((21 - i) / 2), 8 + (i % 2) * 4).toISOString(), minutes: 25 + Math.floor(rnd() * 60) })).filter((s) => Date.parse(s.start) < now.getTime()),
    side: [{ id: 'd1', title: 'Fluid mechanics lectures', unit: 'lectures', done: 14, total: 36, lastAt: ago(1500) }, { id: 'd2', title: 'Japanese', unit: 'lessons', done: 41, total: 60, lastAt: ago(300) }],
  });

  const cards = [
    lesson('l1', 'Aerodynamics', 'Induced drag', 'Making lift tips the airflow down, and that tilt shows up as drag. It’s worst when you’re slow.', 'C_{D_i} = \\frac{C_L^2}{\\pi e A R}', ['A longer, thinner wing makes less of it', 'It falls as speed goes up', 'Winglets recover some of it at the tips']),
    lesson('l2', 'Propulsion', 'Bypass ratio', 'Most of a turbofan’s air goes round the core, not through it. Moving more air more slowly wastes less energy.', '\\beta = \\frac{\\dot m_{fan}}{\\dot m_{core}}', ['A higher ratio burns less fuel per unit of thrust', 'It’s quieter too', 'The fan’s size is what limits it']),
    lesson('l3', 'Statistics', 'Standard error', 'How far a sample’s average usually lands from the real one. It shrinks with the root of the sample size.', 'SE = \\frac{s}{\\sqrt{n}}', ['Four times the data halves it', 'It isn’t the spread of the data itself']),
  ];
  store.setDigest({ days: [{ date: ymd(now), cards }, { date: ymd(day(-1)), cards: cards.map((c, i) => ({ ...c, id: `y${i}`, title: ['Ground effect', 'Specific impulse', 'Confidence intervals'][i], checked: 1 })) }], skipped: [], error: null });

  const mail = (id: string, from: string, subject: string, snippet: string, min: number, unread: boolean) => ({ id, threadId: id, from, fromEmail: `${id}@example.com`, subject, snippet, at: ago(min), unread, category: 'primary', body: snippet });
  const emails = [
    mail('m1', 'Dr. Tan', 'Lab data: missing run 4', 'Could you resend run 4 before Thursday? The file is empty on my side.', 55, true),
    mail('m2', 'Event team', 'Set times for Friday', 'You’re on at 18:30, with sound check at 17:45.', 190, true),
    mail('m3', 'Power company', 'Your bill is ready', 'Amount due $64.20 by the 28th.', 420, false),
    mail('m4', 'Library', 'Book due in 3 days', 'Fundamentals of Aerodynamics is due back soon.', 900, false),
  ];
  const digest = (n: number) => ({
    overview: 'One thing needs you before Thursday; the rest can wait.', skimmed: 'Also 12 promotions and 3 newsletters.', emailCount: 19, summarisedAt: ago(30), emailIds: emails.map((e) => e.id),
    items: [
      { kind: 'action' as const, headline: 'Resend lab run 4', summary: 'Dr. Tan’s copy of the file is empty.', due: 'by Thursday', emails: ['m1'] },
      { kind: 'update' as const, headline: 'Friday’s set is at 18:30', summary: 'Sound check at 17:45.', due: '', emails: ['m2'] },
      { kind: 'fyi' as const, headline: 'Library book due in 3 days', summary: '', due: '', emails: ['m4'] },
    ].slice(0, n),
  });
  store.setInbox({ emails, digests: { '2d': digest(2), '7d': digest(3) }, fetchedAt: ago(6), error: null, archived: [], marks: {} });
  store.setBills([{ id: 'm3', threadId: 'm3', subject: 'Your bill is ready', payee: 'Power company', amount: 64.2, currency: 'SGD', status: 'due', date: ymd(day(13)), category: 'Bills', source: 'rules', foundAt: ago(400) }]);

  for (let i = 40; i >= 0; i--) store.addSpeedTest({ at: ago(90 + i * 240), downMbps: Math.round(780 + rnd() * 160), upMbps: Math.round(610 + rnd() * 120), pingMs: Math.round(3 + rnd() * 5), jitterMs: Math.round(rnd() * 20) / 10 });
  store.setSnippets([{ id: 'p1', name: 'Disk space', command: 'df -h' }]);
  store.setDriveBackup({ lastSuccess: ago(600), lastAttempt: ago(600), lastError: null, uploadedDaily: null });
}

// ---------- pretend services ----------

/** Docker's list of containers, and "not now" for anything that would ask Claude. */
function fakes(): void {
  const list = [
    ['launchpad', 'Up 3 days (healthy)'], ['docker-proxy', 'Up 3 days'], ['jellyfin', 'Up 12 days (healthy)'], ['qbittorrent', 'Up 3 days'], ['cloudflared', 'Up 3 days'],
    ['sonarr', 'Up 2 hours (unhealthy)'], ['hangar', 'Up 12 days'], ['apogee', 'Restarting (1) 4 seconds ago'], ['old-wiki', 'Exited (0) 5 weeks ago'],
  ].map(([name, Status], i) => ({ Id: (i + 10).toString(16).padStart(64, 'a'), Names: ['/' + name], Image: `${name}:latest`, State: Status.startsWith('Up') ? 'running' : Status.startsWith('Re') ? 'restarting' : 'exited', Status }));
  http
    .createServer((req, res) => {
      if (req.url?.startsWith('/containers/json')) return void res.setHeader('content-type', 'application/json').end(JSON.stringify(list));
      if (req.url?.includes('/logs')) return void res.end('Listening on :8080\n');
      if (req.url?.includes('/restart')) return void res.writeHead(204).end();
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"invalid_request_error","message":"The demo has no Claude."}}');
    })
    .listen(FAKE_PORT, '127.0.0.1');
}

// The server reads its settings as it's loaded, so they're all set first; it and the page run in this one process.
const fake = `127.0.0.1:${FAKE_PORT}`;
Object.assign(process.env, {
  PORT: String(API_PORT), DATA_DIR: dataDir, DOCKER_HOST: `tcp://${fake}`, DOCKER_RESTART_HOST: `tcp://${fake}`,
  // A key, so Claude's parts show with the notes written here, but pointed at the pretend service above.
  ANTHROPIC_API_KEY: 'demo', ANTHROPIC_BASE_URL: `http://${fake}`, NAC_FIXTURES: path.join(root, 'test/fixtures/nac'),
});
// Anything set for the real one on this computer is left out.
for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'HEVY_API_KEY', 'SSH_HOST', 'SSH_USER', 'QBIT_URL', 'CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'CF_ACCESS_MUSIC_AUD', 'PUBLIC_URL']) delete process.env[k];

fs.rmSync(dataDir, { recursive: true, force: true });
await seedStore();
fakes();
// Bundled as the real one is (npm run build:server): newer Nodes than the server's can't load ssh2 straight from the source.
execSync('npm run --silent build:server', { cwd: root, stdio: 'inherit' });
await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
const { createServer } = await import('vite');
const web = await createServer({ configFile: path.join(root, 'vite.config.ts'), server: { port: 5173, strictPort: true } });
await web.listen();
web.printUrls();
