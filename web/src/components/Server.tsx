import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { DOW, MON } from '../../../shared/dates';
import { fmtDuration } from '../../../shared/trackers';
import type { AppState, ServerStats, ShellInfo, SourceKey, SpeedTest } from '../../../shared/types';
import { api, cachedServer, cacheServer, localGet, localSet } from '../api';
import { useActiveTabInView } from '../hooks/useActiveTabInView';
import { ago, fmtBytes, hm, niceMax } from '../util';
import { ChartHover } from './ChartHover';
import { ClaudeUsagePanel } from './ClaudeUsage';
import { ContainerRow, LogsDrawer, markOf, type PollMark } from './Containers';
import { authorizeLine, Copyable } from './Copyable';
import { DisksPanel } from './Disks';
import { ErrorBoundary } from './ErrorBoundary';
import { DownloadsPanel } from './Downloads';
import { FilesPanel } from './Files';
import { MinecraftPanel } from './Minecraft';
import { Glide, Readout, useChanges } from './Motion';
import { LaunchCount } from './mission/Count';
import { EmptyArt } from './mission/EmptyArt';

const POLL = 5_000;

// xterm is most of the terminal's weight, so it loads the first time the tab opens.
const TerminalPanel = lazy(() => import('./Terminal').then((m) => ({ default: m.TerminalPanel })));

export type ServerTab = 'overview' | 'terminal' | 'files' | 'minecraft' | 'downloads';
type Tab = ServerTab;
const TABS: { key: Tab; name: string; icon: string }[] = [
  { key: 'overview', name: 'Overview', icon: 'ph-gauge' },
  { key: 'terminal', name: 'Terminal', icon: 'ph-terminal-window' },
  { key: 'files', name: 'Files', icon: 'ph-folder-simple' },
  { key: 'minecraft', name: 'Minecraft', icon: 'ph-cube' },
  { key: 'downloads', name: 'Downloads', icon: 'ph-download-simple' },
];

/** The two tabs a wide screen shows side by side. */
const pair = (t: Tab) => t === 'terminal' || t === 'files';

