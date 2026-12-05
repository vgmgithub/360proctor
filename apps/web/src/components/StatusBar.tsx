import type { RtcState } from '../lib/types.js';

export function StatusBar({ rtcState, sessionId }: { rtcState: RtcState; sessionId?: string | null }) {
  return (
    <section className="card status-grid">
      <div className="status-item">
        <span className="status-item__label">WebRTC</span>
        <span className={`badge ${rtcState === 'connected' ? 'badge--connected' : rtcState === 'failed' ? 'badge--err' : 'badge--connecting'}`}>
          {rtcState}
        </span>
      </div>
      {sessionId && (
        <div className="status-item" style={{ gridColumn: '1 / -1' }}>
          <span className="status-item__label">Session ID</span>
          <code style={{ fontSize: 11, wordBreak: 'break-all' }}>{sessionId}</code>
        </div>
      )}
    </section>
  );
}
