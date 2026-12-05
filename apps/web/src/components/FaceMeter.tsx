export function FaceMeter({ faceCount, streak, required }: { faceCount: number; streak: number; required: number }) {
  return (
    <div className="face-meter">
      <div className="face-meter__row">
        <span className="face-meter__label">Face detection</span>
        <span className={`badge ${faceCount === 1 ? 'badge--connected' : faceCount === 0 ? 'badge--err' : 'badge--connecting'}`}>
          {faceCount === 0 ? 'No face' : faceCount === 1 ? '✓ 1 person' : `${faceCount} people`}
        </span>
      </div>
      <div className="face-meter__bar-wrap">
        <div className="face-meter__bar" style={{ width: `${Math.min(streak / required, 1) * 100}%` }} />
      </div>
      <p className="face-meter__hint muted small">
        {faceCount === 1
          ? streak >= required ? 'Identity confirmed' : `Confirming… ${streak}/${required}`
          : faceCount > 1 ? '⚠️ Multiple people — only candidate allowed'
          : 'Point mobile camera at your face and sit in front of laptop camera'}
      </p>
    </div>
  );
}
