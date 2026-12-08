import type { DetectedObject } from './types.js';
import { PERSON_MERGE_IOU, PERSON_MERGE_CONTAIN, FRONTAL_EYE_RATIO } from './constants.js';

// Greedy 1-D clustering of headings on a circle. Returns the per-cluster sighting
// counts. Bridges flicker (consecutive pan samples are well under the threshold) but
// splits on the genuine blank-angle gap between two separated screens.
export function clusterHeadingCounts(headings: number[], thresholdDeg: number): number[] {
  const xs = headings.filter(h => Number.isFinite(h)).sort((a, b) => a - b);
  if (xs.length === 0) return [];
  const clusters: number[] = [1];
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] - xs[i - 1] > thresholdDeg) clusters.push(1);
    else clusters[clusters.length - 1]++;
  }
  // Circular merge: if the first and last clusters wrap within the threshold across
  // the 0°/360° seam, they're really one cluster.
  if (clusters.length > 1) {
    const wrapGap = 360 - xs[xs.length - 1] + xs[0];
    if (wrapGap <= thresholdDeg) {
      const last = clusters.pop()!;
      clusters[0] += last;
    }
  }
  return clusters;
}

// Compare two ImageData objects and return percentage of pixels that changed.
// Used to detect motion during 360° scan — if low motion, ask candidate to pan.
export function getFrameDifference(prev: ImageData | null, curr: ImageData): number {
  if (!prev) return 0;
  const prevData = prev.data;
  const currData = curr.data;
  let changedPixels = 0;
  const threshold = 30; // pixel difference threshold (0-255)

  for (let i = 0; i < currData.length; i += 4) {
    // Compare RGB channels (skip alpha), allow for lighting variations
    const r = Math.abs(currData[i]     - prevData[i]);
    const g = Math.abs(currData[i + 1] - prevData[i + 1]);
    const b = Math.abs(currData[i + 2] - prevData[i + 2]);
    if (r > threshold || g > threshold || b > threshold) {
      changedPixels++;
    }
  }

  return changedPixels / (currData.length / 4);
}

// ── Distinct-object counting via spatial de-duplication (v3.5.27) ──────────
// Generic helper: given predictions and a list of COCO classes, merge all boxes
// that overlap or are contained, counting only distinct ones. Unifies logic for
// person de-duplication (exam & scan phases) and screen de-duplication (scan).
// COCO-SSD frequently double-labels or double-boxes a single object — a raised
// arm on a person, or a screen labeled as both "laptop" AND "tv" — so raw counts
// are unreliable. This greedily merges overlapping boxes (largest first, dropping
// later ones that overlap/contain) and returns genuinely distinct objects.
export interface TrackDetection { bbox: [number, number, number, number]; score: number }

// Same greedy merge as distinctObjectCount, but returns the KEPT boxes (with
// scores) instead of only their count — needed by the scan screen tracker
// (v3.5.40). distinctObjectCount delegates here, so counting behavior is
// byte-identical to the pre-refactor implementation.
export function distinctObjectBoxes(
  preds: DetectedObject[],
  classes: string[],
  minScore: number,
  mergeIoU: number = PERSON_MERGE_IOU,
  mergeContain: number = PERSON_MERGE_CONTAIN,
): TrackDetection[] {
  const cand = preds
    .filter((p) => classes.includes(p.class) && p.score >= minScore)
    .map((p) => ({ bbox: p.bbox as [number, number, number, number], score: p.score }))
    .sort((a, b) => b.bbox[2] * b.bbox[3] - a.bbox[2] * a.bbox[3]); // largest area first
  const kept: TrackDetection[] = [];
  for (const c of cand) {
    const dup = kept.some((k) => boxIoU(k.bbox, c.bbox) > mergeIoU
                              || containedFraction(c.bbox, k.bbox) > mergeContain);
    if (!dup) kept.push(c);
  }
  return kept;
}

export function distinctObjectCount(
  preds: DetectedObject[],
  classes: string[],
  minScore: number,
  mergeIoU: number = PERSON_MERGE_IOU,
  mergeContain: number = PERSON_MERGE_CONTAIN,
): number {
  return distinctObjectBoxes(preds, classes, minScore, mergeIoU, mergeContain).length;
}

// Backward-compat alias: person de-duplication for exam-phase multi-face detection.
// Merge thresholds are overridable so the room camera can use a looser merge.
export function distinctPersonCount(
  preds: DetectedObject[],
  minScore: number,
  mergeIoU: number = PERSON_MERGE_IOU,
  mergeContain: number = PERSON_MERGE_CONTAIN,
): number {
  return distinctObjectCount(preds, ['person'], minScore, mergeIoU, mergeContain);
}

