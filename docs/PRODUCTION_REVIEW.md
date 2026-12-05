# PRODUCTION_REVIEW.md — Production-Readiness Review

> Date 2026-07-07 · build **v3.5.42**. Method: full read of `server/src/**` and `apps/web/src/**` (App.tsx, hooks, lib, components; `App.dark-backup.tsx` excluded as dead). Server disconnect/flag/scan handlers and the web timer/loop lifecycle were **re-verified against source** for this review; other items are code-traced. Companion action plan: [RECOMMENDATIONS.md](RECOMMENDATIONS.md). Cross-refs: [PROJECT_REVIEW.md](PROJECT_REVIEW.md) (architecture + §12 issue register + §13 deferrals), [PROJECT_STATUS.md](PROJECT_STATUS.md).

## 0. Context & how to read this

This is a **PoC** slated for integration into a separate host "exam engine." A whole class of production concerns — **all server-side auth, client-trust of the detection pipeline, server-owned thresholds/counters, rate limiting, token-out-of-URL, EXAM_FLAG delivery guarantees** — is **already documented as deliberately deferred** to the host app (PROJECT_REVIEW §13, PROJECT_STATUS). This review does **not** re-raise those as surprises; it restates them under §11/§12 as the host-app gate, and focuses new attention on **undocumented correctness bugs inside PoC scope** that this deep pass surfaced.

Every finding is tagged: **[NEW]** undocumented gap found here · **[DEFERRED]** already-documented PoC/host-app obligation · **[KNOWN]** already in PROJECT_REVIEW §12. Severity is **for a production proctoring product**; for the PoC itself, only NEW-tagged correctness bugs are in-scope to fix now.

Verification tags: **✔verified** = I read the exact lines this pass · **▲reported** = surfaced by the audit sweep, code-plausible, not line-verified here.

---

## 1. Memory Leaks

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| ML-1 | MED | [NEW] ✔verified | **Orphaned 100 ms motion-sampler interval.** `motionCheckInterval` is a closure local, not a ref (`App.tsx:1818`); cleared **only** when the scan countdown reaches 0 (`:1852`). Any other scan teardown — unmount (`:1932`), `resetToQrScanner` (`:1959`), or a re-`startScanInternal` — orphans a 100 ms `getImageData` loop that runs forever and keeps pushing into `scanMotionRef`. | App.tsx:1818 |
| ML-2 | MED | [NEW] ✔verified | **Recording write-streams leak on threshold termination.** `closeStream` runs only from `disconnect` (`sockets/index.ts:394`). When a session ends via flag-limit (`:340`) the sockets stay connected, `RECORDING_CHUNK` keeps being accepted, and the `fs.WriteStream` handles stay open until physical disconnect. (Distinct from PROJECT_REVIEW N-1, which correctly refuted a *disconnect-path* leak — the stream does close at :394 on disconnect.) | sockets/index.ts:56,340,394 |
| ML-3 | MED | [NEW] ▲reported | **Unbounded DB row growth.** `Device.create` on every `SESSION_JOIN` (no upsert, `:158`) and `SessionEvent.create` on nearly every event; only cleanup is manual `POST /clear-all`. No retention/TTL → tables grow without limit. | sockets/index.ts:158; routes/sessions.ts:95 |
| ML-4 | LOW | [NEW] ▲reported | Errored write-stream not evicted from `writeStreams` (`getOrCreateStream` error handler only logs) → subsequent writes keep hitting a dead handle. | sockets/index.ts:66 |
| — | — | ✔verified | **Client retained-frame memory is bounded and constant** — `flagSnapshots` `.slice(-8)`/type, `advisorySnapshots` `.slice(-40)`, `alertLog` `.slice(0,10)`, tab_switch `.slice(-8)`. Frames captured only on 10 s-debounced events, not per tick. Worst case ≈ **17 MB, flat over a 3 h exam**. No linear growth. Well-designed. |

**Un-instrumented variable:** TF.js / face-api tensor retention over 3 h. The loop busy-guards (below) prevent the overlap the `useDetectionLoop.ts:1080` comment says "could leak tensors," but there is no explicit `tf.tidy`/`dispose` — disposal relies on library internals. Recommend a memory-profiled 3 h soak (RECOMMENDATIONS §S-4).

