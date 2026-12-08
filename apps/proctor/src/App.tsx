import { useEffect, useRef, useState, useCallback } from 'react';
import { createProctorSocket } from './socket.js';
import {
  SocketEvents,
  EXAM_FLAGS,
  type SessionPairedPayload,
  type SessionUnpairedPayload,
  type AiFlagPayload,
  type SessionClosedPayload,
  type LookingAwayPayload,
} from '@360/shared';

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? window.location.origin : 'http://localhost:4000');
const API_BASE   = (import.meta.env.VITE_API_BASE as string) || `${SERVER_URL}/api`;

function SifyLogo() {
  return (
    <span className="sify-logo">
      <span className="sify-logo__sify">sify</span>
      <span className="sify-logo__360"> 360°</span>
      <span className="sify-logo__proctor"> Proctor</span>
    </span>
  );
}

// ── Types ─────────────────────────────────────────────────────────────────────
interface SessionSummary {
  id:          string;
  status:      'waiting' | 'active' | 'ended';
  createdAt:   string;
  updatedAt:   string;
  terminated:  boolean;
  paired:      boolean;
  roomScanDone:boolean;
  aiFlagCount: number;
  lastFlagAt:  string | null;
  lastEventAt: string | null;
}

interface EventRow {
  id:        number;
  eventType: string;
  payload:   unknown;
  createdAt: string;
}

interface RecordingFile {
  name: string;
  size: number;
}

interface AiAlert {
  alertId:    string;
  sessionId:  string;
  source:     string;
  label:      string;
  confidence: number;
  ts:         number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function timeAgo(dateStr: string | Date): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60)   return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
}

// Stop the clock once session ends — use lastEventAt as the frozen end time
function elapsed(session: SessionSummary): string {
  const start = new Date(session.createdAt).getTime();
  const end   = session.status === 'ended'
    ? new Date(session.lastEventAt ?? session.updatedAt).getTime()
    : Date.now();
  const diff  = Math.max(0, end - start);
  const s     = Math.floor(diff / 1000);
  const hh    = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm    = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss    = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024)        return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtPayload(payload: unknown): string {
  if (!payload) return '';
  if (typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    const parts: string[] = [];
    if (p.role)      parts.push(String(p.role));
    if (p.source)    parts.push(`src: ${p.source}`);
    if (p.flagType) {
      const def = EXAM_FLAGS.find(f => f.type === p.flagType);
      parts.push(def ? `${def.icon} ${def.label}` : String(p.flagType));
    }
    if (p.count !== undefined && p.threshold !== undefined)
      parts.push(`${p.count}/${p.threshold}`);
    if (p.label)     parts.push(String(p.label));
    if (p.confidence)parts.push(`${Math.round(Number(p.confidence) * 100)}%`);
    if (p.reason)    parts.push(String(p.reason));
    if (typeof p.batteryPct === 'number') parts.push(`🔋 ${p.batteryPct}%${p.charging ? ' charging' : ''}`);
    if (p.network)   parts.push(`📶 ${p.network}`);
    if (p.sizeBytes) parts.push(fmtSize(Number(p.sizeBytes)));
    return parts.join(' · ') || JSON.stringify(payload);
  }
  return String(payload);
}

const EVENT_ICON: Record<string, string> = {
  session_created:       '🆕',
  device_joined:         '📱',
  paired:                '🔗',
  repair_requested:      '🔄',
  room_scan_complete:    '🎥',
  ai_flag:               '🚨',
  exam_flag:             '⚠️',
  session_terminated:    '🚫',
  secondary_disconnected:'⚠️',
  looking_away_start:    '👀',
  looking_away_end:      '✅',
  device_status:         '🔋',
  lighting:              '💡',
  session_resumed:       '🔁',
};