/** The Server view: the machine's health at a glance, a shell on it, its files, its Minecraft servers and its downloads. */
export function Server({ data, now, openTab, onOpenSettings, onPinFolders, onAutoUnpack, split }: {
  data: AppState;
  /** Save Files' pinned folders, in prefs. */
  onPinFolders: (pins: string[]) => void;
  /** Save Downloads' "Unpack archives when they finish", in prefs. */
  onAutoUnpack: (on: boolean) => void;
  /** Terminal and Files open side by side (on a wide enough screen). */
  split?: boolean;
  now: Date;
  /** A tab to switch to from ⌘K; `n` changes each time. */
  openTab: { tab: Tab; n: number } | null;
  onOpenSettings: () => void;
}) {
  const [tab, setTabState] = useState<Tab>(() => TABS.find((t) => t.key === localGet('serverTab'))?.key ?? 'overview');
  // The terminal and files stay mounted once opened, so the screen and unsaved edits survive a switch of tab.
  const [opened, setOpened] = useState<Set<Tab>>(() => new Set([tab]));
  const tabsRef = useActiveTabInView(tab);
  const [cd, setCd] = useState<{ path: string; n: number } | null>(null);
  const [filesAt, setFilesAt] = useState<{ path: string; n: number } | null>(null);
  const [info, setInfo] = useState<ShellInfo | null>(null);
  const [infoError, setInfoError] = useState('');

  const setTab = (t: Tab) => {
    setTabState(t);
    setOpened((o) => {
      const want: Tab[] = split && pair(t) ? ['terminal', 'files'] : [t];
      return want.every((w) => o.has(w)) ? o : new Set([...o, ...want]);
    });
    localSet('serverTab', t);
  };

  const loadInfo = useCallback(() => {
    api
      .shell()
      .then((i) => {
        setInfo(i);
        setInfoError('');
      })
      .catch((e) => setInfoError(e.message));
  }, []);

  // Only a new ask from ⌘K; one from before this view mounted is already in the saved tab.
  const askedAt = useRef(openTab?.n);
  useEffect(() => {
    if (!openTab || openTab.n === askedAt.current) return;
    askedAt.current = openTab.n;
    setTab(openTab.tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTab?.n]);

  const needsShell = tab !== 'overview';
  useEffect(() => {
    if (needsShell && !info) loadInfo();
  }, [needsShell, info, loadInfo]);

  const ready = !!info?.configured && !info.newHostKey;
  // Downloads works without SSH too (torrents), so it shows what it can rather than the setup.
  const blocked = needsShell && tab !== 'downloads' && !ready;
  const both = !!split && pair(tab);
  // Opening the shell side of a split view mounts both halves.
  useEffect(() => {
    if (both && !(opened.has('terminal') && opened.has('files'))) setOpened((o) => new Set([...o, 'terminal', 'files']));
  }, [both, opened]);

  return (
    <main className={'server' + (both && ready ? ' split-shell' : '')}>
      <div className="server-head">
        <div ref={tabsRef} className="tabs server-tabs" role="tablist" aria-label="Server">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key || (both && pair(t.key))} className={'tab' + (tab === t.key || (both && pair(t.key)) ? ' active' : '')} onClick={() => setTab(t.key)}>
              <i className={'ph-duotone ' + t.icon} />
              {t.name}
            </button>
          ))}
        </div>
        {needsShell && info && !info.guarded && info.configured && (
          <span className="meta" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} title="Turn on Cloudflare Access (docs/setup.md, step 4) so only your login can reach it.">
            <i className="ph-duotone ph-shield-warning" style={{ color: 'var(--wn)', fontSize: 15 }} />
            Not behind Cloudflare Access: anyone who can open Launchpad can use this
          </span>
        )}
      </div>
      {tab === 'overview' && <Overview data={data} now={now} onOpenSettings={onOpenSettings} />}
      {blocked && <ShellSetup info={info} error={infoError} onRetry={loadInfo} onTrusted={setInfo} />}
      {ready && opened.has('terminal') && (
        <ErrorBoundary label="The terminal">
        <Suspense
          fallback={
            (tab === 'terminal' || both) && (
              <section className="panel srv-panel term-panel">
                <div className="empty">
                  <p className="lp-loading">Opening the terminal…</p>
                </div>
              </section>
            )
          }
        >
          <TerminalPanel target={info.target!} publicKey={info.publicKey} hidden={!both && tab !== 'terminal'} cd={cd} onFailed={loadInfo} />
        </Suspense>
        </ErrorBoundary>
      )}
      {ready && tab === 'minecraft' && (
        <ErrorBoundary label="Minecraft">
          <MinecraftPanel onFailed={loadInfo} />
        </ErrorBoundary>
      )}
      {tab === 'downloads' && (
        <ErrorBoundary label="Downloads">
          <DownloadsPanel
            shellReady={info ? ready : null}
            autoUnpack={!!data.prefs.autoUnpack}
            onAutoUnpack={onAutoUnpack}
            onOpenFolder={(path) => {
              setFilesAt((f) => ({ path, n: (f?.n ?? 0) + 1 }));
              setTab('files');
            }}
          />
        </ErrorBoundary>
      )}
      {ready && opened.has('files') && (
        <FilesPanel
          publicKey={info.publicKey}
          hidden={!both && tab !== 'files'}
          now={now}
          open={filesAt}
          pins={data.prefs.pinnedFolders ?? []}
          onPins={onPinFolders}
          onFailed={loadInfo}
          onOpenTerminal={(path) => {
            setCd((c) => ({ path, n: (c?.n ?? 0) + 1 }));
            setTab('terminal');
          }}
        />
      )}
    </main>
  );
}

// ---------- terminal and files setup ----------