## 2. Performance

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| PF-1 | LOW | [DEFERRED] ✔verified | Cold-start payload 23 MB, of which **18 MB is COCO-SSD fp32 weights**. PWA-cached after first load; quantization (~18→7 MB) already listed §13. | dist/models |
| PF-2 | MED | [NEW] ▲reported | **N+1 query on proctor session list** — `SessionEvent.findAll` per session inside `Promise.all`, up to 100 sessions × 500 events. | routes/sessions.ts:60-64 |
| PF-3 | LOW | [NEW] ▲reported | Synchronous `fs.existsSync/readdirSync/statSync` in the recordings request path block the event loop under load. | routes/recordings.ts:98-123 |
| PF-4 | LOW | [NEW] ▲reported | TF.js re-initializes on every `webrtcActiveState` false→true (unpair→repair). Browser-cached bytes, but full re-init each activation. | useDetectionLoop.ts:170 |
| PF-5 | INFO | ✔verified | Exam-tick inference rose to ~3 face-api + 2 COCO/s with the v3.5.42 1 s gaze cadence. Within budget; watch on the weakest target laptop via the debug panel. | useDetectionLoop.ts:938 |

## 3. Threading / Concurrency model

No OS threads — Node and the browser are single-threaded event loops, so "threading" risks here are **async-interleave** (see §4) and **loop overlap**. On overlap the design is sound: **✔verified** both detection loops self-throttle via busy-guards — 1 Hz exam loop `detectBusyRef` (`useDetectionLoop.ts:1082`) and 300 ms scan loop `scanBusyRef` (`:1093`); a slow inference skips the next tick rather than overlapping. No web-worker offload (inference runs on the main thread → occasional UI jank during heavy frames, acceptable).

## 4. Race Conditions

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| RC-1 | HIGH | [NEW] ▲reported | **Pairing race.** `tryPair` reads devices then non-atomically `Pairing.update`→`Pairing.create`→`Session.update`→emit (`:108-127`), with no "one active pairing per session" constraint. The **same secondary token used twice** (tokens have no single-use binding — §11) or two near-simultaneous joins produce two `unpairedAt:null` Pairing rows + two `SESSION_PAIRED`. | sockets/index.ts:91-129 |
| RC-2 | HIGH | [NEW] ✔verified | **Primary `disconnectedAt` never set.** Disconnect handler early-returns for non-secondary at `:396`; `Device.update({disconnectedAt})` sits at `:398`, after the gate. `tryPair` filters primaries by `disconnectedAt:null` (`:97`), so a dead primary keeps matching and gets "paired" against a stale `socketId`, flipping `Session.status` back to active. | sockets/index.ts:396-401 |
| RC-3 | MED | [NEW] ✔verified | **Double termination.** The counter increment is atomic (PROJECT_REVIEW N-2 correct), but the **termination branch** (`:331-354`) is not serialized and has no already-ended guard: two concurrent flags can both see `count≥threshold` and both emit `SESSION_CLOSED` + write `session_terminated`. | sockets/index.ts:331-354 |
| RC-4 | MED | [NEW] ✔verified | **Stale detection tick after teardown.** `cancelled` is checked only during model-load, never inside `runDetectTick`/`runScanDetection`. A tick mid-`await model.detect()` when `webrtcActiveState` flips false completes after cleanup and can still `setState`, `showAlert`, mutate snapshot refs, and **`socket.emit`** (`:850,:1044`) — a late `FACE_ALERT`/angle alert after the session moved on. | useDetectionLoop.ts:1077 |