// ── Session card ──────────────────────────────────────────────────────────────
function SessionCard({
  session,
  tick,
  onDetail,
}: {
  session: SessionSummary;
  tick:    number;
  onDetail:(id: string) => void;
}) {
  void tick; // forces re-render every second for live elapsed display

  const statusClass =
    session.terminated   ? 'badge--terminated' :
    session.status === 'active'  ? 'badge--connected'  :
    session.status === 'waiting' ? 'badge--connecting' :
                                   'badge--muted';

  const statusLabel =
    session.terminated   ? 'Terminated' :
    session.status === 'active'  ? 'Active'   :
    session.status === 'waiting' ? 'Waiting'  : 'Ended';

  const cardClass = [
    'session-card',
    session.terminated            ? 'session-card--terminated' :
    session.status === 'active'   ? 'session-card--active'     : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={cardClass}>
      <div className="session-card__head">
        <code className="session-card__id">{session.id.slice(0, 8)}…</code>
        <span className={`badge ${statusClass}`}>{statusLabel}</span>
      </div>

      {/* Clock freezes when session ends */}
      <div className="session-card__elapsed" style={session.status === 'ended' ? { color: 'var(--muted)' } : {}}>
        {elapsed(session)}
      </div>

      <div className="session-card__stats">
        <div className="stat-row">
          <span className="stat-icon">{session.paired ? '🔗' : '⏳'}</span>
          <span>{session.paired ? 'Mobile paired' : 'Waiting for mobile'}</span>
        </div>
        <div className="stat-row">
          <span className="stat-icon">{session.roomScanDone ? '🎥' : '⬜'}</span>
          <span className={session.roomScanDone ? '' : 'muted'}>
            {session.roomScanDone ? 'Room scan complete' : 'Scan pending'}
          </span>
        </div>
        <div className={`stat-row ${session.aiFlagCount > 0 ? 'stat-row--warn' : ''}`}>
          <span className="stat-icon">🚨</span>
          <span>{session.aiFlagCount} AI flag{session.aiFlagCount !== 1 ? 's' : ''}</span>
          {session.lastFlagAt && (
            <span className="muted small">{timeAgo(session.lastFlagAt)}</span>
          )}
        </div>
      </div>

      <button className="btn btn--sm" onClick={() => onDetail(session.id)}>
        Events &amp; Recordings
      </button>
    </div>
  );
}

