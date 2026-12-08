import { EXAM_FLAG_TYPES, type ExamFlagType, type LookAwayDirection } from '@360/shared';
import { FLAG_TYPES, FLAG_CONFIG, FLAG_THRESHOLDS_LS_KEY } from './constants.js';

// Human-readable label for a scan issue, given the COCO class, which camera saw it,
// and the peak per-frame count. Free-text — ScanIssuesPayload.label is a plain string.
export function scanIssueLabel(cls: string, source: 'primary' | 'secondary', count: number): string {
  if (cls === 'person')
    return source === 'secondary' ? 'Someone is in the room' : 'Multiple people detected';
  if (cls === 'cell phone') return 'Mobile phone detected in room';
  if (cls === 'laptop')  return count > 1 ? `${count} screens detected simultaneously`  : 'Extra laptop detected';
  if (cls === 'tv')      return count > 1 ? `${count} screens detected simultaneously`  : 'TV / screen detected';
  if (cls === 'monitor') return count > 1 ? `${count} screens detected simultaneously` : 'Extra monitor detected';
  if (cls === 'screen_positions') return `Screen detected at ${count} separate positions — possible extra device`;
  if (cls === 'screen_times') return `Screen detected at ${count} separate moments — possible extra device (review)`;
  if (cls === 'laptop_missing') return 'Exam laptop was not visible in the room scan';
  if (cls === 'low_scene_diversity') return 'Room not adequately shown — the pan covered too little of the room';
  if (cls === 'left_seat') return 'Candidate left the seat during the room scan';
  return cls;
}

// Specific, actionable remediation for a detected scan issue — keyed off the
// human label so the candidate is told exactly what to fix (v3.5.17), instead of
// a generic "remove prohibited items".
export function scanIssueAdvice(label: string): string {
  const l = label.toLowerCase();
  // v3.5.40 — these two contain the words "laptop"/"room", so they must be
  // matched BEFORE the generic extra-laptop/screen branch below.
  if (l.includes('not visible in the room scan'))
    return 'During the pan, make sure your exam laptop and desk clearly appear in the phone camera.';
  if (l.includes('not adequately shown'))
    return 'Hold the phone at room level and turn slowly in a full circle so walls and furniture are visible — avoid pointing at the ceiling or floor.';
  if (l.includes('someone') || l.includes('people'))
    return 'Make sure you are alone — ask anyone else to leave the room.';
  if (l.includes('phone') || l.includes('mobile'))
    return 'Remove any extra mobile phone from the room (only your paired phone is allowed).';
  if (l.includes('laptop') || l.includes('monitor') || l.includes('screen') || l.includes('tv'))
    return 'Only your exam computer is allowed — switch off or remove any extra laptop, monitor or TV.';
  if (l.includes('no candidate') || l.includes('left the seat'))
    return 'Stay seated and keep your face in front of the laptop camera during the scan.';
  return 'Remove the flagged item, then retry the scan.';
}

// Human phrasing for a looking-away direction (v3.5.24).
export function lookAwayLabel(dir: LookAwayDirection | null | undefined): string {
  switch (dir) {
    case 'left':  return 'looking left';
    case 'right': return 'looking right';
    case 'up':    return 'looking up';
    case 'down':  return 'looking down';
    default:      return 'looking away';
  }
}

// Load per-flag limits, defaulting to the last values the examiner used (localStorage),
// falling back to the FLAG_CONFIG defaults. Clamped to a sane 1–99 range. (v3.5.19)
export function loadFlagThresholds(): Record<ExamFlagType, number> {
  const out = Object.fromEntries(EXAM_FLAG_TYPES.map(t => [t, FLAG_CONFIG[t].threshold])) as Record<ExamFlagType, number>;
  try {
    const raw = localStorage.getItem(FLAG_THRESHOLDS_LS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Record<ExamFlagType, number>>;
      for (const t of FLAG_TYPES) {
        const v = saved[t];
        if (typeof v === 'number' && v >= 1 && v <= 99) out[t] = Math.round(v);
      }
    }
  } catch { /* ignore malformed storage */ }
  return out;
}
