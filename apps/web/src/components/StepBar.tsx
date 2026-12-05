const STEPS    = ['Pair Mobile', '360° Scan', 'AI Check', 'Face Check', 'Take Exam'];
const STEP_MAP: Record<string, number> = {
  idle: -1, loading: -1, waiting: 0,
  paired: 1, scanning: 1, processing: 2,
  scan_issues: 2, front_cam: 3, ready: 4, exam: 4, frozen: -1, terminated: -1,
};

export function StepBar({ current }: { current: string }) {
  const active = STEP_MAP[current] ?? -1;
  return (
    <div className="step-bar">
      {STEPS.map((label, i) => (
        <div key={label}
          className={`step-bar__item ${i < active ? 'step-bar__item--done' : i === active ? 'step-bar__item--active' : ''}`}
        >
          <div className="step-bar__dot">{i < active ? '✓' : i + 1}</div>
          <span className="step-bar__label">{label}</span>
        </div>
      ))}
    </div>
  );
}
