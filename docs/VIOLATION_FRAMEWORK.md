# VIOLATION_FRAMEWORK.md — Violations, Warnings, Evidence & Termination

> Reviewed at **v3.5.39**. Client: `apps/web/src/hooks/useDetectionLoop.ts` (emit/checkFlag), `App.tsx` (state, timeline, tab-switch, ACK handling in `usePrimarySocket.ts`). Server: `server/src/sockets/index.ts` (`exam:flag`) + `db/models/SessionFlag`. Companions: [AI_PIPELINE.md](AI_PIPELINE.md), [EVENT_FLOW.md](EVENT_FLOW.md).
> **Classification: ✅ Stable.** (Per-frame firing of mobile/laptop flags is an accepted product decision, not a defect — §7.)

---

## 1. Two Tiers

| Tier | Members | Counts toward termination? | Channel |
|---|---|---|---|
| **Counted violations** | `no_face`, `multi_face`, `mobile_detected`, `laptop_detected`, `tab_switch` | **Yes** — server increments `SessionFlag`, terminates at threshold | `exam:flag` → `exam:flagAck` |
| **Advisory** | `looking_away`, angle-change, `phone_moved`, `room_paused`, room-stale | **No** — banners + timeline evidence only | `session:lookingAway` / `phoneMoved` / `roomPaused` + local snapshots |

`looking_away` exists in `ExamFlagType` (shared) but is emitted **advisory-only** — there is deliberately **no `checkFlag` call** for it (head-pose too noisy to end an exam on). See AI_PIPELINE §7.

## 2. Detection → Emit (client)

Per camera per 1 Hz tick, Step 4 computes the raw condition (AI_PIPELINE §4/§7), then:

- **`checkFlag(type, source, active, …)`** wraps **`emitExamFlag`** with clear-streak logic:
  - `active=false` → increment `flagClearRef[key]`; after `FLAG_CLEAR_RESET_TICKS` (2) clear ticks, **delete** the debounce entry so the *next* occurrence is treated as fresh (not swallowed by a stale window).
  - `active=true` → reset clear streak, call `emitExamFlag`.
- **`emitExamFlag`** — key `ef-{type}-{source}`; if `now − lastFlagRef[key] < EXAM_FLAG_DEBOUNCE_MS` (10 s) return; else stamp, **fire immediate candidate banner** (`FLAG_ALERT_MESSAGE`, before server ACK), capture evidence frame (boxes drawn only in debug), push to `flagSnapshots[type]` (cap 8), emit `exam:flag{sessionId, flagType, source, threshold, ts}`.

Sustain requirements (before `active` can be true) live per flag: no_face 5 ticks; multi_face 3 (primary)/2 (secondary); mobile/laptop per-frame; tab_switch on the browser event. `tab_switch` shares the same `lastFlagRef` namespace (`ef-tab_switch-primary`).

## 3. Server Counting & Termination (`exam:flag`)

```
findOrCreate SessionFlag(sessionId, flagType) { defaults: count 0, threshold: payload.threshold ?? 5 }
flag.increment('count')                      // atomic SQL UPDATE — race-safe under the event loop
persist SessionEvent 'exam_flag'
emit exam:flagAck{count, threshold, remaining} → primary (+ proctors, with source)
if count ≥ threshold:  emit session:closed → session + proctors;  Session.status='ended'
```

Counter granularity = **per session + per flagType** (unique row); it is **not** per-source — a `no_face` from the laptop and one from the room camera add to the same total (intended). Threshold arrives in each payload (client-trusted; PoC deferral — §7).

## 4. ACK Handling (`usePrimarySocket`)

Updates `flagStatuses[type] = {count, threshold, remaining}`; on `remaining===0` records the terminating flag; renders "⚠ {label} — Warning {count}/{threshold} · {remaining} left". Actual state transition to `terminated` comes from the server's `session:closed`.

## 5. Warning / Alert Framework

- **`activeAlert`** — single-slot banner, `alertTimerRef`-managed (default 6 s; custom durations e.g. frozen-feed 15 s). *(cleanup debt: not cleared in `resetToIdle` — benign, PROJECT_REVIEW L-4.)*
- **`alertLog`** — 10-entry rolling `{ts, msg, kind}`, fed by alert changes + looking-away activations; shown in `ExamStatusPanel`.
- **Evidence timeline** — `timelineSnaps` memo merges `flagSnapshots` (violations, ≤8/flag) + `advisorySnapshots` (≤40) sorted by `ts` → `ExamTimeline` strip: violation vs advisory styling, 💻/📱 source sticker, auto-scroll only when the list grows.
- **Debug panel (v3.5.35)** — always-on health rows (room feed live/frozen, framesDecoded, last phone-move); angle view with the live vote buffer; per-flag live inputs (counts + streaks vs thresholds, both cameras) — the tool for reproducing false positives.

## 6. Evidence Data Model

`FlagSnapshot {ts, frame(base64 dataURL), source}` — captured client-side at emit; `TimelineSnapshot` adds `kind:'violation'|'advisory'` + label/icon. Server persistence is the `SessionEvent` audit log (`exam_flag`, `ai_flag`, `room_scan_complete`, `session_terminated`, …) with native JSON payloads; `.webm` recordings on disk are the durable media (EVENT_FLOW §6). Snapshots themselves are **not** uploaded — they live in client memory for the session UI/timeline.

## 7. Deliberate Design Choices (not defects)

- **Per-frame mobile/laptop flags** — no sustain; a single COCO false-positive counts immediately. Accepted by product ("let it show the flag"); revisit (add 2-tick sustain) for the host app.
- **Client-trusted threshold** — examiner edits (localStorage, per-session) travel per-emit; server stores latest. Termination point stays server-consistent, but a mid-exam threshold edit can desync the primary's displayed "N/threshold" (PROJECT_REVIEW T-1). Server-owned thresholds are a host-app obligation (PROJECT_STATUS).
- **No EXAM_FLAG delivery guarantee** across socket gaps (PROJECT_REVIEW D-6).

## 8. Key Constants

`FLAG_CONFIG` thresholds — no_face/multi_face/mobile_detected/laptop_detected 5, tab_switch 3, looking_away 5 (advisory, uncounted) · `EXAM_FLAG_DEBOUNCE_MS 10000` · `FLAG_CLEAR_RESET_TICKS 2` · `NO_FACE_SUSTAIN_TICKS 5` · `MULTI_FACE_SUSTAIN_TICKS 3` / `_SEC 2` · `LOOKING_AWAY_STREAK 2` · evidence caps 8/flag, 40 advisory.