## 5. Duplicate Events

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| DE-1 | HIGH | [NEW] ✔verified | **No post-threshold idempotency.** Once `count≥threshold`, every further `exam:flag` re-enters the block, re-emits `SESSION_CLOSED`, re-runs `Session.update`, writes another `session_terminated`. Fires indefinitely as count climbs. | sockets/index.ts:331 |
| DE-2 | MED | [NEW] ▲reported | `tryPair` runs on every join → a reconnect re-creates a Pairing and re-emits `SESSION_PAIRED` + `paired` event. | sockets/index.ts:124-177 |
| DE-3 | MED | [NEW] ✔verified | **Dual `ROOM_SCAN_DONE` paths.** Both the socket handler (`sockets/index.ts:267`) and the HTTP route (`routes/recordings.ts:53`) save `scan.webm` + emit `ROOM_SCAN_DONE` + log `room_scan_complete`. The HTTP route's comment says it "replaces" the socket one, but the socket handler is still registered → double-save / double-count if both fire. | sockets/index.ts:267; routes/recordings.ts:53 |
| — | — | ✔verified | **Socket handler registration is NOT duplicated on either client** — both `usePrimarySocket` (`:187`) and SecondaryView (`App.tsx:1652`) call `removeAllListeners()+disconnect()` before React re-runs the effect. No duplicate client emissions. |

## 6. Timer Issues

**✔verified inventory** — 13 timers catalogued. Cleanly managed: T2 scan-stuck (`App.tsx:326`), T3 process-scan (`:406`), T4 angle countdown (`:269`), **T5 1 Hz loop** (`useDetectionLoop.ts:1081`→cleared `:1111`), **T6 300 ms scan** (`:1091`→`:1112`), T7 model-load (`:184`), T8 scan countdown (`:1845`), T10 upload-stall (`:1558`). T5/T6 **cannot double** — `cancelled` is checked with no `await` before `setInterval`, and cleanup nulls the refs. Flagged:

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| TI-1 | MED | [NEW] ✔verified | T9 motion sampler orphaned on non-natural teardown — same as **ML-1**. | App.tsx:1818 |
| TI-2 | LOW | [NEW] ▲reported | T11 disconnect→restart (5 s): its effect `[camState,stream]` (`:1669`) has **no cleanup**; on unmount/re-run it can fire `requestRestart()` and emit on a dead socket. | App.tsx:1708 |
| TI-3 | LOW | [KNOWN=L-4] ✔verified | T1 `alertTimerRef` not cleared in `resetToIdle`/`cleanupWebRTC` → a late `setActiveAlert(null)` can land in a new session. Benign. | App.tsx:341 |
| TI-4 | LOW | [NEW] ▲reported | Server grace timer not proactively cleared on threshold-termination or primary drop; fires up to 12 s later against a possibly-ended session. | sockets/index.ts:421 |
| TI-5 | LOW | [NEW] ▲reported | `UNPAIR_GRACE_MS` (12 s) < default socket.io `pingTimeout` (20 s) — a real drop may not be detected before grace logic matters. Align explicitly. | index.ts:27; sockets/index.ts:86 |

## 7. WebSocket Stability

**✔verified good:** one socket per view; `reconnection:true`, infinite attempts, 1–5 s backoff (`socket.ts:14`); handlers re-registered only after `removeAllListeners` (no leak/dupe); disconnected sockets can't keep emitting.

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| WS-1 | HIGH | [DEFERRED] ✔verified | **Anonymous proctor feed.** No `io.use()` auth middleware; `role:'proctor'` at connect joins the `'proctors'` room with no token check (`:135-141`) → any anonymous client receives every session's live surveillance broadcasts (`AI_FLAG`, `SCAN_*`, `FACE_ALERT`, `LOOKING_AWAY`, `EXAM_FLAG_ACK`, `SESSION_CLOSED`). Server-auth is a documented host-app obligation (§13), but the **proctor-room exposure specifically was not called out** and is the most sensitive instance. | sockets/index.ts:135 |
| WS-2 | MED | [NEW] ✔verified | **Primary drop leaves session stuck `active`** — no `SESSION_UNPAIRED`, no `disconnectedAt` (RC-2), secondary/proctor never told the primary is gone. | sockets/index.ts:396 |
| WS-3 | MED | [KNOWN=R-2] ✔verified | Phone reload mid-exam → room monitoring silently lost (no re-offer, no state resync). Full root cause in PROJECT_REVIEW R-2. | PROJECT_REVIEW §12.1 |
| WS-4 | MED | [DEFERRED] ▲reported | `maxHttpBufferSize: 100 MB` (`index.ts:38`) is a per-frame memory-DoS vector now that scan upload moved to HTTP; nginx `client_max_body_size` deferral noted §13 but the socket ceiling is separate. | index.ts:38 |

