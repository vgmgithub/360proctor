import type { ExamFlagType, LookAwayDirection } from '@360/shared';
import type { FlagStatus } from '../lib/types.js';

// ── Dashboard exam status panel (v3.5.28) ─────────────────────────────────────
export function ExamStatusPanel({
  faceCount, angleOk, lookingAway, lookingAwayDir, flagStatuses, flagThresholds, alertLog,
}: {
  faceCount: number;
  angleOk: boolean | null;
  lookingAway: boolean;
  lookingAwayDir: LookAwayDirection | null;
  flagStatuses: Partial<Record<ExamFlagType, FlagStatus>>;
  flagThresholds: Record<ExamFlagType, number>;
  alertLog: Array<{ts: string; msg: string; kind: 'ok'|'warn'|'err'}>;
}) {
  const faceIcon  = faceCount === 0 ? '👤' : faceCount === 1 ? '✓' : '👥';
  const faceLbl   = faceCount === 0 ? 'No face' : faceCount === 1 ? 'Present' : `${faceCount} people`;
  const faceCls   = faceCount === 1 ? 'ok' : 'err';

  const angleLbl  = angleOk === null ? 'Checking…' : angleOk ? 'Good' : 'Off-angle';
  const angleCls  = angleOk === null ? 'gray' : angleOk ? 'ok' : 'warn';

  const dirLabel: Record<string, string> = { L: 'Left', R: 'Right', U: 'Up', D: 'Down' };
  const awayLbl   = lookingAway ? (dirLabel[lookingAwayDir ?? ''] ?? 'Yes') : 'OK';
  const awayCls   = lookingAway ? 'warn' : 'ok';

  const noFaceRem  = flagStatuses.no_face?.remaining ?? flagThresholds.no_face;
  const multiFaceRem = flagStatuses.multi_face?.remaining ?? flagThresholds.multi_face;
  const badgeKind  = (rem: number, max: number): 'ok'|'warn'|'err' =>
    rem >= max ? 'ok' : rem <= 1 ? 'err' : 'warn';

  return (
    <div className="stat-panel">
      <div className="stat-cards">
        <DashStatCard icon={faceIcon}  label="Face"         value={faceLbl}  valueCls={`stat-${faceCls}`}  iconCls={`stat-card__icon--${faceCls}`}  />
        <DashStatCard icon="👁"        label="Camera angle" value={angleLbl} valueCls={`stat-${angleCls}`} iconCls={`stat-card__icon--${angleCls}`} />
        <DashStatCard icon="👀"        label="Looking away" value={awayLbl}  valueCls={`stat-${awayCls}`}  iconCls={`stat-card__icon--${awayCls}`}  />
        <DashStatCard
          icon="🛡" label="Exam" value="In progress" valueCls="stat-ok" iconCls="stat-card__icon--ok"
          style={{ background: 'rgba(22,163,74,.05)', borderColor: 'rgba(22,163,74,.2)' }}
        />
      </div>
      <div className="alert-log">
        <p className="alert-log__title">Event log</p>
        {alertLog.length === 0 ? (
          <p className="alert-log__empty">No events yet</p>
        ) : alertLog.map((e, i) => (
          <div key={i} className="alert-log__row">
            <span className="alert-log__time">{e.ts}</span>
            <span className={`alert-log__badge alb-${e.kind}`}>{e.kind.toUpperCase()}</span>
            <span className="alert-log__msg">{e.msg}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DashStatCard({ icon, label, value, valueCls, iconCls, style }: {
  icon: string; label: string; value: string; valueCls: string; iconCls: string; style?: React.CSSProperties;
}) {
  return (
    <div className="stat-card" style={style}>
      <div className={`stat-card__icon ${iconCls}`}>{icon}</div>
      <div>
        <p className="stat-card__label">{label}</p>
        <p className={`stat-card__value ${valueCls}`}>{value}</p>
      </div>
    </div>
  );
}