// ── Detail modal ──────────────────────────────────────────────────────────────
function DetailModal({
  sessionId,
  sessionCreatedAt,
  events,
  recordings,
  onClose,
}: {
  sessionId:        string;
  sessionCreatedAt: string;
  events:           EventRow[];
  recordings:       RecordingFile[];
  onClose:          () => void;
}) {
  const primaryRef   = useRef<HTMLVideoElement>(null);
  const secondaryRef = useRef<HTMLVideoElement>(null);
  const scanRef      = useRef<HTMLVideoElement>(null);

  const hasPrimary   = recordings.some(r => r.name === 'primary.webm');
  const hasSecondary = recordings.some(r => r.name === 'secondary.webm');
  const hasScan      = recordings.some(r => r.name === 'scan.webm');
  const hasAny       = hasPrimary || hasSecondary || hasScan;

  // Seek both videos to the offset matching this event's timestamp
  const seekTo = useCallback((eventCreatedAt: string) => {
    const offsetSec = Math.max(
      0,
      (new Date(eventCreatedAt).getTime() - new Date(sessionCreatedAt).getTime()) / 1000,
    );
    for (const ref of [primaryRef, secondaryRef, scanRef]) {
      if (ref.current) {
        ref.current.currentTime = offsetSec;
        ref.current.play().catch(() => {});
      }
    }
  }, [sessionCreatedAt]);

  const flagEventTypes = new Set(['exam_flag', 'ai_flag']);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal--wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal__header">
          <h2>
            Session <code>{sessionId.slice(0, 8)}…</code>
            <span className="muted small" style={{ marginLeft: 10, fontWeight: 400 }}>
              started {new Date(sessionCreatedAt).toLocaleString()}
            </span>
          </h2>
          <button className="modal__close" onClick={onClose}>✕</button>
        </div>

        <div className="modal__body">

          {/* ── Inline video players ─────────────────────────────────── */}
          {hasAny && (
            <section className="modal-section">
              <h3 className="modal-section__title">
                Recordings — click ▶ seek on a flag event to jump to that moment
              </h3>
              <div className="recording-players">
                {hasPrimary && (
                  <div className="recording-player">
                    <p className="recording-player__label">Primary · Desktop</p>
                    <video
                      ref={primaryRef}
                      controls
                      preload="metadata"
                      className="recording-player__video"
                      src={`${API_BASE}/recordings/${sessionId}/primary.webm`}
                    />
                    <p className="recording-player__meta">
                      {fmtSize(recordings.find(r => r.name === 'primary.webm')?.size ?? 0)}
                    </p>
                  </div>
                )}
                {hasSecondary && (
                  <div className="recording-player">
                    <p className="recording-player__label">Secondary · Mobile</p>
                    <video
                      ref={secondaryRef}
                      controls
                      preload="metadata"
                      className="recording-player__video"
                      src={`${API_BASE}/recordings/${sessionId}/secondary.webm`}
                    />
                    <p className="recording-player__meta">
                      {fmtSize(recordings.find(r => r.name === 'secondary.webm')?.size ?? 0)}
                    </p>
                  </div>
                )}
                {hasScan && (
                  <div className="recording-player">
                    <p className="recording-player__label">360° Room Scan</p>
                    <video
                      ref={scanRef}
                      controls
                      preload="metadata"
                      className="recording-player__video"
                      src={`${API_BASE}/recordings/${sessionId}/scan.webm`}
                    />
                    <p className="recording-player__meta">
                      {fmtSize(recordings.find(r => r.name === 'scan.webm')?.size ?? 0)}
                    </p>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* ── Event log ───────────────────────────────────────────── */}
          <section className="modal-section">
            <h3 className="modal-section__title">Event log ({events.length})</h3>
            {events.length === 0 ? (
              <p className="muted">No events</p>
            ) : (
              <div className="event-log">
                {events.map((e) => {
                  const isFlag = flagEventTypes.has(e.eventType);
                  return (
                    <div
                      key={e.id}
                      className={`event-row event-row--${e.eventType.replace(/_/g, '-')}`}
                    >
                      <span className="event-row__time">
                        {new Date(e.createdAt).toLocaleTimeString()}
                      </span>
                      <span className="event-row__icon">{EVENT_ICON[e.eventType] ?? '•'}</span>
                      <span className="event-row__type">{e.eventType}</span>
                      {e.payload != null && (
                        <span className="event-row__payload muted">
                          {fmtPayload(e.payload)}
                        </span>
                      )}
                      {isFlag && hasAny && (
                        <button
                          className="btn btn--xs"
                          title="Seek recordings to this moment"
                          onClick={() => seekTo(e.createdAt)}
                        >
                          ▶ seek
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

        </div>
      </div>
    </div>
  );
}

// ── Main dashboard ────────────────────────────────────────────────────────────
type SocketStatus = 'connecting' | 'connected' | 'disconnected';

export default function App() {
  const [socketStatus, setSocketStatus] = useState<SocketStatus>('connecting');
  const [sessions,     setSessions]     = useState<SessionSummary[]>([]);
  const [aiAlerts,     setAiAlerts]     = useState<AiAlert[]>([]);
  const [lastSync,     setLastSync]     = useState<Date | null>(null);
  const [selectedId,   setSelectedId]   = useState<string | null>(null);
  const [detailEvents,    setDetailEvents]    = useState<EventRow[]>([]);
  const [detailRecordings,setDetailRecordings]= useState<RecordingFile[]>([]);
  const [loadingDetail,   setLoadingDetail]   = useState(false);
  const [tick,         setTick]         = useState(0);
  const [clearing,     setClearing]     = useState(false);

  const socketRef = useRef(createProctorSocket());

  // ── Tick every second — only needed for active sessions ─────────────────
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // ── Fetch session list ────────────────────────────────────────────────────
  const fetchSessions = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/sessions`);
      if (!res.ok) return;
      const data = await res.json() as SessionSummary[];
      setSessions(data);
      setLastSync(new Date());
    } catch { /* network */ }
  }, []);

  // ── Socket setup ──────────────────────────────────────────────────────────
  useEffect(() => {
    const socket = socketRef.current;

    socket.on('connect',    () => { setSocketStatus('connected');    fetchSessions(); });
    socket.on('disconnect', () => setSocketStatus('disconnected'));

    socket.on(SocketEvents.AI_FLAG, (payload: AiFlagPayload) => {
      const alertId = `${payload.sessionId}-${payload.ts}`;
      setAiAlerts(prev => [
        { alertId, sessionId: payload.sessionId, source: payload.source,
          label: payload.label, confidence: payload.confidence, ts: payload.ts },
        ...prev.slice(0, 9),
      ]);
      setSessions(prev => prev.map(s =>
        s.id === payload.sessionId
          ? { ...s, aiFlagCount: s.aiFlagCount + 1, lastFlagAt: new Date().toISOString() }
          : s
      ));
      setTimeout(() => setAiAlerts(prev => prev.filter(a => a.alertId !== alertId)), 7000);
    });

    socket.on(SocketEvents.SESSION_PAIRED, (payload: SessionPairedPayload) => {
      setSessions(prev => prev.map(s =>
        s.id === payload.sessionId ? { ...s, paired: true, status: 'active' } : s
      ));
    });

    socket.on(SocketEvents.SESSION_UNPAIRED, (payload: SessionUnpairedPayload) => {
      setSessions(prev => prev.map(s =>
        s.id === payload.sessionId ? { ...s, paired: false } : s
      ));
    });

    socket.on(SocketEvents.ROOM_SCAN_DONE, (payload: { sessionId: string }) => {
      setSessions(prev => prev.map(s =>
        s.id === payload.sessionId ? { ...s, roomScanDone: true } : s
      ));
    });

    // Session terminated by flag limit — mark immediately, no poll needed
    socket.on(SocketEvents.SESSION_CLOSED, (payload: SessionClosedPayload) => {
      setSessions(prev => prev.map(s =>
        s.id === payload.sessionId
          ? { ...s, terminated: true, status: 'ended', lastEventAt: new Date().toISOString() }
          : s
      ));
    });

    socket.on(SocketEvents.SESSION_LOOKING_AWAY, (payload: LookingAwayPayload) => {
      // Log to the session event feed via the REST poll — event appears on next 15 s tick.
      // Also store as a transient AI alert so the proctor sees it immediately.
      const label = payload.active ? 'Candidate looking away' : 'Candidate facing forward again';
      const alertId = `looking-away-${payload.sessionId}-${Date.now()}`;
      setAiAlerts(prev => [
        { alertId, sessionId: payload.sessionId, source: 'primary' as const,
          label, confidence: 1, ts: Date.now() },
        ...prev.slice(0, 9),
      ]);
      setTimeout(() => setAiAlerts(prev => prev.filter(a => a.alertId !== alertId)), 7000);
    });

    socket.on('session:created', () => { fetchSessions(); });

    return () => { socket.removeAllListeners(); };
  }, [fetchSessions]);

  // ── Poll every 15 s ───────────────────────────────────────────────────────
  useEffect(() => {
    fetchSessions();
    const id = setInterval(fetchSessions, 15_000);
    return () => clearInterval(id);
  }, [fetchSessions]);

  // ── Load detail ────────────────────────────────────────────────────────────
  const showDetail = useCallback(async (id: string) => {
    setSelectedId(id);
    setDetailEvents([]);
    setDetailRecordings([]);
    setLoadingDetail(true);
    try {
      const [evRes, recRes] = await Promise.all([
        fetch(`${API_BASE}/sessions/${id}/events`),
        fetch(`${API_BASE}/recordings/${id}`),
      ]);
      if (evRes.ok)  setDetailEvents(await evRes.json());
      if (recRes.ok) setDetailRecordings(await recRes.json());
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const clearAll = useCallback(async () => {
    if (!window.confirm('Delete ALL sessions, flags, and recordings (video files on disk)? This cannot be undone.')) return;
    setClearing(true);
    try {
      await fetch(`${API_BASE}/sessions/clear-all`, { method: 'POST' });
      setSessions([]);
      await fetchSessions();
    } finally {
      setClearing(false);
    }
  }, [fetchSessions]);

  const active  = sessions.filter(s => s.status === 'active').length;
  const waiting = sessions.filter(s => s.status === 'waiting').length;

  const selectedSession = sessions.find(s => s.id === selectedId);

  return (
    <div className="dash">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <header className="dash__header">
        <div className="dash__title">
          <h1><SifyLogo /></h1>
          <span className="dash__subtitle">Admin Dashboard</span>
        </div>
        <div className="dash__header-right">
          {lastSync && (
            <span className="dash__sync muted small">synced {timeAgo(lastSync)}</span>
          )}
          <button
            className="btn btn--sm btn--danger"
            onClick={clearAll}
            disabled={clearing || sessions.length === 0}
          >
            {clearing ? '…' : 'Clear All'}
          </button>
          <span className={`badge badge--${socketStatus}`}>{socketStatus}</span>
        </div>
      </header>

      {/* ── AI Alert strip ──────────────────────────────────────────────── */}
      {aiAlerts.length > 0 && (
        <div className="alert-strip">
          {aiAlerts.map(a => (
            <div key={a.alertId} className="alert-chip">
              <span>🚨 <strong>{a.label}</strong> on <strong>{a.source}</strong> —{' '}
                session <code>{a.sessionId.slice(0, 6)}</code> ({Math.round(a.confidence * 100)}%)</span>
              <button
                className="alert-chip__close"
                onClick={() => setAiAlerts(p => p.filter(x => x.alertId !== a.alertId))}
              >✕</button>
            </div>
          ))}
        </div>
      )}

      {/* ── Stats bar ───────────────────────────────────────────────────── */}
      <div className="stats-bar">
        <div className="stats-bar__item">
          <span className="stats-bar__num">{sessions.length}</span>
          <span className="stats-bar__label">total</span>
        </div>
        <div className="stats-bar__item stats-bar__item--active">
          <span className="stats-bar__num">{active}</span>
          <span className="stats-bar__label">active</span>
        </div>
        <div className="stats-bar__item">
          <span className="stats-bar__num">{waiting}</span>
          <span className="stats-bar__label">waiting</span>
        </div>
        <div className="stats-bar__item">
          <span className="stats-bar__num">{aiAlerts.length}</span>
          <span className="stats-bar__label">live flags</span>
        </div>
      </div>

      {/* ── Session grid ────────────────────────────────────────────────── */}
      <main className="dash__main">
        {sessions.length === 0 ? (
          <div className="no-sessions">
            <p>No sessions yet.</p>
            <p className="muted small">Start a session from the candidate window to see it here.</p>
          </div>
        ) : (
          sessions.map(s => (
            <SessionCard key={s.id} session={s} tick={tick} onDetail={showDetail} />
          ))
        )}
      </main>

      {/* ── Detail modal ────────────────────────────────────────────────── */}
      {selectedId && selectedSession && (
        <DetailModal
          sessionId={selectedId}
          sessionCreatedAt={selectedSession.createdAt}
          events={loadingDetail ? [] : detailEvents}
          recordings={loadingDetail ? [] : detailRecordings}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
