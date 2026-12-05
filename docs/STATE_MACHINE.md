# STATE_MACHINE.md — State Machines & State-Management Pattern

> Reviewed at **v3.5.39**. Types: `apps/web/src/lib/types.ts`. Owners: `PrimaryView` / `SecondaryView` in `apps/web/src/App.tsx`. Companions: [EVENT_FLOW.md](EVENT_FLOW.md), [PROJECT_REVIEW.md](PROJECT_REVIEW.md) §2/§12.

---

## 1. PrimaryState (laptop) — the exam state machine

```
idle → loading → waiting → paired → scanning → processing ──► front_cam ⇄ ready → exam
                                        ▲            └──────► scan_issues ─┘(retry→scanning)
laterals: frozen (secondary lost >12 s) → waiting (repair)
          terminated (flag limit / session:closed) → idle (reset)
          error (session create failed) → idle
```

### Full transition table

| # | From → To | Trigger | Set by |
|---|---|---|---|
| 1 | idle → loading | Start Session click | App.tsx `startSession` |
| 2 | loading → waiting | `POST /sessions` OK + `session:join` emitted | App.tsx |
| 3 | loading → error | API failure | App.tsx |
| 4 | waiting → paired | `session:paired` | usePrimarySocket (functional update: only if prev==='waiting') |
| 5 | paired → scanning | Start/Retry 360° Scan click (`requestScan`/`retryScan`; accumulators reset first) | App.tsx |
| 6 | scanning → processing | `scan:done` | usePrimarySocket (guarded on `stateRef==='scanning'`) |
| 7 | scanning → paired | 45 s scan-stuck timeout **or** Cancel Scan | App.tsx |
| 8 | processing → front_cam | 3 s aggregation: no issues → `scanOk` | App.tsx (also resets face/angle refs — see §4) |
| 9 | processing → scan_issues | issues found → `scanIssues` | App.tsx |
| 10 | scan_issues → scanning | Retry click | App.tsx |
| 11 | front_cam → ready | faceStreak ≥ 3 ∧ angleOk===true | useDetectionLoop |
| 12 | ready → front_cam | angleOk===false (confirmed degrade) **or** face lost | useDetectionLoop |
| 13 | ready → exam | Take Exam click (requires `examEnabled` ∧ `angleConfirmed`) | App.tsx |
| 14 | any-active → frozen | `session:unpaired` | usePrimarySocket |
| 15 | frozen → waiting | Re-pair submit (repair reason logged) | App.tsx |
| 16 | exam/any → terminated | `session:closed` (server, flag limit) | usePrimarySocket |
| 17 | terminated → idle | Back to Start (`resetToIdle`) | App.tsx |
| 18 | exam → exam | face loss during exam does **not** demote — handled by flag system | useDetectionLoop (deliberate) |

`webrtcActiveState = state ∈ {paired, scanning, processing, scan_issues, front_cam, ready, exam}` gates both the WebRTC effect and the AI engine lifecycle.

## 2. SecondaryView (phone) — three orthogonal machines

**PairingState:** `connecting → pairing → active | error` (socket connect → join → `session:paired`).

**CamState:** `idle → requesting → active | denied | no_https | error` — set by `startCamera(facingMode)`; rear (`environment`) for scan, front (`user`) after `scanOk` via `switchToFrontCam`.

**SecScanState:** `waiting → ready_to_scan → scanning → uploading → (front_cam | issues)`; `ready_to_scan` (v3.5.31) exists so a **user tap** starts the scan — the tap gesture is what unlocks the iOS orientation-sensor permission.
`'monitoring'` is declared **but never set** → the monitoring card and its looking-away banner are unreachable dead code; the phone stays on `front_cam` UI through the exam and learns exam-mode only via `faceAlert.examActive` (PROJECT_REVIEW **R-1**).

Auxiliary phone flags: `examActive` (from faceAlert, v3.5.36 — gates facing-phone banner + phone-moved sensor), `secHint`, `secAngleWarn`, `lookingAway(+dir)`, `terminated`, `uploadStalled` (30 s), `pairParams` (URL or QR-scan result; **memory-only in the QR flow**).

## 3. The state-vs-ref pattern

React state renders; a **ref mirror** gives the async 1 Hz loop live reads without re-subscribing effects:

```
useEffect(() => { stateRef.current = state }, [state]);      // mirrors
angleOkRef / flagThresholdsRef / debugRef / streamRef …      // same pattern
```

Hooks receive views' refs by reference (40+-field param object on `useDetectionLoop`) — one owner per value, compiler-checked wiring. Costs: verbosity, and the reset-discipline below.

## 4. Reset-point checklist (⚠ #1 regression surface)

Any new stateful feature MUST register its reset at **all applicable points**:

| Reset point | Where | Resets |
|---|---|---|
| Fresh face-check (post-`scanOk`) | App.tsx processing-effect success branch | faceStreak, examEnabled, angle buffer/clock/verdict/`angleVerified`/`angleGaveUp`/`lastAlertedAngleOk`, sec-hint mirrors |
| Scan start (`resetScanAccumulators`) | App.tsx | all scan accumulators incl. left-seat refs, heading seen |
| `resetToIdle` (terminated → start) | App.tsx | session ids/tokens, all above + flag statuses/snapshots/advisory, debug live-state, `lastSecExamActiveRef` |
| Phone `resetToQrScanner` | App.tsx SecondaryView | streams/recorders/timers, hints, `examActive`, pairing, URL params |
| Face lost during face-check | useDetectionLoop | streaks + angle verdict → null (+`angleGaveUp`) |
| Hook cleanup | each hook's effect return | intervals, load timeout, socket listeners, PC/tracks |

Known checklist debts: `alertTimerRef` not cleared in `resetToIdle` (benign, PROJECT_REVIEW L-4); angle give-up clock **not** reset on verdict true→false (A-1 — the one semantic hole in this table).

## 5. Server-side state

- `Session.status`: `waiting → active (tryPair) → ended (termination or unpair-grace expiry)`.
- `Device` rows per join (with `disconnectedAt`); `Pairing` rows per pair/unpair cycle (repair creates a new one); `SessionFlag(sessionId, flagType)` unique counter rows; `SessionEvent` append-only audit log (native JSON payload).
- In-memory: `pendingUnpairTimers: Map<sessionId, Timeout>` (grace), `writeStreams: Map<sessionId, Map<role, WriteStream>>` (recordings; closed for **both roles** on disconnect — verified).

## 6. Recovery/staleness truths (summary — details in PROJECT_REVIEW §12)

- Phone socket-reconnect (no reload): React state survives; grace timer cancelled; **fine**.
- Phone **page reload** mid-exam: local machines reset to defaults; re-pair succeeds but no WebRTC re-offer/state resync → room feed down (R-2, HIGH).
- Primary reload: token memory-only → session unrecoverable by design (R-3).
- Timers inventory: scan 45 s (primary) / 30 s stall (phone) / angle 9 s null + 25 s same-angle give-up / 500 ms countdown ticker / 12 s unpair grace / 5 s phone PC-disconnect → restart request / 10 s flag debounce / 8 s phone-moved debounce — all cleaned on their owner's cleanup path except noted L-4.