/** What's needed before the terminal and files work: SSH settings, Launchpad's key on the server, or trusting a changed host key. */
function ShellSetup({ info, error, onRetry, onTrusted }: { info: ShellInfo | null; error: string; onRetry: () => void; onTrusted: (i: ShellInfo) => void }) {
  const [trustError, setTrustError] = useState('');
  if (!info) {
    return (
      <section className="panel srv-panel">
        <div className="empty">
          <EmptyArt kind={!!error && 'scrubbed'} />
          <p className={error ? undefined : 'lp-loading'}>{error ? `Couldn’t reach the server: ${error}` : 'Checking the SSH setup…'}</p>
          {error && (
            <button className="btn btn-secondary btn-small" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      </section>
    );
  }
  if (info.newHostKey) {
    return (
      <section className="panel srv-panel shell-setup" aria-label="Host key changed">
        <div className="panel-head">
          <h2 className="panel-title">The server’s host key changed</h2>
        </div>
        <p>
          Launchpad stopped connecting to <span className="mono">{info.target}</span> because it now presents a different key from the one it had the first time. That’s expected after reinstalling the
          server or its SSH keys; otherwise something else may be answering in its place.
        </p>
        <p>It now presents:</p>
        <Copyable text={info.newHostKey} />
        <p className="meta">
          Check it on the server with <span className="mono">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</span> before trusting it.
        </p>
        {trustError && <div className="status-line" style={{ margin: 0 }}>{trustError}</div>}
        <div>
          <button className="btn btn-primary btn-small" onClick={() => api.trustHostKey().then(onTrusted).catch((e) => setTrustError(e.message))}>
            Trust the new key
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="panel srv-panel shell-setup" aria-label="Set up the terminal">
      <div className="panel-head">
        <h2 className="panel-title">Connect to the server’s shell</h2>
      </div>
      <p>The terminal and files sign in to the server over SSH, as your own user. Two steps on the server, once:</p>
      <ol>
        <li>
          In <span className="mono">~/launchpad/.env</span>, set <span className="mono">SSH_USER</span> to your login on the server, then restart Launchpad:
          <Copyable text="docker compose up -d" />
        </li>
        <li>
          Let Launchpad’s key in, as that user:
          <Copyable text={authorizeLine(info.publicKey)} />
        </li>
      </ol>
      <p className="meta">See docs/setup.md, step 9, for details.</p>
    </section>
  );
}

// ---------- overview ----------

function Overview({ data, now, onOpenSettings }: { data: AppState; now: Date; onOpenSettings: () => void }) {
  // Open on the last reading while a fresh one loads; `stale` stays true until it arrives.
  const [stats, setStats] = useState<ServerStats | null>(cachedServer);
  const [stale, setStale] = useState(true);
  const [error, setError] = useState('');
  const [iface, setIface] = useState<string | undefined>(() => stats?.net?.iface || undefined);
  const ifaceRef = useRef(iface);
  ifaceRef.current = iface;

  const load = useCallback(() => {
    api
      .server(ifaceRef.current)
      .then((s) => {
        setStats(s);
        setStale(false);
        setError('');
        cacheServer(s);
      })
      .catch((e) => {
        setStale(false);
        setError(e.message);
      });
  }, []);

  useEffect(() => {
    load();
    const iv = window.setInterval(() => document.visibilityState === 'visible' && load(), POLL);
    return () => clearInterval(iv);
  }, [load]);

  const pickIface = (v: string) => {
    setIface(v);
    ifaceRef.current = v;
    setStale(true);
    load();
  };

  const testNow = () => {
    api
      .speedTest()
      .then((speed) => setStats((s) => (s ? { ...s, speed } : s)))
      .catch((e) => setError(e.message));
  };

  if (!stats) {
    return (
      <div className="panel">
        <div className="empty">
          <EmptyArt kind={!!error && 'scrubbed'} />
          <p className={error ? undefined : 'lp-loading'}>{error ? `Couldn’t reach the server: ${error}` : 'Reading the server’s health…'}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {error && (
        <div className="status-line" style={{ margin: 0 }}>
          <i className="ph-duotone ph-cloud-slash" /> Couldn’t refresh: {error}
        </div>
      )}
      <div className="server-row">
        <SystemPanel s={stats} updating={stale} />
        <StoragePanel s={stats} />
        <NetworkPanel s={stats} onIface={pickIface} />
      </div>
      <div className="server-row grow">
        <SpeedPanel speed={stats.speed} plan={data.prefs.speedPlanMbps} every={data.prefs.speedTestHours} now={now} lastError={data.sync.speedtest.lastError} onTest={testNow} onOpenSettings={onOpenSettings} />
        <ServicesPanel s={stats} data={data} now={now} onChanged={load} />
      </div>
      <div className="server-row">
        <DisksPanel now={now} />
      </div>
      <div className="server-row"><ClaudeUsagePanel data={data} onOpenSettings={onOpenSettings} /></div>
    </>
  );
}

// ---------- system ----------

/** How long a ring takes to sweep up as the panel opens (mission.css), after which its scale follows the reading. */
const OPENING_MS = 2000;

const ARC = 0.75;
/** Mission's scale round a ring: a mark every 5%, a longer one every 10%, just outside it (x1, y1 to x2, y2). */
const SCALE = Array.from({ length: 21 }, (_, i) => {
  const a = ((135 + i * 13.5) * Math.PI) / 180;
  const out = i % 2 ? 58 : 60.5;
  const at = (rr: number) => [62 + rr * Math.cos(a), 62 + rr * Math.sin(a)].map((n) => n.toFixed(2));
  const [x1, y1] = at(55.5);
  const [x2, y2] = at(out);
  return { x1, y1, x2, y2 };
});

/**
 * A ring for the CPU or the memory in use. In Mission it's an instrument: a scale round it lit up to the reading,
 * sweeping up from nothing as the panel opens, and above 90% it glows and dims slowly for as long as it stays there.
 */
function Gauge({ name, pct, detail }: { name: string; pct: number; detail: string }) {
  const r = 48;
  const c = 2 * Math.PI * r;
  const len = c * ARC;
  const v = Math.min(100, Math.max(0, pct));
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setOpening(false), OPENING_MS);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className={'gauge' + (v >= 85 ? ' gauge--warn' : '') + (v > 90 ? ' gauge--high' : '')} data-opening={opening || undefined} style={{ '--v': Math.max(v, 1) / 100 } as CSSProperties}>
      <div className="gauge-dial">
        <span className="gauge-pulse" aria-hidden="true" />
        <svg width="124" height="124" viewBox="0 0 124 124" role="img" aria-label={`${name} ${Math.round(v)}%`}>
          <g className="gauge-scale" aria-hidden="true">
            {SCALE.map((t, i) => (
              <line key={i} {...t} className={i * 5 <= v ? 'on' : undefined} style={{ '--i': i } as CSSProperties} />
            ))}
          </g>
          <circle cx="62" cy="62" r={r} fill="none" stroke="var(--ln)" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${len} ${c}`} transform="rotate(135 62 62)" />
          <circle
            className="gauge-val"
            cx="62"
            cy="62"
            r={r}
            fill="none"
            stroke={v >= 85 ? 'var(--wn)' : 'var(--ac)'}
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(0.01, (v / 100) * len)} ${c}`}
            transform="rotate(135 62 62)"
            style={{ transition: 'stroke-dasharray 0.6s ease-out' }}
          />
        </svg>
        <div className="gauge-text">
          <span className="serif tnum">
            <Readout text={String(Math.round(v))} id={`gauge-${name}`} />
            <small>%</small>
          </span>
          <span>{name}</span>
        </div>
      </div>
      <span className="meta tnum">{detail}</span>
    </div>
  );
}

function SystemPanel({ s, updating }: { s: ServerStats; updating: boolean }) {
  const memPct = s.mem.totalBytes ? (s.mem.usedBytes / s.mem.totalBytes) * 100 : 0;
  return (
    <section className="panel srv-panel" aria-label="System">
      <div className="panel-head">
        <h2 className="panel-title">System</h2>
        <span className="meta tnum" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {updating && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <i className="ph-duotone ph-circle-notch spin" />
              Updating ·
            </span>
          )}
          Up {fmtDuration(s.uptimeSec * 1000)} · load {s.load[0].toFixed(2)}
        </span>
      </div>
      <div className="gauges">
        <Gauge name="CPU" pct={s.cpu.pct} detail={[s.cpu.tempC !== null ? `${s.cpu.tempC} °C` : '', `${s.cpu.cores} cores`].filter(Boolean).join(' · ')} />
        <Gauge name="RAM" pct={memPct} detail={`${fmtBytes(s.mem.usedBytes)} of ${fmtBytes(s.mem.totalBytes)}`} />
      </div>
    </section>
  );
}