## 8. Resource Cleanup

**✔verified good (client):** no getUserMedia re-acquire without stopping the prior stream — primary via `cleanupWebRTC` (`App.tsx:352`), secondary `startCamera` stops old tracks first (`:1727`), QR gate stops on decode/unmount. PC/MediaRecorder create-guarded and closed on all teardown paths. `srcObject` nulled on cleanup.

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| RES-1 | HIGH | [DEFERRED] ✔verified | No auth on `POST /:sessionId/scan` (UUID-shape check only), `GET` recording download, or `POST /clear-all` → anyone with a session UUID can upload/overwrite/download recordings or wipe all data. Host-app auth obligation (§13). | routes/recordings.ts:53,93,113; routes/sessions.ts:95 |
| RES-2 | MED | [NEW] ▲reported | No write-stream flush on shutdown — `shutdown()` calls `httpServer.close()`+`process.exit` but never `.end()`s open streams → truncated/non-finalized `.webm` on SIGTERM (PM2/cluster restarts). | index.ts:59 |
| RES-3 | MED | [NEW] ▲reported | No recording retention/TTL — disk reclaimed only by global `purgeAllRecordings`; the documented `errno 28` disk-full history will recur. | routes/recordings.ts:24 |
| RES-4 | LOW | [NEW] ▲reported | `scanOrientCleanupRef` not invoked on secondary unmount (`:1932-1939`) → `deviceorientation` listener leaks if unmounted mid-scan. | App.tsx:1932 |

## 9. State Synchronization

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| SS-1 | HIGH | [NEW/DEFERRED] ✔verified | **Server does not validate state transitions — pure relay.** No server-side "scanning/scanned/exam" state; a client can emit `scan:ok` without scanning, or `exam:flag` before pairing / after `ended`. `Session.status` (waiting/active/ended) is driven only by `tryPair` and threshold, with no guard. This is the server-side face of the client-trust deferral, but the **absence of any transition guard** is a NEW observation worth explicit host-app scope. | sockets/index.ts:218-289 |
| SS-2 | MED | [NEW] ▲reported | Proctor UI reconstructs state (`paired`/`roomScanDone`/`terminated`) by scanning the event log rather than reading an authoritative field → client/server can disagree after reload. | routes/sessions.ts:66-69 |
| SS-3 | MED | [NEW] ✔verified | **Frozen-room refs survive `resetToIdle`.** `roomStaleRef`/`roomStaleStreakRef`/`lastFramesDecodedRef` are not reset (only their state mirrors, `App.tsx:665-666`). On a **repeated session without page reload**, if the prior session ended stale, session #2 starts with `roomStaleRef===true`, which **suppresses ALL secondary-camera violation checks** (`useDetectionLoop.ts:868`) until the first advancing frame flips it (also firing a spurious "recovered" alert). | App.tsx:665 |
| — | — | ✔verified | Client resets are otherwise thorough — `resetToIdle` (`:653-703`) and `resetScanAccumulators` (`:607-623`) cover the flag/angle/pose/looking-away/scan-hardening refs; unpair/terminate correctly drop out of `webrtcActiveState` and trigger teardown. |

## 10. Edge Cases