// Screen de-duplication for 360 scan: merges laptop + tv + monitor boxes via overlap.
export function distinctScreenCount(preds: DetectedObject[], minScore: number): number {
  return distinctObjectCount(preds, ['laptop', 'tv', 'monitor'], minScore);
}

// Intersection-over-union of two [x, y, w, h] boxes.
export function boxIoU(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

// Fraction of box `inner` that lies inside box `outer`.
export function containedFraction(inner: [number, number, number, number], outer: [number, number, number, number]): number {
  const ix = Math.max(0, Math.min(inner[0] + inner[2], outer[0] + outer[2]) - Math.max(inner[0], outer[0]));
  const iy = Math.max(0, Math.min(inner[1] + inner[3], outer[1] + outer[3]) - Math.max(inner[1], outer[1]));
  const innerArea = inner[2] * inner[3];
  return innerArea > 0 ? (ix * iy) / innerArea : 0;
}

// ── Robust head-pose readout (v3.5.21) ───────────────────────────────────────
// The raw nose-offset yaw above is UNRELIABLE for telling a profile from a frontal
// face: when the head turns, face-api places the occluded eye next to the visible
// one, so the inter-eye span collapses and the nose lands near the (now tiny)
// eye-midpoint → yaw ≈ 0. A strong profile therefore reads as "frontal" (yaw≈0).
// That single flaw corrupted BOTH the camera-angle check (a frontal + a profile
// looked like the same angle) and the facing-phone guidance (false both ways).
//
// `eyeRatio` = inter-eye span ÷ face-box width. This does NOT collapse: it is large
// head-on and shrinks monotonically as the head turns, so it cleanly separates a
// frontal face from a profile regardless of the noisy yaw.
//
// `pitch` (v3.5.24, fixed v3.5.42) = signed offset of the nose tip from the EYE
// LINE, measured PERPENDICULAR to it (roll-corrected) and normalized by the
// INTER-OCULAR span. Pitch grows when looking down, shrinks when looking up
// (v3.5.34 device-verified orientation). The v3.5.42 fix replaced the old
// `(noseTipY − eyeMidY) / boxH` formula, which had two structural flaws that
// made "Looking Down" dominate the looking-away verdicts:
//   • boxH normalization — the TinyFaceDetector box height is noisy and SHRINKS
//     under any yaw turn or detection jitter, which INFLATED pitch → a sideways
//     turn leaked into the down axis ("left turn reads as down").
//   • no roll correction — raw image-Y difference bled head tilt into pitch.
// Perpendicular-to-eye-line ÷ inter-ocular-span is scale-invariant, roll-immune,
// and decoupled from yaw. NOTE: the units changed (~3× larger than the old boxH
// units); the LOOKING_AWAY_PITCH_* deltas were rescaled to match, and the
// looking-away check now requires a CALIBRATED per-person baseline (no default).
export type FacePose = { yaw: number; pitch: number; eyeRatio: number; frontal: boolean };
export function readFacePose(res: any): FacePose | null {
  if (!res || !res.landmarks) return null;
  const lm = res.landmarks;
  const leftPts  = lm.getLeftEye()  as Array<{ x: number; y: number }>;
  const rightPts = lm.getRightEye() as Array<{ x: number; y: number }>;
  const nosePts  = lm.getNose()     as Array<{ x: number; y: number }>;
  const lx   = leftPts.reduce((s, p) => s + p.x, 0)  / leftPts.length;
  const ly   = leftPts.reduce((s, p) => s + p.y, 0)  / leftPts.length;
  const rx   = rightPts.reduce((s, p) => s + p.x, 0) / rightPts.length;
  const ry   = rightPts.reduce((s, p) => s + p.y, 0) / rightPts.length;
  // Roll-corrected face frame (v3.5.42): û along the eye line, v̂ perpendicular
  // to it (points chin-ward at zero roll). Using the true eye-line direction
  // instead of raw image axes keeps a head TILT out of both yaw and pitch.
  const ex = rx - lx, ey = ry - ly;
  const span = Math.hypot(ex, ey); // inter-ocular distance (roll-immune, vs old |Δx|)
  if (span < 5) return null;       // eyes essentially collapsed — pose unmeasurable (was: fake yaw=0)
  const ux = ex / span, uy = ey / span;   // û — along eye line
  const vx = -uy,       vy = ux;          // v̂ — perpendicular (down-face at roll 0)
  const midX = (lx + rx) / 2, midY = (ly + ry) / 2;
  // Yaw: nose offset ALONG the eye line (same landmark choice as before).
  const nYaw = nosePts[nosePts.length - 1];
  const yaw  = ((nYaw.x - midX) * ux + (nYaw.y - midY) * uy) / span;
  // Pitch: nose tip offset PERPENDICULAR to the eye line, ÷ inter-ocular span.
  const noseTip = nosePts[3] ?? nosePts[nosePts.length - 1];
  const pitch   = ((noseTip.x - midX) * vx + (noseTip.y - midY) * vy) / span;
  const boxW = res.detection?.box?.width ?? 0;
  const eyeRatio = boxW > 0 ? span / boxW : 0;
  // Frontal-ness keyed on eyeRatio (the reliable signal), not the collapsing yaw.
  const frontal = eyeRatio >= FRONTAL_EYE_RATIO;
  return { yaw, pitch, eyeRatio, frontal };
}

// Format a yaw value (or null) for the debug overlay.
export function fmtYaw(v: number | null): string {
  return v === null ? '—' : v.toFixed(3);
}

// Minimal angular difference between two headings, in degrees (0–180),
// handling the 0°/360° wraparound.
export function angularDiff(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

// Mean absolute difference between two scene signatures (values 0..1).
// Mismatched lengths (shouldn't happen — fixed grid) count as maximally
// different so a bad frame can never suppress a keyframe.
export function signatureDistance(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// ── Scan screen tracker (v3.5.40, Layer 3) ──────────────────────────────────
// Cross-frame identity for screens seen by the room camera during the 360°
// scan. Motivation: Layer 1 only catches ≥2 screens SIMULTANEOUSLY in one
// frame, and Layer 2 (heading clustering) only works when the phone's
// orientation sensor streams — so before v3.5.40 a second laptop appearing
// LATER in a sensor-less scan was silently treated as the original.
//
// Association rules per detection (largest-first, de-duplicated boxes):
//   same track ⇔ bbox IoU ≥ cfg.iouSame (consecutive-tick continuity while
//                panning) OR heading within cfg.headingSameDeg (sensor mode —
//                also re-merges the 360° wrap revisit of the FIRST screen).
//   new track  ⇔ no association AND one of:
//                • no tracks yet
//                • ≥2 de-duplicated screens in THIS frame (genuinely distinct)
//                • sensor mode: heading ≥ cfg.headingNewDeg from EVERY track
//                • sensor-less: no screen seen for ≥ cfg.gapTicks (a real
//                  disappearance gap — flicker cannot open tracks)
//   otherwise  → glued to the most recently seen track (flicker/fast-pan).
// A track may absorb at most ONE detection per tick, so two simultaneous
// screens can never merge into one track.
//
// Returns the tracks that need a fresh evidence frame captured by the caller
// (newly created, or best-score improved) — frame capture is a DOM concern
// and stays out of this pure module.
export interface ScreenTrack {
  id: number;
  lastBbox: [number, number, number, number];
  lastHeading: number | null;
  firstTick: number;
  lastTick: number;
  hits: number;
  headings: number[];
  bestScore: number;
  bestFrame: string | null;
}
export interface ScreenTrackCfg {
  iouSame: number;        // bbox overlap ⇒ same track (only while temporally adjacent)
  iouMaxGapTicks: number; // bbox continuity only holds across ≤ this many ticks — a stale
                          // bbox must not capture a NEW screen that happens to appear at a
                          // similar frame position later in the pan
  headingSameDeg: number; // heading proximity ⇒ same track (sensor mode)
  headingNewDeg: number;  // heading separation required to open a new track (sensor mode)
  gapTicks: number;       // sensor-less: disappearance gap required to open a new track
}
export function updateScreenTracks(
  tracks: ScreenTrack[],
  detections: TrackDetection[],
  heading: number | null,
  tick: number,
  lastAnyScreenTick: number,
  cfg: ScreenTrackCfg,
): ScreenTrack[] {
  const updatedThisTick = new Set<ScreenTrack>();
  const needFrame: ScreenTrack[] = [];

  for (const det of detections) {
    // ── Associate to the best matching track not yet consumed this tick ──
    let best: ScreenTrack | null = null;
    let bestAssoc = 0;
    for (const t of tracks) {
      if (updatedThisTick.has(t)) continue;
      const iou = boxIoU(t.lastBbox, det.bbox);
      const hd  = heading !== null && t.lastHeading !== null ? angularDiff(heading, t.lastHeading) : null;
      // Bbox continuity is only meaningful across adjacent ticks — a track's
      // stale lastBbox from several ticks ago must not capture a DIFFERENT
      // screen that later appears at a similar frame position (e.g. both
      // laptops centered in frame at their respective pan headings). An
      // explicit heading contradiction (≥ the new-track separation) vetoes
      // IoU association outright.
      const recent             = tick - t.lastTick <= cfg.iouMaxGapTicks;
      const headingContradicts = hd !== null && hd > cfg.headingNewDeg;
      const sameByIou     = recent && !headingContradicts && iou >= cfg.iouSame;
      const sameByHeading = hd !== null && hd <= cfg.headingSameDeg;
      if (!sameByIou && !sameByHeading) continue;
      const assoc = iou + (sameByHeading ? 1 - (hd as number) / cfg.headingSameDeg : 0);
      if (assoc > bestAssoc) { bestAssoc = assoc; best = t; }
    }

    if (!best) {
      const canOpenNew =
        tracks.length === 0 ||
        detections.length > 1 || // ≥2 de-duplicated screens in one frame are genuinely distinct
        (heading !== null
          ? tracks.every(t => t.lastHeading === null || angularDiff(heading, t.lastHeading) > cfg.headingNewDeg)
          : tick - lastAnyScreenTick >= cfg.gapTicks);
      if (canOpenNew) {
        const t: ScreenTrack = {
          id: tracks.length + 1,
          lastBbox: det.bbox,
          lastHeading: heading,
          firstTick: tick,
          lastTick: tick,
          hits: 1,
          headings: heading !== null ? [heading] : [],
          bestScore: det.score,
          bestFrame: null,
        };
        tracks.push(t);
        updatedThisTick.add(t);
        needFrame.push(t);
        continue;
      }
      // Flicker glue: not associable, not justified as new → attach to the
      // most recently seen track so a fast pan can't fragment one screen.
      best = tracks.reduce((a, b) => (b.lastTick > a.lastTick ? b : a));
      if (updatedThisTick.has(best)) continue; // already consumed — drop this detection
    }

    best.lastBbox = det.bbox;
    if (heading !== null) { best.lastHeading = heading; best.headings.push(heading); }
    best.lastTick = tick;
    best.hits++;
    if (best.bestFrame === null || det.score > best.bestScore + 0.05) {
      best.bestScore = Math.max(best.bestScore, det.score);
      needFrame.push(best);
    }
    updatedThisTick.add(best);
  }

  return needFrame;
}

// ── iTest auto-proctoring head pose (v3.5.45) ────────────────────────────────
// Ported 1:1 from the iTest exam engine (examproctor.js `faceYawPitch`) so the
// laptop's looking-away verdicts match iTest's. Uses face-api 68-pt landmarks:
// nose tip (30) vs the midpoint of the OUTER eye corners (36, 45), normalised by
// the eye span → yaw (signed, + = nose toward frame-right). Pitch = where the
// nose tip sits within the eyes→mouth-corners span (48, 54); self-normalising
// and distance-proof. Judged against a rolling-median baseline, not absolutes.
export interface HeadYawPitch { yaw: number; pitch: number }
export function itestFaceYawPitch(res: any): HeadYawPitch | null {
  try {
    const lm  = res?.landmarks;
    const pos = lm?.positions ?? lm?._positions;
    if (!pos || pos.length < 68) return null;
    const le = pos[36], re = pos[45], nt = pos[30], ml = pos[48], mr = pos[54];
    const span = Math.abs(re.x - le.x);
    const eyeMidY = (le.y + re.y) / 2, mouthMidY = (ml.y + mr.y) / 2;
    const vspan = mouthMidY - eyeMidY;
    if (span <= 0 || vspan <= 0) return null;
    return { yaw: (nt.x - (le.x + re.x) / 2) / span, pitch: (nt.y - eyeMidY) / vspan };
  } catch { return null; }
}

export function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// MoveNet SinglePose head check (iTest poseLoop). `kp` = 17 keypoints in PIXEL
// coords {x, y, score} (COCO order: 0 nose, 1 L-eye, 2 R-eye, 5/6 shoulders).
// Returns 'forward' (facing the screen), 'left'/'right' (head turned), or null
// (dead-band between the two ratios, or keypoints not confident enough).
export type HeadTurn = 'forward' | 'left' | 'right' | null;
export function movenetHeadTurn(
  kp: { x: number; y: number; score: number }[],
  minScore: number, fwdRatio: number, awayRatio: number,
): HeadTurn {
  if (!kp || kp.length < 7) return null;
  const nose = kp[0], lEye = kp[1], rEye = kp[2], lSh = kp[5], rSh = kp[6];
  if (!(nose.score > minScore && lEye.score > minScore && rEye.score > minScore)) return null;
  const shoulderW = (lSh.score > minScore && rSh.score > minScore) ? Math.hypot(lSh.x - rSh.x, lSh.y - rSh.y) : 0;
  const eyeMid = (lEye.x + rEye.x) / 2, eyeSpan = Math.abs(rEye.x - lEye.x);
  const scale = shoulderW > 0 ? shoulderW : eyeSpan * 3;   // fallback scale if torso hidden
  if (eyeSpan <= 0 || eyeSpan <= scale * 0.10) return null;
  const ratio = Math.abs(nose.x - eyeMid) / eyeSpan;
  if (ratio < fwdRatio) return 'forward';
  if (ratio > awayRatio) return (nose.x - eyeMid) > 0 ? 'right' : 'left';
  return null;
}