// ---------- storage ----------

function StoragePanel({ s }: { s: ServerStats }) {
  const d = s.disk;
  const pct = d && d.totalBytes ? (d.usedBytes / d.totalBytes) * 100 : 0;
  const full = pct >= 90;
  const label = full ? 'Almost full' : pct >= 75 ? 'Filling up' : 'Plenty of room';
  return (
    <section className="panel srv-panel" aria-label="Storage">
      <div className="panel-head">
        <h2 className="panel-title">Storage</h2>
        {d && <span className={'chip ' + (full ? 'chip-warn' : pct >= 75 ? 'chip-neutral' : 'chip-accent')}>{label}</span>}
      </div>
      {d ? (
        <div className="srv-body">
          <div className="big-line">
            <span className="serif tnum">{fmtBytes(d.usedBytes)}</span>
            <span>used of {fmtBytes(d.totalBytes)}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="disk-bar">
              <span style={{ width: `${pct}%`, background: full ? 'var(--wn)' : 'var(--t3)' }} />
            </div>
            <div className="split meta tnum">
              <span>{Math.round(pct)}% full</span>
              <span>{fmtBytes(d.totalBytes - d.usedBytes)} free</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="empty">
          <EmptyArt kind="scrubbed" />
          <p>Couldn’t read the disk size here.</p>
        </div>
      )}
      <div className="srv-foot">
        <div className="split">
          <span style={{ color: 'var(--t2)' }}>Launchpad data</span>
          <span className="tnum">{fmtBytes(s.data.photosBytes + s.data.dbBytes)}</span>
        </div>
        <div className="split meta">
          <span>
            Photos {fmtBytes(s.data.photosBytes)} · database {fmtBytes(s.data.dbBytes)}
          </span>
        </div>
      </div>
    </section>
  );
}

// ---------- network ----------

function rate(bps: number): { v: number; unit: string } {
  if (bps >= 1e6) return { v: bps / 1e6, unit: 'MB/s' };
  return { v: bps / 1e3, unit: 'KB/s' };
}

const fmtRate = (bps: number) => {
  const r = rate(bps);
  return `${r.v >= 100 ? Math.round(r.v) : r.v.toFixed(1)} ${r.unit}`;
};

/** A time to the second, for a reading every few seconds. */
const hms = (d: Date) => `${hm(d)}:${String(d.getSeconds()).padStart(2, '0')}`;

/** Mbps or ms as the speed figures show them: whole numbers from 100. */
const fig = (v: number) => String(v >= 100 ? Math.round(v) : v);

/**
 * Counts the readings that moved the window on: one more each time a new reading arrives and the oldest drops off the
 * other end, so the strip chart can step its paper on by one (not while it's first filling, or when the interface changes).
 */