| ID | Sev | Status | Finding | Ref |
|---|---|---|---|---|
| EC-1 | HIGH | [NEW] ✔verified | **Cross-session event injection.** Relay handlers use client-supplied `payload.sessionId` with no `socket.data.sessionId === payload.sessionId` check — RTC_*, AI_FLAG, all SCAN_*, LOOKING_AWAY/ROOM_PAUSED/PHONE_MOVED, EXAM_FLAG. Only `RECORDING_CHUNK` was hardened (v3.5.29, `:373`). Any socket can inject fake flags/scan-OK into **any** session. | sockets/index.ts:200-289 |
| EC-2 | HIGH | [NEW] ✔verified | **Path traversal in socket `ROOM_SCAN_DONE`.** `payload.sessionId` flows into `path.join(REC_DIR, payload.sessionId)` + `writeFile` with no UUID validation (`:269-271`) — `../..` escapes `REC_DIR`. The HTTP route validates the UUID and the chunk handler was fixed; **this sibling handler was missed** (same bug class as the documented v3.5.29 fix). | sockets/index.ts:269 |
| EC-3 | MED | [NEW] ▲reported | Unbounded/unvalidated payloads persisted — `AI_FLAG` stores the whole client payload as JSON with no shape/size cap; combined with the 100 MB buffer, arbitrarily large rows. | sockets/index.ts:206-211 |
| EC-4 | LOW | [NEW] ▲reported | Range header parsing (`parseInt`, no bounds) on recording stream → broken 206 / throwing read on malformed/negative/oversized ranges. | routes/recordings.ts:132-143 |

## 11. Anti-Cheating Gaps

**The headline production blocker.** All findings here are **[DEFERRED]** to the host app (PROJECT_REVIEW §13, PROJECT_STATUS) — the PoC deliberately trusts the client — but for a *proctoring product* they define the security posture, so they are stated plainly:

| ID | Sev | Finding | Ref |
|---|---|---|---|
| AC-1 | CRITICAL | **The entire detection pipeline is client-trusted.** Flags, scan verdicts (`scan:ok`), face/looking-away alerts, and the termination threshold all originate on the candidate's device and are relayed/counted verbatim. A modified client can suppress all flags, fake a clean scan, or (EC-1) inject into other sessions. The counter/threshold mechanism provides **no guarantee against a tampered client**. Server-side verification is the host-app's core obligation. | sockets/index.ts:206-359 |
| AC-2 | HIGH | **Client-controlled threshold** — `payload.threshold ?? 5` written to the SessionFlag row on first flag (`:291,300`); a tampered client sends `threshold:999999` → never auto-terminates. (KNOWN=T-1, server-owned config is host-app scope.) | sockets/index.ts:291 |
| AC-3 | HIGH | **No identity matching exists** — presence only (COCO body + face-api landmarks); no embeddings/face-recognition. UI wording that implies "identity verified" overstates (KNOWN=I-1). A different person can sit the exam. | PROJECT_REVIEW §14 I-1 |
| AC-4 | MED | **Looking-away & angle are advisory-only heuristics** — by design (2D landmark model too noisy to terminate on). Eyes-only glances (head still) are invisible; the 3D MediaPipe upgrade is the durable path (LOOKING_AWAY.md §6, ANGLE_VALIDATION.md §1). | LOOKING_AWAY.md |
| AC-5 | MED | **Scan hardening is single-client** — v3.5.40 tracker/scene-diversity/laptop-required run on the candidate device; a tampered client bypasses them. Thresholds also pending on-device tuning. | ROOM_SCAN.md §8 |
| AC-6 | LOW | Token in URL query (`?tok=`), no single-use binding, no `jti`/revocation, non-constant-time signature compare — enables the RC-1 token-reuse pairing race. (Token-out-of-URL deferral §13.) | lib/token.ts; routes/sessions.ts:29 |

## 12. Verdict

**As a PoC:** solid. Client lifecycle is largely well-managed (bounded memory, busy-guarded loops, thorough resets, no socket/stream double-acquire), and the CV pipeline is the strongest part. The NEW correctness bugs that matter for the PoC's own reliability over long/repeated sessions are few and cheap: **ML-1/TI-1** (orphan timer), **SS-3** (stale room-frozen refs on session #2), **RC-4** (stale-tick emit), and the server-side **DE-1/RC-3** (termination idempotency), **RC-2/WS-2** (primary-disconnect), **EC-2** (socket path-traversal). See RECOMMENDATIONS §A.

**As a production proctoring system: NOT READY** — and not intended to be at this layer. The gate is entirely the **[DEFERRED] host-app security surface** (§11 AC-1 above all): server-side auth on every socket/REST surface, server-authoritative state + threshold + counting, session-membership enforcement, rate limiting, retention, and real identity verification. None of that is a defect in the PoC; all of it is the host "exam engine"'s responsibility and is enumerated for hand-off in RECOMMENDATIONS §C.
