# RECOMMENDATIONS.md — Prioritized Action Plan

> Companion to [PRODUCTION_REVIEW.md](PRODUCTION_REVIEW.md) (finding IDs referenced below). Date 2026-07-07 · build **v3.5.42**. Three buckets: **A** = fix in the PoC now (cheap correctness bugs, no redesign), **B** = PoC hardening worth doing before pilot, **C** = host "exam engine" obligations (out of PoC scope, hand-off list). Nothing here has been implemented — this is the plan.

---

## A. Fix in the PoC now — small, additive, no module redesign

These are undocumented correctness bugs that can bite the PoC's **own** reliability during long or repeated sessions. All are contained, low-regression-risk, and each should follow the established one-version + backup + changelog discipline.

| Pri | ID(s) | Fix | Effort | Regression risk |
|---|---|---|---|---|
| A1 | ML-1 / TI-1 | Store the 100 ms `motionCheckInterval` in a ref; clear it in all three scan teardown paths (unmount `:1932`, `resetToQrScanner` `:1959`, re-`startScanInternal`) alongside `scanTimerRef`. | XS | LOW — mirrors existing `scanTimerRef` handling |
| A2 | SS-3 | Reset `roomStaleRef`, `roomStaleStreakRef`, `lastFramesDecodedRef` in `resetToIdle` (they already have state mirrors reset at `:665-666`; add the three ref lines). Prevents session #2 starting with secondary-camera checks suppressed. | XS | LOW |
| A3 | DE-1 / RC-3 | In the `exam:flag` termination branch, guard on session not-already-ended before emitting `SESSION_CLOSED` / writing `session_terminated` (e.g. re-read status, or only fire when `created-or-count===threshold` exactly). Makes termination idempotent. | S | LOW — additive guard |
| A4 | EC-2 | Add the same UUID validation used by the HTTP scan route (`recordings.ts:58`) to the socket `ROOM_SCAN_DONE` handler before `path.join`. Closes the missed sibling of the v3.5.29 path-traversal fix. | XS | LOW |
| A5 | RC-2 / WS-2 | Move `Device.update({disconnectedAt})` **above** the `socketRole !== 'secondary'` early-return (`:396`), so a primary disconnect is recorded and stops matching in `tryPair`. Optionally emit `SESSION_UNPAIRED` on primary drop. | S | MEDIUM — touches pairing lifecycle; verify reconnect path |
| A6 | RC-4 | Capture the effect `cancelled` flag and bail at the top of `runDetectTick`/`runScanDetection` and before each `socket.emit`, so a stale in-flight tick can't emit/alert after teardown. | S | LOW-MEDIUM — test unpair→repair churn |
| A7 | DE-3 | Remove the now-superseded socket `ROOM_SCAN_DONE` save path (`sockets/index.ts:267-283`) since the HTTP route replaced it, OR gate one off — eliminates double-save/double-count. | XS | LOW — confirm current client uses HTTP path only |
| A8 | TI-3 / RES-4 / TI-2 | Hygiene batch: clear `alertTimerRef` in `resetToIdle`; invoke `scanOrientCleanupRef` in secondary unmount; add cleanup to the `[camState,stream]` effect clearing `disconnectTimer`. | S | LOW |

**Suggested grouping:** one client version (A1+A2+A6+A8) and one server version (A3+A4+A5+A7). Each with backup snapshot + changelog entry + build + the existing logic-test pattern where math is involved.

## B. PoC hardening before a real pilot — still PoC-scope, slightly larger

| Pri | ID(s) | Action |
|---|---|---|
| B1 | ML-2 / TI-4 | Call `closeStream` and clear the grace timer on threshold-termination, not only on disconnect — stops the write-stream + timer leak when a session ends by flag limit. |
| B2 | ML-3 / RES-3 | Add a minimal retention job (or a documented cron) for `session_events`, `devices`, and `recordings/` so disk/DB don't grow without bound; the `errno 28` history will otherwise recur. |
| B3 | RES-2 | Flush open write-streams (`.end()`) in `shutdown()` before `process.exit` so `.webm` files finalize on PM2/cluster restarts. |
| B4 | PF-2 | Replace the proctor-list N+1 (`SessionEvent.findAll` per session) with a single grouped query or a denormalized status column. |
| B5 | TI-5 | Align `UNPAIR_GRACE_MS` with an explicit socket.io `pingTimeout`/`pingInterval` so real drops are detected before grace logic engages. |
| B6 | On-device verification (from prior versions, still open) | v3.5.40 scene-diversity thresholds; v3.5.41 phone-move → "📐 angle changed within ~4 s"; v3.5.42 pitch deltas via the debug panel. A memory-profiled **3-hour soak** to characterize TF.js/face-api tensor retention (§1 un-instrumented variable). |