function useStep(pts: { at: string }[]): number {
  const [state, setState] = useState(() => ({ first: pts[0]?.at, last: pts[pts.length - 1]?.at, n: pts.length, step: 0 }));
  const first = pts[0]?.at;
  const last = pts[pts.length - 1]?.at;
  if (state.last !== last || state.first !== first) {
    const moved = !!state.last && !!last && last > state.last && pts.length === state.n && pts.length > 1 && pts[pts.length - 2].at === state.last;
    setState({ first, last, n: pts.length, step: moved ? state.step + 1 : state.step });
  }
  return state.step;
}

function NetworkPanel({ s, onIface }: { s: ServerStats; onIface: (v: string) => void }) {
  const n = s.net;
  const pts = n?.samples ?? [];
  const peak = Math.max(1, ...pts.flatMap((p) => [p.rxBps, p.txBps]));
  const unit = peak >= 1e6 ? 1e6 : 1e3;
  const top = niceMax(peak / unit);
  const line = (k: 'rxBps' | 'txBps') => pts.map((p, i) => `${pts.length > 1 ? (i / (pts.length - 1)) * 300 : 0},${100 - (p[k] / unit / top) * 100}`).join(' ');
  const last = pts[pts.length - 1];
  const gap = pts.length > 1 ? 300 / (pts.length - 1) : 0;
  // In Mission it's a strip chart: each reading steps the paper on by one, the minutes ruled across it.
  const step = useStep(pts);
  const minutes = pts.flatMap((p, i) => (i && new Date(p.at).getMinutes() !== new Date(pts[i - 1].at).getMinutes() ? [i * gap] : []));
  return (
    <section className="panel srv-panel" aria-label="Network">
      <div className="panel-head">
        <h2 className="panel-title">Network</h2>
        {n && n.ifaces.length > 1 && (
          <label className="meta" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Interface
            <select className="input sm mono" style={{ height: 26, fontSize: 12, padding: '0 6px' }} value={n.iface} onChange={(e) => onIface(e.target.value)}>
              {n.ifaces.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
        )}
        {n && n.ifaces.length === 1 && <span className="meta mono">{n.iface}</span>}
      </div>
      {n && pts.length > 1 ? (
        <>
          <div className="mini-chart net-strip">
            <div className="mini-grid">
              <span />
              <span />
              <span />
            </div>
            <div className="mini-y tnum">
              <span>{top}</span>
              <span>{top / 2}</span>
              <span>0</span>
            </div>
            <svg viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label="Network traffic, last 5 minutes">
              <g key={step} className={'net-paper' + (step ? ' stepped' : '')} style={{ '--paper-step': `${gap}px` } as CSSProperties}>
                {minutes.map((x) => (
                  <line key={x} className="net-minute" x1={x} x2={x} y1="0" y2="100" vectorEffect="non-scaling-stroke" />
                ))}
                <polyline points={line('txBps')} fill="none" stroke="var(--t3)" strokeWidth="1.5" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                <polyline points={line('rxBps')} fill="none" stroke="var(--ac)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              </g>
            </svg>
            {/* The pen, writing the latest reading at the paper's edge. */}
            <span className="net-pen" aria-hidden="true" style={{ top: `${100 - (last.rxBps / unit / top) * 100}%` }} />
            <ChartHover
              n={pts.length}
              style={{ left: 34 }}
              at={(i) => i / (pts.length - 1)}
              dots={(i) => [
                { y: 1 - pts[i].txBps / unit / top, color: 'var(--t3)' },
                { y: 1 - pts[i].rxBps / unit / top, color: 'var(--ac)' },
              ]}
              readout={(i) => ({
                title: i === pts.length - 1 ? `${hms(new Date(pts[i].at))}, latest` : hms(new Date(pts[i].at)),
                rows: [
                  { mark: 'line', label: 'Down', value: fmtRate(pts[i].rxBps) },
                  { mark: 'dash', label: 'Up', value: fmtRate(pts[i].txBps) },
                ],
              })}
              label="Network traffic"
            />
          </div>
          <div className="split meta" style={{ paddingLeft: 34 }}>
            <span>5 min ago</span>
            <span>{unit === 1e6 ? 'MB/s' : 'KB/s'}</span>
            <span>now</span>
          </div>
          <div className="net-now tnum">
            <span>
              <span className="legend-line" />
              Down <b>{fmtRate(last.rxBps)}</b>
            </span>
            <span>
              <span className="legend-dash" />
              Up <b>{fmtRate(last.txBps)}</b>
            </span>
          </div>
          {!n.host && <span className="meta">Only this container’s own traffic. See docs/setup.md to show the whole machine.</span>}
        </>
      ) : (
        <div className="empty">
          <EmptyArt kind={!n && 'away'} />
          <p>{n ? 'Measuring… the chart fills in over the next minute.' : 'No network counters visible here.'}</p>
        </div>
      )}
    </section>
  );
}

// ---------- internet speed ----------

type Range = '24h' | '7d' | '30d';
const RANGES: { key: Range; name: string; ms: number }[] = [
  { key: '24h', name: '24 h', ms: 86_400_000 },
  { key: '7d', name: '7 days', ms: 7 * 86_400_000 },
  { key: '30d', name: '30 days', ms: 30 * 86_400_000 },
];

/** How long Mission's count runs before a test, T-3 to T-1 (the test itself starts at once). */
const COUNT_MS = 3000;

/** Tests whose download fell below half the median of the range. */
export function slowTests(tests: SpeedTest[]): SpeedTest[] {
  if (tests.length < 4) return [];
  const sorted = tests.map((t) => t.downMbps).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return tests.filter((t) => t.downMbps < median / 2);
}

function SpeedPanel({ speed, plan, every, now, lastError, onTest, onOpenSettings }: {
  speed: ServerStats['speed'];
  plan: number;
  every: number;
  now: Date;
  lastError: string | null;
  onTest: () => void;
  onOpenSettings: () => void;
}) {
  const [range, setRange] = useState<Range>('7d');
  const r = RANGES.find((x) => x.key === range)!;
  const end = now.getTime();
  const start = end - r.ms;
  const tests = speed.tests.filter((t) => Date.parse(t.at) >= start);
  const latest = speed.tests[speed.tests.length - 1];
  const top = niceMax(Math.max(plan, ...tests.map((t) => Math.max(t.downMbps, t.upMbps)), 10) * 1.05);
  const x = (t: SpeedTest) => ((Date.parse(t.at) - start) / r.ms) * 560;
  const y = (v: number) => 100 - (v / top) * 100;
  const line = (k: 'downMbps' | 'upMbps') => tests.map((t) => `${x(t).toFixed(1)},${y(t[k]).toFixed(1)}`).join(' ');
  const slow = slowTests(tests);
  const lastSlow = slow[slow.length - 1];
  // Mission counts T-3 from Test now (then T+ while it runs), and a new result sweeps up once the count is over.
  const [armed, setArmed] = useState<number | null>(null);
  const counting = armed !== null;
  useEffect(() => {
    if (armed === null || speed.running) return;
    const t = window.setTimeout(() => setArmed(null), Math.max(0, armed + COUNT_MS - Date.now()));
    return () => window.clearTimeout(t);
  }, [armed, speed.running]);
  const fresh = useChanges([['latest', latest?.at ?? '']], COUNT_MS + 2400).has('latest') && !counting;

  // Seven day names, four 6-hour marks, or five dates across the range.
  const ticks =
    range === '7d'
      ? Array.from({ length: 7 }, (_, i) => DOW[new Date(start + (i + 0.5) * 86_400_000).getDay()])
      : range === '24h'
        ? Array.from({ length: 4 }, (_, i) => hm(new Date(start + i * 6 * 3_600_000)))
        : Array.from({ length: 5 }, (_, i) => {
            const d = new Date(start + i * 7.5 * 86_400_000);
            return `${d.getDate()} ${MON[d.getMonth()]}`;
          });

  return (
    <section className="panel srv-panel speed" aria-label="Internet speed" data-fresh={fresh || undefined}>
      <div className="panel-head" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 className="panel-title">Internet speed</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="tabs">
            <Glide on={range} />
            {RANGES.map((x) => (
              <button key={x.key} className={'tab' + (x.key === range ? ' active' : '')} aria-pressed={x.key === range} onClick={() => setRange(x.key)}>
                {x.name}
              </button>
            ))}
          </div>
          <button
            className="btn btn-secondary btn-small speed-go"
            style={{ padding: '5px 10px' }}
            disabled={speed.running || counting}
            data-count={counting || undefined}
            onClick={() => {
              setArmed(Date.now());
              onTest();
            }}
          >
            <i className={'ph-duotone ' + (speed.running || counting ? 'ph-circle-notch spin' : 'ph-play')} />
            <span>{speed.running || counting ? 'Testing…' : 'Test now'}</span>
            {armed !== null && <LaunchCount at={armed} />}
          </button>
        </div>
      </div>

      <div className="speed-stats">
        {(
          [
            ['Download', latest?.downMbps, 'Mbps', 'line'],
            ['Upload', latest?.upMbps, 'Mbps', 'dash'],
            ['Ping', latest?.pingMs, 'ms', ''],
            ['Jitter', latest?.jitterMs, 'ms', ''],
          ] as const
        ).map(([name, v, unit, key], i) => (
          <div key={name} className="speed-stat" style={{ '--i': i } as CSSProperties}>
            <span className="meta">
              {key === 'line' && <span className="legend-line" />}
              {key === 'dash' && <span className="legend-dash" />}
              {name}
            </span>
            <span className="serif tnum">
              {v === undefined ? '—' : v >= 100 ? Math.round(v) : v}
              <small> {unit}</small>
            </span>
          </div>
        ))}
        <span className="meta" style={{ marginLeft: 'auto', alignSelf: 'flex-end' }}>
          {latest ? `Last test ${ago(latest.at, now)}` : 'No tests yet'}
          {every ? ` · every ${every} h` : ' · automatic tests off'}
        </span>
      </div>
      {lastError && <div className="status-line" style={{ margin: 0 }}>Last test failed: {lastError}</div>}

      {tests.length ? (
        <div className="speed-chart">
          <div className="sc-grid">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} />
            ))}
          </div>
          <div className="sc-y tnum">
            {[4, 3, 2, 1, 0].map((i) => (
              <span key={i}>{Math.round((top * i) / 4)}</span>
            ))}
          </div>
          <div className="sc-plot">
            {plan > 0 && (
              <span className="sc-plan" style={{ top: `${y(plan)}%` }}>
                <span>Plan · {plan >= 1000 ? `${plan / 1000} Gbps` : `${plan} Mbps`}</span>
              </span>
            )}
            <svg viewBox="0 0 560 100" preserveAspectRatio="none" role="img" aria-label={`Download and upload speed, last ${r.name}`}>
              <polyline points={line('upMbps')} fill="none" stroke="var(--t2)" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              <polyline points={line('downMbps')} fill="none" stroke="var(--ac)" strokeWidth="2.25" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
            {/* Where the new result landed: Mission sends a ring out from it as the figures sweep up. */}
            {fresh && latest && Date.parse(latest.at) >= start && <span className="sc-new" aria-hidden="true" style={{ left: `${(x(latest) / 560) * 100}%`, top: `${y(latest.downMbps)}%` }} />}
            {slow.map((t) => (
              <span key={t.at} className="sc-slow" style={{ left: `${(x(t) / 560) * 100}%`, top: `${y(t.downMbps)}%` }} />
            ))}
            <ChartHover
              n={tests.length}
              at={(i) => x(tests[i]) / 560}
              dots={(i) => [
                { y: y(tests[i].upMbps) / 100, color: 'var(--t2)' },
                { y: y(tests[i].downMbps) / 100, color: slow.includes(tests[i]) ? 'var(--wn)' : 'var(--ac)' },
              ]}
              readout={(i) => {
                const t = tests[i];
                const d = new Date(t.at);
                return {
                  title: `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}, ${hm(d)}`,
                  rows: [
                    { mark: 'line', label: 'Down', value: `${fig(t.downMbps)} Mbps`, note: slow.includes(t) ? 'slow' : undefined, warn: slow.includes(t) },
                    { mark: 'dash', color: 'var(--t2)', label: 'Up', value: `${fig(t.upMbps)} Mbps` },
                    { label: 'Ping', value: `${fig(t.pingMs)} ms`, note: `jitter ${fig(t.jitterMs)} ms` },
                  ],
                };
              }}
              label="Internet speed"
            />
          </div>
          <div className="sc-x" style={{ gridTemplateColumns: `repeat(${ticks.length}, minmax(0, 1fr))` }}>
            {ticks.map((t, i) => (
              <span key={i}>{t}</span>
            ))}
          </div>
        </div>
      ) : (
        <div className="empty">
          <EmptyArt kind={every ? 'clear' : 'away'} />
          <p>
            {every
              ? `No tests in the last ${r.name} yet. They run every ${every} hours, or press Test now.`
              : 'Automatic tests are off. Press Test now, or turn them on in Settings › Trackers.'}
          </p>
          {!every && (
            <button className="btn btn-secondary btn-small" onClick={onOpenSettings}>
              Open Settings
            </button>
          )}
        </div>
      )}
      {lastSlow && (
        <span className="meta">
          <b style={{ color: 'var(--wn)', fontWeight: 600 }}>Slow</b> on {DOW[new Date(lastSlow.at).getDay()]} {new Date(lastSlow.at).getDate()} {MON[new Date(lastSlow.at).getMonth()]} at {hm(new Date(lastSlow.at))} ·{' '}
          {lastSlow.downMbps} Mbps down
          {slow.length > 1 ? ` · ${slow.length} slow tests in this range` : ''}
        </span>
      )}
    </section>
  );
}

// ---------- services ----------

const SYNCS: { key: SourceKey; name: string }[] = [
  { key: 'calendar', name: 'Calendar' },
  { key: 'gmail', name: 'Gmail' },
  { key: 'digest', name: 'Daily digest' },
  { key: 'inbox', name: 'Inbox' },
  { key: 'weather', name: 'Weather and air' },
  { key: 'speedtest', name: 'Speed test' },
  { key: 'hevy', name: 'Hevy' },
];

/** A sync's or a health check's light in Mission's poll: failing with a reason is scrubbed, without one holds. */
const syncMark = (warn: boolean, why: string | null | undefined, ran: boolean): PollMark => (warn ? (why ? 'scrub' : 'hold') : ran ? 'go' : 'standby');
const POLL_ORDER: PollMark[] = ['go', 'hold', 'scrub', 'standby'];

/**
 * The containers, the syncs and the server's health checks. In Mission it's a go/no-go poll: each has a light with the
 * marks the source lights use (go, hold, scrub, standby), reporting in one after another as the panel opens, and the
 * head counts them.
 */
function ServicesPanel({ s, data, now, onChanged }: { s: ServerStats; data: AppState; now: Date; onChanged: () => void }) {
  const [logsOf, setLogsOf] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  const logs = s.containers?.find((c) => c.id === logsOf);
  const restarted = (name: string) => (error: string | null) => {
    setNote(error ? { text: `Couldn’t restart ${name}: ${error}`, failed: true } : { text: `Restarted ${name}.`, failed: false });
    onChanged();
  };
  const syncs = SYNCS.filter((x) => x.key !== 'hevy' || data.hevy).map((x) => {
    const st = data.sync[x.key];
    const h = data.health?.find((w) => w.key === x.key);
    return { ...x, st, h, mark: syncMark(!!h || !!st.lastError, h?.detail || st.lastError, !!st.lastSuccess) };
  });
  const checks = (data.health ?? []).filter((w) => !SYNCS.some((x) => x.key === w.key));
  const marks = [...(s.containers ?? []).map(markOf), ...syncs.map((x) => x.mark), ...checks.map((w) => syncMark(true, w.detail, true))];
  const poll = POLL_ORDER.map((m) => ({ m, n: marks.filter((x) => x === m).length })).filter((p) => p.n);
  const nContainers = s.containers?.length ?? 0;
  // A container whose light changed since the last reading (restarting holds, then it's go; one that went down is scrubbed).
  const changed = useChanges((s.containers ?? []).map((c): [string, PollMark] => [c.id || c.name, markOf(c)]));
  return (
    <section className="panel srv-panel services" aria-label="Services">
      <div className="panel-head">
        <h2 className="panel-title">Services</h2>
        {/* Mission's count of the poll, in its small mono words (mission.css); the rows say the same in full. */}
        {poll.length > 0 && (
          <span className="svc-poll" aria-hidden="true">
            {poll.map((p) => (
              <span key={p.m}>
                <i className={'ms-mark ms-mark--' + p.m} />
                {p.n} {p.m}
              </span>
            ))}
          </span>
        )}
        <span className="meta">{s.hostname}</span>
      </div>
      {note && (
        <div className="status-line" style={{ margin: '0 10px', color: note.failed ? 'var(--wn)' : 'var(--t2)' }} role="status">
          {note.text}
        </div>
      )}
      <div className="scroll">
        {s.containers ? (
          s.containers.map((c, i) => <ContainerRow key={c.id || c.name} c={c} order={i} change={changed.get(c.id || c.name)} canRestart={s.canRestart} onLogs={() => setLogsOf(c.id)} onRestarted={restarted(c.name)} notify={(text) => setNote({ text, failed: false })} />)
        ) : (
          <div className="empty" style={{ gap: 6 }}>
            <EmptyArt kind={s.containersError ? 'scrubbed' : 'away'} />
            <p style={{ fontSize: 13 }}>
              {s.containersError
                ? `Couldn’t list containers: ${s.containersError}`
                : 'Connect Docker to list your containers here: run the docker-proxy service from docker-compose.yml (see docs/setup.md).'}
            </p>
          </div>
        )}
        <div className="task-group-label" style={{ paddingTop: 14 }}>
          Syncs
        </div>
        {syncs.map(({ st, h, mark, ...x }, i) => {
          return (
            <div key={x.key} className="split sync-row">
              <span className="sync-row-name">
                <i className={'ms-mark svc-mark ms-mark--' + mark} style={{ '--i': nContainers + i } as CSSProperties} aria-hidden="true" />
                {x.name}
              </span>
              <span className="meta" style={h || st.lastError ? { color: 'var(--wn)' } : undefined} title={h?.detail || st.lastError || undefined}>
                {h ? h.text : st.lastError ? `Failing · ${ago(st.lastSuccess, now)}` : st.lastSuccess ? ago(st.lastSuccess, now) : 'Not yet'}
              </span>
            </div>
          );
        })}
        {/* The database, the daily copy and Drive, from the server's health check. */}
        {checks.map((w, i) => (
          <div key={w.key} className="split sync-row">
            <span className="sync-row-name">
              <i className={'ms-mark svc-mark ms-mark--' + syncMark(true, w.detail, true)} style={{ '--i': nContainers + syncs.length + i } as CSSProperties} aria-hidden="true" />
              {w.name}
            </span>
            <span className="meta" style={{ color: 'var(--wn)' }} title={w.detail}>
              {w.text}
            </span>
          </div>
        ))}
      </div>
      {logs && <LogsDrawer c={logs} canRestart={s.canRestart} onClose={() => setLogsOf(null)} onRestarted={restarted(logs.name)} />}
    </section>
  );
}