## C. Host "exam engine" obligations — OUT of PoC scope (hand-off)

These are **not defects in the PoC** — they are deliberately deferred (PROJECT_REVIEW §13, PROJECT_STATUS) and belong to the application this PoC integrates into. Listed so the receiving team inherits a complete security checklist. **This is the gate between "working PoC" and "production proctoring system."**

### C1 — Trust boundary (the #1 blocker — PRODUCTION_REVIEW §11)
- **AC-1:** The detection pipeline is client-trusted. The host app must **verify server-side** — either move inference server-side, or treat all client signals as untrusted hints corroborated by server-held evidence (recordings, server-side re-analysis, sampling). The counter/threshold mechanism is not tamper-proof as-is.
- **AC-2 / T-1:** Server-owned per-exam thresholds and per-source counters; never trust `payload.threshold`.
- **SS-1:** Server-authoritative state machine with transition validation (reject `scan:ok` without scan, `exam:flag` after `ended`, etc.).
- **AC-3 / I-1:** Real identity verification (face embeddings / liveness) if identity — not just presence — is required; and correct the UI wording that implies identity is checked today.

### C2 — AuthN/AuthZ on every surface
- **WS-1:** Socket connection-auth middleware (`io.use`) validating the token at connect; **authenticate the proctor room** (currently anonymous).
- **EC-1:** Enforce `socket.data.sessionId === payload.sessionId` on every relay handler (only `RECORDING_CHUNK` is hardened today).
- **RES-1:** Auth on recording upload/download and on `POST /clear-all` (currently open with a UUID guess).
- **AC-6:** Token out of the URL query, single-use/`jti`/revocation, constant-time signature compare (closes the RC-1 pairing race at its root).

### C3 — Robustness & abuse
- **RC-1 / DE-2:** Unique "one active pairing per session" constraint + transactional pairing; idempotent re-pair on reconnect.
- **WS-4 / EC-3:** Right-size `maxHttpBufferSize`, validate/bound persisted payloads, set nginx `client_max_body_size` + security headers.
- **No rate limiting** anywhere (session creation, flag emit, uploads) — add at the host layer.
- **WS-3 / R-2, R-3:** Session resume across primary/secondary reload (server-authoritative session model + re-offer/state-resync).
- Dev-mode CORS reflects any origin — ensure `NODE_ENV=production` is set in the live deployment.

### C4 — CV maturity (larger, host-app timeframe)
- **AC-4:** MediaPipe 3D head-pose + torso-relative gaze (the approved designs in [ANGLE_VALIDATION.md](ANGLE_VALIDATION.md) / [LOOKING_AWAY.md](LOOKING_AWAY.md)) to move angle & looking-away from advisory heuristics toward countable signals.
- **AC-5 / S-4:** Server-side or corroborated scan verification; optical-flow/feature-tracking fusion beyond the current single-client checks.

---

## D. Do NOT touch (verified healthy — avoid churn)

Per the review, these are correct and should not be "fixed": client memory caps (§1 — bounded ~17 MB flat), detection-loop busy-guards (§3 — no overlap, no double-interval), socket handler registration (§5 — no dupes), getUserMedia/PC/MediaRecorder lifecycle (§8 — no re-acquire-without-stop), `resetToIdle`/`resetScanAccumulators` coverage (§9, except the SS-3 refs in A2). The PROJECT_REVIEW "REFUTED" items (N-1 disconnect stream, N-2 counter atomicity, N-3 grace-timer cancel) remain correctly refuted — the new server findings above are **different code paths**, not reversals.

## Sequencing

1. **Client version** (A1, A2, A6, A8) — reliability of repeated/long sessions, zero server risk.
2. **Server version** (A3, A4, A5, A7) — correctness + the one missed path-traversal; test the pairing/reconnect path.
3. **B batch** before any pilot with real candidates.
4. **C** is the host-app integration project — the true production gate; nothing in C should be attempted inside the PoC.
