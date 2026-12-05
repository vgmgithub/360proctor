# PROJECT_REVIEW.md — Dual-Camera AI Proctoring: Permanent Architecture Review

> **Status:** Living architecture document. Reviewed at **APP_VERSION `v3.5.39`** (`apps/web/src/lib/constants.ts:9`), 2026-07-03.
> **Scope:** Full system — web client (primary + secondary views), shared package, Node/Socket.IO server, MySQL 8 persistence, proctor dashboard, deployment topology.
> **Method:** Three independent read-only code audits (primary-side map, secondary/server/shared map, adversarial race/timer/stale-state hunt) cross-checked against the requirements in `docs/Dual_Camera_AI_Proctoring_Architecture_Review_Prompt.docx`. All HIGH-severity claims were manually re-verified against source before inclusion; two agent claims were **refuted** and are listed in §12.3.
> **Rule for maintainers:** when behavior changes, update the affected section *and* bump the reviewed-version line above. File:line references are accurate as of v3.5.39 and will drift — treat section text as authoritative, line numbers as hints.
>
> **PoC context (unchanged, see `docs/PROJECT_STATUS.md`):** this system is a proof-of-concept intended for integration into a separate host exam-engine application. Client-trusted controls (thresholds, open endpoints, self-declared roles) are deliberate PoC simplifications that the host application must re-implement server-side. They are catalogued in §13, not repeated as "bugs" throughout.

---

## 1. Application Architecture

### 1.1 Topology

```
┌─────────────────────────┐         ┌──────────────────────────┐
│  PRIMARY (laptop)       │  WebRTC │  SECONDARY (phone, PWA)  │
│  apps/web  PrimaryView  │◄───────►│  apps/web  SecondaryView │
│  • runs ALL AI inference│  video  │  • room camera capture   │
│  • state machine owner  │         │  • 360° scan + sensors   │
│  • violation emitter    │         │  • guidance banners      │
└───────────┬─────────────┘         └───────────┬──────────────┘
            │        Socket.IO (signaling, flags, guidance)     │
            └───────────────┬────────────────────┬──────────────┘
                            ▼                    ▼
                  ┌───────────────────┐   ┌──────────────┐
                  │  server (Node)    │──►│  proctors    │
                  │  • relay hub      │   │  room        │
                  │  • flag counters  │   │  (dashboard) │
                  │  • recordings     │   └──────────────┘
                  │  • Sequelize ORM  │
                  └─────────┬─────────┘
                            ▼
                  ┌───────────────────┐
                  │  MySQL 8 (5 tbls) │   recordings/{sid}/
                  │  utf8mb4, JSON col│   primary.webm / secondary.webm / scan.webm
                  └───────────────────┘
```

**Central design decision:** the **primary device is the intelligence**. All COCO-SSD + face-api inference runs on the laptop — including on the phone's video, which arrives via WebRTC. The phone is a "dumb" camera + sensor node with a guidance UI. The server is a relay + counter + recorder; it performs **no AI**. This keeps the phone battery-light and puts all tunables in one place, at the cost of the phone's feed being analyzed post-compression (mitigated by per-camera thresholds, §7.4).

### 1.2 Repository / Module Map

| Path | Role |
|---|---|
| `apps/web/src/App.tsx` | `PrimaryView` (~1,290 lines) + `SecondaryView` (~900 lines) — the two device UIs and their state machines |
| `apps/web/src/hooks/useDetectionLoop.ts` | **The AI engine.** Model loading, 1 Hz monitoring loop, 300 ms scan loop, all detection logic |
| `apps/web/src/hooks/usePrimarySocket.ts` | Primary's socket connection + every inbound handler |
| `apps/web/src/hooks/usePrimaryWebRTC.ts` | Primary's peer connection (offerer), recorder, ICE-restart recovery |
| `apps/web/src/lib/constants.ts` | Every tunable + `APP_VERSION`/`APP_BUILD_TAG` (single source of truth) |
| `apps/web/src/lib/detection.ts` | Pure CV math: `readFacePose`, distinct-object de-dup, heading clustering |
| `apps/web/src/lib/media.ts` | Frame capture, box drawing, chunked recorder |
| `apps/web/src/lib/types.ts`, `lib/messages.ts`, `lib/webrtc.ts` | Client types, human-readable labels/advice, role detect + answerer helper |
| `apps/web/src/components/` | 10 presentational components (ExamTimeline, ExamStatusPanel, VideoTile, QrScanGate, UpdateButton, …) |
| `packages/shared/src/` | `events.ts` (25 socket event names) + `types.ts` (all payloads) — the contract both ends compile against |
| `server/src/sockets/index.ts` | All socket handlers: join/pair, relays, EXAM_FLAG counter + termination, recording streams, unpair grace |
| `server/src/routes/` | `sessions.ts` (create/list/events/clear-all), `recordings.ts` (HTTP scan upload, range streaming) |
| `server/src/db/` | Sequelize + 5 models (Session, Device, Pairing, SessionEvent, SessionFlag), utf8mb4, native JSON payload column |
| `server/src/lib/token.ts` | HMAC-SHA256 session tokens, 24 h expiry |
| `apps/proctor/` | Read-only dashboard (session list + live events + recordings) |
| `ecosystem.config.cjs`, `nginx-360poc.conf`, `DEPLOY_EXCLUDE.txt` | PM2 (fork, crash-loop guard, kill_timeout 10 s), reverse proxy, deploy exclusions |

### 1.3 Module Dependency Graph

```
PrimaryView ──► useDetectionLoop ──► lib/detection, lib/media, lib/constants
     │      ──► usePrimarySocket ──► socket.ts, lib/constants, lib/media
     │      ──► usePrimaryWebRTC ──► lib/constants, lib/media
     │      ──► components/*     ──► lib/types, lib/constants
SecondaryView ──► lib/webrtc (answerOffer), lib/media, lib/detection (frame diff), components/QrScanGate
BOTH ──► @360/shared (events + payload types) ◄── server/src/sockets ◄── db/models
proctor ──► @360/shared + REST /api/sessions
```

Dependency hygiene is good post-refactor (v3.5.30): hooks receive **refs owned by the view** (pass-by-reference), so there is exactly one owner per piece of state, and `lib/` is pure (no React). The 40+-ref parameter object on `useDetectionLoop` is the main coupling cost — it is verbose but explicit, and the compiler checks every connection.

---

## 2. State Management

### 2.1 The three state machines

**PrimaryState** (`lib/types.ts`) — owner: `PrimaryView`.
`idle → loading → waiting → paired → scanning → processing → (front_cam | scan_issues) → front_cam ↔ ready → exam`, laterals: `frozen` (secondary lost > 12 s grace), `terminated` (flag limit / server close), `error`.
Full transition table with exact setters verified (18 transitions; triggers split across UI clicks, socket events in `usePrimarySocket`, detection verdicts in `useDetectionLoop`, and the 45 s scan-stuck timeout).

**SecondaryView** runs three orthogonal machines: `PairingState` (connecting/pairing/active/error), `CamState` (idle/requesting/active/denied/no_https/error), `SecScanState` (waiting/ready_to_scan/scanning/uploading/issues/front_cam/**monitoring**). `'monitoring'` is **dead** — never set (Issue R-1).

### 2.2 State-vs-ref strategy

React state drives rendering; a parallel **ref mirror** (`stateRef`, `angleOkRef`, `flagThresholdsRef`, …) lets the async 1 Hz loop read *live* values without re-subscribing effects. Sync is via tiny mirror effects (`useEffect(() => { stateRef.current = state }, [state])`). This is a deliberate, consistent pattern — the main hazard class it creates is **"who resets which ref when"**, which is exactly where most of the real issues in §12 live (angle-clock semantics, reset-point checklists at scan-pass/`resetToIdle`).

Cross-cutting invariant worth preserving: **every new stateful feature must register its reset in three places** — fresh-face-check reset (post-scan-OK), `resetToIdle`, and (if phone-side) `resetToQrScanner`. Several v3.5.3x features did this correctly; it is the most regression-prone chore in the codebase.

---

## 3. Event Flow & WebSocket Synchronization

### 3.1 Socket event inventory (25 events, `packages/shared/src/events.ts`)

| Event | Direction | Relayed to | Persisted | Counted |
|---|---|---|---|---|
| SESSION_JOIN | device→server | — | ✓ device_joined | — |
| SESSION_PAIRED / UNPAIRED / CLOSED | server→both(+proctors) | ✓ | ✓ | — |
| SESSION_REPAIR (+ACK) | primary→server | — | ✓ | — |
| RTC_OFFER / ANSWER / ICE / RESTART_REQUEST | peer→peer | session room (pure relay) | — | — |
| EXAM_FLAG → EXAM_FLAG_ACK | primary→server→primary(+proctors) | ✓ | ✓ exam_flag | **✓ SessionFlag.count++** |
| AI_FLAG | primary→server | session+proctors | ✓ | — |
| SESSION_SCAN_REQUEST / OK / ISSUES | primary→secondary | ✓(+proctors for OK/ISSUES) | — | — |
| SESSION_SCAN_HEADING (~8 Hz) | secondary→primary | session room | — | — |
| SESSION_FACE_ALERT (hint/angleWarn/examActive) | primary→secondary | ✓(+proctors) | — | — |
| SESSION_LOOKING_AWAY / ROOM_PAUSED / PHONE_MOVED | emitter→both | session+proctors | — | — (advisory) |
| ROOM_SCAN_DONE | server→session(+proctors) after HTTP blob save | ✓ | ✓ | — |
| RECORDING_CHUNK | device→server | — | → WriteStream pool | — |
| PING/PONG | health | — | — | — |

Server relay handlers are one-liners routed by `session:{sessionId}` rooms; **only `EXAM_FLAG` is stateful** (findOrCreate + atomic `increment`, threshold check, `SESSION_CLOSED` broadcast + `Session.status='ended'`). `RECORDING_CHUNK` is the only handler that validates the **authenticated** `socket.data` against the payload (path-traversal fix, v3.5.29).

### 3.2 Full-session sequence (happy path)

1. Primary `POST /api/sessions` → tokens + QR → `SESSION_JOIN` → `waiting`.
2. Phone opens URL / scans QR in-app → `SESSION_JOIN` → server `tryPair()` → `SESSION_PAIRED` → primary `paired`, phone starts rear camera; WebRTC offer/answer/ICE via relays; primary starts chunked recording.
3. Examiner clicks scan → `SESSION_SCAN_REQUEST` → phone shows **Tap to begin** (gesture unlocks iOS orientation permission, v3.5.31) → 10 s pan: video recorded, motion sampled every 2 s, heading streamed ~8 Hz, rotation coverage accumulated.
4. Phone-side gates (motion avg > 30% AND, if sensor data exists, rotation ≥ 270°) → HTTP POST blob → server saves `scan.webm` → `ROOM_SCAN_DONE` → primary `processing` → 3 s aggregation (persistence filter, heading clustering, no-candidate, left-seat) → `SESSION_SCAN_OK` (→`front_cam`, phone switches to front camera) or `SESSION_SCAN_ISSUES`.
5. Face-check: both-cameras-one-face streak (3) + angle verdict → `ready` → examiner confirms → **Take Exam** → `exam`; `SESSION_FACE_ALERT{examActive:true}` re-emitted promptly (change-triggered, v3.5.36).
6. Continuous monitoring (§9) until exam ends or `SESSION_CLOSED` terminates both UIs.
7. Secondary drop mid-exam → 12 s grace (`UNPAIR_GRACE_MS`) → `SESSION_UNPAIRED` → primary `frozen` → repair flow re-pairs.

### 3.3 Guarantees and non-guarantees

- Socket.IO gives per-connection ordered delivery; there is **no application-level ack/replay** for `EXAM_FLAG` — a flag emitted during a reconnect gap is lost (known, accepted for PoC; noted §12.2 / D-6).
- `tryPair` is DB-driven and idempotent per join; the unpair grace timer is keyed by sessionId and correctly cancelled on rejoin (verified — not a race).
- **No server-side session-state resync exists**: a client that reloads reconstructs *nothing* from the server (phone partially recovers via URL params; primary does not — Issues R-2/R-3).

---

## 4. Timeline Synchronization

- All evidence timestamps (`ts` in flags, snapshots, timeline entries) are **client clocks** (`Date.now()` on the primary; the primary also runs all inference for the phone's feed, so cross-device *skew inside evidence* is avoided by construction — one clock stamps everything).
- Server persists its own `createdAt` per SessionEvent (DB clock) — so the event log and the client timeline can disagree by client-clock offset. **No normalization/offset exchange exists.** For the PoC this is acceptable because a single clock (primary) produces the exam evidence; for host-app integration, stamp server time on flag ACKs if forensic ordering across sources matters.
- UI timeline: `timelineSnaps` memo merges counted-violation snapshots (≤8/flag) + advisory snapshots (≤40) → sorted by `ts` → `ExamTimeline` strip (auto-scrolls only on growth; kind `violation` vs `advisory` styled distinctly). Phone-side banners are event-driven from the primary (`SESSION_FACE_ALERT`, `SESSION_LOOKING_AWAY`) — the phone renders no timeline.

**Classification: ✅ Stable** for single-primary-clock evidence; ⚠ host-app should add server-time stamping for audit-grade ordering.

---

## 5. AI Inference Pipeline

### 5.1 Models (self-hosted, no CDN)

| Model | Purpose | Size |
|---|---|---|
| COCO-SSD `lite_mobilenet_v2` (unquantized fp32 shards) | person / cell phone / laptop / tv / monitor | ~17.7 MB |
| face-api `tinyFaceDetector` + `faceLandmark68TinyNet` | yaw / pitch / eyeRatio / frontal | ~0.27 MB |

Load sequence gated by `webrtcActiveState`, 30 s timeout → visible `aiLoadError` card (cleared on both success and failure paths). Cold-start download ≈ 18 MB (quantization of COCO would cut ~3×; noted §13 improvements).

### 5.2 Loop structure (`useDetectionLoop`)

- **1 Hz `runDetectTick`** (busy-guarded by `detectBusyRef`; skips entirely while `scanning`):
  1. Frozen-feed check — `pc.getStats()` inbound-rtp `framesDecoded`; stuck ≥ 4 ticks ⇒ `roomStale` (alert + suppress all secondary-camera violations; recovery alert on resume). *(v3.5.31)*
  2. COCO detect on both cameras + box overlay.
  3. (debug only) dual face-api pose publish.
  4. **Step 3** face-check/angle (runs in `front_cam|ready|exam`): pose sample every 900 ms **regardless of face count** (v3.5.21 — enables facing-phone detection when the laptop loses the face); pitch-baseline EMA when frontal; angle vote pipeline (§8).
  5. **Step 3.5** secondary guidance: hint ∈ {no_face, facing_phone, ok} + angleWarn + examActive → `SESSION_FACE_ALERT` emitted **only on change** of any of the three (v3.5.36).
  6. **Step 4** exam flags (§9) + looking-away (2 s cadence face-api).
- **300 ms scan loop** (busy-guarded by `scanBusyRef`, runs only while `scanning`): screen Layer-1 (simultaneous distinct count via merged laptop/tv/monitor boxes) + Layer-2 (heading-tagged sightings for clustering), primary presence counters + live left-seat streak (≥10 samples ≈ 3 s, frame captured at the moment, v3.5.31).

### 5.3 Key CV primitives (`lib/detection.ts`)

- `readFacePose`: eyeRatio (inter-eye span ÷ box width — robust to profile collapse), yaw (nose offset), pitch (nose-below-eyes ÷ box height). **Pitch direction empirically corrected v3.5.34: high = down, low = up.**
- `distinctObjectCount`: greedy largest-first merge by IoU/containment — kills COCO double-boxing (raised arm, dual "laptop"+"tv" labels on one screen).
- `clusterHeadingCounts`: 1-D circular clustering (70° threshold, ≥3 hits per solid cluster) — position-based screen separation immune to dwell/flicker.

**Classification: ✅ Stable** engine; ⚠ model choice is the accuracy ceiling (backlight person-miss required the v3.5.33 face-api presence fallback; landmark-based head pose is inherently noisy — hence looking-away is advisory-only).

---

## 6. Pairing Workflow — ✅ Stable (⚠ recovery gaps in §12)

Token = HMAC-SHA256(`{sessionId, role, exp:24h}`), verified server-side on `SESSION_JOIN`; phone gets it via URL `?sid&tok` or in-app `QrScanGate` (jsQR, rear camera, parse full-URL or bare query). PWA-standalone is **hard-required** on the phone (InstallGuide blocks browser tabs). DB-driven `tryPair` creates a Pairing row + `status='active'`; re-pair after freeze goes through the repair-reason flow. Grace-timer lifecycle verified correct (cancel-on-rejoin, keyed by session).

Known limitations (catalogued, not blocking): non-constant-time HMAC compare (PoC); phone paired via in-app QR holds `pairParams` only in memory — a phone reload in that flow needs the QR again, which the primary no longer displays mid-exam (feeds Issue R-2).

---

## 7. 360° Room-Scan Workflow — ⚠ Needs Improvement

**What runs today (all verified):**
1. Tap-to-begin (iOS sensor permission via real gesture) → 10 s guided pan.
2. Phone gates: pixel-motion average > 30% AND rotation coverage ≥ 270° *when sensor data exists* (graceful sensor-less fallback to motion-only); distinct retry messages for "not panned" vs "full turn not completed".
3. Primary fast-loop detection with per-class confidence floors + 2-cycle persistence filter; screens double-checked by simultaneous-count and heading-cluster position analysis; candidate-presence aggregate + live left-seat streak with evidence frame.
4. 45 s primary stuck-timeout, 30 s phone upload-stall recovery card; blob via HTTP (not WS) for weak-network reliability.

**Gaps vs the Architecture Review document (§14 traceability):**
- **REQ-S2 "mobile scan must include the primary laptop at least once, else fail" — NOT implemented.** No check exists that the room scan ever saw the candidate's laptop. (New validation layer required.)
- **REQ-S4 multi-signal fusion — PARTIAL.** Implemented: IMU rotation + pixel motion + (implicitly) scene content via detection. Missing: optical-flow/feature-tracking and an explicit visual-coverage metric; "rotating in place" is only partially defended (motion+rotation pass, but scene diversity is not measured).
- **REQ-S3 cross-frame same-laptop tracking — PARTIAL.** Heading clustering separates screens by position and is dwell/flicker-immune, but sensor-permission-denied phones fall back to Layer-1 only (time-separated second laptop missed) — this degradation is silent to the examiner apart from a console log.

---

## 8. Camera-Angle Validation Workflow — ⚠ Needs Improvement (highest-priority module per review doc)

**Mechanism (verified end-to-end):** eyeRatio-gap sampling every 900 ms on both cameras → rolling 5-vote buffer → majority verdict once ≥3 votes; "phone face unreadable while person present" counts as *different* (steep profile). Fast-recovery clears the buffer the moment a blocked candidate repositions. Continuous through face-check **and the whole exam**; `ready→front_cam` demotion on degrade; mid-exam degrade/recovery alerts driven by a dedicated `lastAlertedAngleOkRef` (v3.5.39 fix — previously the recovery alert compared against a ref that gets nulled between verdicts and never fired). Honesty layer: `angleVerified` distinguishes a *measured* pass from the poseError/9 s-null-timeout fallbacks; the ready screen says "unverified — visually confirm" in fallback cases (v3.5.36→38). Sensor complement: `SESSION_PHONE_MOVED` (20° deviation, 8 s debounce, exam-only gate v3.5.37) forces an immediate vision re-check.

**Open issues (see register):** A-1 same-angle 25 s give-up clock measures "since sampling started", not "since blocking started" — a late degrade can give up instantly; A-2 countdown UI shares that clock and inherits the same distortion; device-level accuracy of the eyeRatio heuristic (single-metric) remains the module's ceiling — review doc's "highest priority" judgment stands.

---

## 9. Face Verification & Continuous Monitoring

### 9.1 Face verification (setup) — ⚠ (presence, not identity)

Gate = exactly **1 person on the laptop (raw COCO @0.55)** AND **1 distinct person on the room camera (de-dup @0.45/looser merges)** for 3 consecutive ticks, plus angle pass. **There is no biometric identity matching anywhere** — no embeddings, no face comparison between cameras or across time. The UI's "Identity confirmed" phrasing overstates this (Issue F-1). The review doc's "identity matching is confirmed during setup" is therefore *not true of the code*; §14 REQ-I1 marked GAP.

### 9.2 Continuous monitoring (exam) — core ✅, listed ⚠ items

Per camera, per 1 Hz tick (secondary skipped entirely while `roomStale`):

| Flag | Trigger | Anti-false-positive |
|---|---|---|
| no_face | person==0 @0.55 | 5-tick sustain + face-api presence fallback (v3.5.33, beats backlight) + facing-phone suppression on primary |
| multi_face | distinct>1 (de-dup) | 3-tick sustain primary / 2-tick secondary, per-camera floors+merges |
| mobile_detected | phones>0 | **none — per-frame** (accepted risk, user decision) |
| laptop_detected | devices ≥1 primary / ≥2 secondary @0.5 | **none — per-frame** (accepted risk) |
| tab_switch | window blur / visibilitychange (exam only) | 10 s debounce, shares `lastFlagRef` namespace |

Debounce framework: 10 s per flag+source key, cleared after 2 consecutive clear ticks so a *fresh* occurrence isn't swallowed by a stale window. Advisory (never counted): looking-away (direction-corrected v3.5.34 + last-known-direction fallback + facing-phone suppression), angle-change, phone-moved, room-paused, room-stale.

Server side: `SessionFlag(sessionId, flagType)` unique row, atomic increment, threshold from client payload (PoC-trusted), terminate ⇒ `SESSION_CLOSED` + status ended. Verified race-safe under the event loop + SQL atomic increment.

---

## 10. Violation & Warning Frameworks — ✅ Stable

- **Violation:** detection → immediate candidate banner (`FLAG_ALERT_MESSAGE`, before server ACK) → evidence frame (≤8/flag, boxes in debug) → `EXAM_FLAG` → ACK updates `flagStatuses` (count/threshold/remaining) → counters UI with expandable snapshots → termination overlay with terminating-flag timeline.
- **Warning:** single-slot `activeAlert` banner (timer-managed), 10-entry event log (feeds from alerts + looking-away), advisory snapshot channel (≤40) → merged chronological `ExamTimeline` with violation/advisory visual distinction + device-source stickers.
- Debug panel (v3.5.35): always-on health rows (room feed live/frozen, framesDecoded, last phone-move), angle view with live vote buffer, per-flag live inputs (counts + streaks vs thresholds, both cameras).

---

## 11. Module Classification Summary

| Module | Status | Notes |
|---|---|---|
| Pairing / session lifecycle / unpair-grace / repair | ✅ | Recovery-after-reload gaps tracked separately (R-2, R-3) |
| WebRTC primary (offerer, ICE-restart, restart-request responder) | ✅ | |
| WebRTC secondary (answerer, replaceTrack, 5 s disconnect→restart-request, resume self-heal) | ⚠ | No renegotiation path after phone **reload** (R-2) |
| Frozen-room-feed detection + suppression | ✅ | Device-unverified (new v3.5.31) |
| Recording pipeline (chunk streams both roles, scan blob, range playback) | ✅ | Stream close on disconnect verified for BOTH roles (agent claim refuted, §12.3) |
| 360° scan (capture, gates, upload, aggregation) | ⚠ | Functional; REQ gaps S2/S3/S4 (§7, §14) |
| Camera-angle validation | ⚠ | Core solid + honest-verification layer; A-1/A-2 clock issues; heuristic ceiling |
| Face verification (setup) | ⚠ | Presence-only; **no identity matching** (F-1 / REQ-I1) |
| Continuous monitoring: no_face, multi_face | ✅ | Sustained + fallback-hardened |
| Continuous monitoring: mobile/laptop detected | ⚠ | Per-frame firing (accepted risk, revisit for host app) |
| tab_switch | ✅ | |
| Looking-away | ⚠ | v3.5.34 direction fixes logically correct, **device-unverified**; heuristic; advisory-only by design |
| Violation counting/termination (server) | ✅ | Client-trusted threshold = PoC deferral (§13) |
| Warning framework / timeline / status panel / debug panel | ✅ | |
| Secondary UI state machine | ⚠ | Dead `'monitoring'` branch (R-1); reload recovery (R-2) |
| Shared contract (`@360/shared`) | ✅ | Consistent, fully typed, both ends compile against it |
| DB layer (MySQL 8, JSON payload, utf8mb4, atomic counters) | ✅ | |
| Proctor dashboard | ✅ | Read-only; no auth (PoC deferral) |
| Deployment (PM2 hardened, nginx, PWA prompt-update, version badge) | ✅ | `client_max_body_size 100m` must exist in live server block |
| ❌ Broken | — | **No module is classified Broken at v3.5.39.** |

---

## 12. Issue Register

Severity = impact if it fires; Regression risk = danger of breaking working behavior when fixing it.

### 12.1 HIGH

**R-2 — Phone reload mid-exam: room monitoring silently lost (no renegotiation, no state resync)**
- **Root cause:** All phone state (SecScanState, `examActive`, `pairParams` in QR flow) is in-memory; on reload the phone re-joins (server re-pairs, grace timer cancelled — which *also* suppresses the `frozen` flow that would have prompted repair), but the primary never re-offers WebRTC (its offer effect is keyed on a boolean that doesn't change) and the phone's fresh PC waits for an offer that never comes (`connectionState` stays `new`, so the disconnect/failed → RTC_RESTART_REQUEST path never fires). Phone UI also resets to `waiting`.
- **Files:** `App.tsx` SecondaryView (socket connect/join, PC-creation effect, `pendingOfferRef`), `usePrimarySocket.ts` (SESSION_PAIRED handler), `usePrimaryWebRTC.ts` (offer effect), `server/src/sockets/index.ts` (`tryPair`, grace cancel).
- **Risk:** Room camera dead for the rest of the exam; only signal is the frozen-feed advisory on the primary (which also suppresses secondary flags — correct, but monitoring coverage is halved).
- **Regression risk of fixing:** MEDIUM — touching re-pair/re-offer logic risks the working reconnect-without-reload path and StrictMode socket lifecycle; fix should be additive (e.g., phone emits RTC_RESTART_REQUEST when paired-but-never-connected after N s, plus a state-resync payload on SESSION_PAIRED).
- **Dependencies:** interacts with R-3, D-6; must preserve v3.5.31 self-heal paths.

**R-3 — Primary reload mid-exam: session unrecoverable by design**
- **Root cause:** `primaryTokenRef` is memory-only; reload loses the credential; no resume endpoint.
- **Files:** `App.tsx` (token ref), `server/routes/sessions.ts`, `token.ts`.
- **Risk:** exam flow lost (recordings up to that point persist server-side).
- **Regression risk:** LOW (additive persistence/resume), but security-sensitive — token storage decision belongs to the host app.
- **Dependencies:** host-app session model; R-2.

### 12.2 MEDIUM

**A-1 — Same-angle give-up clock measures the wrong interval** *(introduced v3.5.38)*
- **Root cause:** `angleConfirmStartRef` semantics are overloaded ("when sampling began / last fast-recovery"), but the 25 s `ANGLE_SAME_TIMEOUT_MS` give-up treats it as "when blocking began". It is **not** reset when the verdict transitions true→false, so a candidate who was fine for >25 s and *then* moves the phone to a bad angle can be un-blocked ("unverified, proceed") on the very next tick — the blocking warning flashes and expires instantly.
- **Files:** `useDetectionLoop.ts` (verdict write, give-up check, fast-recovery reset), `App.tsx` (countdown effect, `angleWarnLeft`).
- **Risk:** the review doc's highest-priority gate can be bypassed by late repositioning during face-check (exam-time behavior unaffected — give-up is face-check-only).
- **Regression risk:** LOW-MEDIUM — fix is "reset clock on true→false transition", but every existing reset point (fast recovery, face loss, phone-moved, scan-pass, resetToIdle) must stay consistent.
- **Dependencies:** A-2 shares the clock; v3.5.39 alert ref must remain untouched.

**A-2 — Countdown UI inherits A-1's clock distortion** *(v3.5.38)* — same files; shows wrong/instantly-zero seconds in the late-degrade case; fix falls out of A-1. Regression risk LOW.

**R-1 — Dead `'monitoring'` branch on the phone** *(pre-existing)*
- **Root cause:** `setScanState('monitoring')` is never called; the phone stays on `front_cam` UI through the exam, so the monitoring card + the in-branch looking-away banner are unreachable (looking-away still reaches the phone via a banner in the *reachable* branch only if wired there — currently it is not, so phone-side looking-away display is effectively absent).
- **Files:** `lib/types.ts` (SecScanState), `App.tsx` SecondaryView render branches.
- **Risk:** cosmetic/UX + code-review confusion; monitoring itself unaffected (primary-driven).
- **Regression risk:** LOW (either wire `monitoring` on examActive=true or delete the branch).
- **Dependencies:** examActive plumbing (v3.5.36).

**T-1 — Mid-exam threshold edits desync UI vs server** *(pre-existing, PoC-adjacent)*
- **Root cause:** threshold travels per-emit from client; SessionFlag stores the latest; primary UI meanwhile renders from earlier ACKs. HTML min/max is trivially bypassable.
- **Files:** `App.tsx` (limits panel, localStorage), `useDetectionLoop.ts` (emit), `server/sockets/index.ts` (findOrCreate/threshold).
- **Risk:** misleading "N/threshold" display; termination point still server-consistent per-flag-row.
- **Regression risk:** LOW client-side clamp/refresh; the real fix (server-owned config) is host-app scope (§13).

**S-1 — Upload-failure + socket-drop leaves phone on local-only stalled state** *(pre-existing, mitigated)* — 30 s stall card + manual reset exist; server has no insight. Files: SecondaryView upload path. Regression risk of improving: LOW.

### 12.3 LOW (and verified NON-issues)

| ID | Finding | Notes |
|---|---|---|
| L-1 | FaceMeter/faceCount reflects **secondary only**; "position in front of both cameras" message can mislead when the laptop is the missing one | UX text; gate itself correct |
| L-2 | `lastFlagRef` key namespace mixes `gaze_check` with `ef-*` keys | latent collision-by-refactor smell only |
| L-3 | Mid-tick awaits read refs that a concurrent repair can null | try/catch-guarded; copy-to-local-const hardening optional |
| L-4 | `alertTimerRef` not cleared in `resetToIdle` | benign stale timeout |
| L-5 | Heading wrap-around math duplicated (scan vs exam sensor) ; `captureVideoFrame` vs `WithBoxes` usage inconsistent for advisory vs violation evidence | cleanliness |
| L-6 | Phone-moved listener re-attach window on examActive flip | milliseconds; sensor is advisory trigger only |
| **N-1** | ~~Primary recording stream leaks on disconnect~~ | **REFUTED** — `closeStream` (sockets/index.ts:394) runs for *both* roles before the secondary-only gate at :396 |
| **N-2** | ~~SessionFlag findOrCreate/increment race~~ | **REFUTED** — atomic SQL increment + single event loop |
| **N-3** | ~~Unpair grace timer vs rejoin race~~ | **REFUTED** — keyed map, cancel-on-rejoin verified |
| **N-4** | ~~examActive never emitted at exam start~~ | **REFUTED** — v3.5.36 change-detection includes examActive (the *reload* case is R-2, which is real) |
| D-6 | No app-level retry for EXAM_FLAG across socket gaps | accepted PoC deferral, listed §13 |

---

## 13. Deferred by Design (PoC scope — host-app obligations)

Documented in `docs/PROJECT_STATUS.md`; repeated here for one-stop reference: server-side auth on all REST/socket surfaces (incl. proctor room + `/clear-all`), server-owned per-exam flag thresholds & per-source counters, rate limiting, token-out-of-URL for secondary + constant-time compare, EXAM_FLAG delivery guarantees (D-6), server-time stamping for audit ordering (§4), nginx `client_max_body_size 100m` + security headers at the live server block, COCO weight quantization (~18 MB → ~7 MB cold start), per-frame sustain for mobile/laptop flags (explicitly accepted by product decision at v3.5.3x — "let it show the flag").

---

## 14. Requirements Traceability (vs `Dual_Camera_AI_Proctoring_Architecture_Review_Prompt.docx`)

| Req | Requirement | Status |
|---|---|---|
| W-* | "Working modules — do not break" (pairing, scan pipeline, face verification, timeline sync, counters/snapshots/termination, multi-face, no-face both cams, device detection, mobile warning sync) | ✅ All verified present & classified above; no ❌ modules |
| S-1 | Candidate visible on laptop throughout scan | ✅ Aggregate + live left-seat streak with evidence frame (v3.5.31) |
| S-2 | Mobile scan must include the primary laptop ≥ once, else fail | ❌ **Not implemented** — no such validation exists |
| S-3 | Cross-frame tracking so a later second laptop ≠ the first | ⚠ Partial — heading clustering covers it *when sensor permission granted*; silent Layer-1-only fallback otherwise |
| S-4 | Fuse IMU + scene diversity + optical flow + coverage; don't trust IMU alone | ⚠ Partial — IMU rotation + pixel motion implemented; optical-flow/feature-tracking and coverage metric absent |
| A-1 | Reject same-viewpoint placements; accept genuine side angles | ⚠ Implemented (eyeRatio-gap voting) with known heuristic ceiling + A-1/A-2 clock issues |
| A-2 | Re-run validation immediately on phone movement | ✅ Sensor-triggered re-check (v3.5.34) + continuous exam-time voting + degrade/recovery alerts (v3.5.39) |
| LA-1 | Accurate L/R/U/D/Forward, fewer false positives | ⚠ Direction inversion + always-down fallback fixed (v3.5.34), **device verification pending**; "Forward" is the implicit no-breach state; landmark heuristic remains noisy → advisory-only |
| I-1 | Identity matching confirmed at setup; presence maintained during exam | ⚠/❌ Presence: ✅ (dual-camera, sustained, occlusion-tolerant via face-api fallback). **Identity matching: does not exist** (no embeddings/DeepFace-class comparison) — UI wording overstates |
| I-2 | Primary authoritative for No-Face; secondary confirms human presence under partial occlusion | ✅ Matches implementation (COCO body + face-api fallback on both) |
| AR-1 | Sync/races/timers/events/state/stale-validation/duplicate-logic review | ✅ This document, §12 |
| AC-* | Acceptance: no regressions; stable scan; accurate angle + immediate revalidation; robust looking-away; reliable timeline/snapshots; stable counting/termination | Gaps to close before sign-off: S-2, S-3 fallback visibility, S-4 fusion, A-1/A-2, R-1/R-2, LA-1 device verification |

---

## 15. Suggested Fix Order (pending approval — NO code changed for this review)

1. **A-1 + A-2** (angle give-up clock semantics) — small, highest-priority module, closes an active bypass.
2. **R-1** (wire or remove `'monitoring'`; give the phone a real exam-mode screen incl. looking-away banner) — small, UX-visible.
3. **R-2** (phone-reload recovery: paired-but-never-connected watchdog → RTC_RESTART_REQUEST + state hint in SESSION_PAIRED) — medium, guarded, biggest robustness win.
4. **S-2** (laptop-must-be-seen scan rule — new detection accumulator + issue type) — medium, new requirement.
5. **S-3 visibility** (surface "position check skipped — no sensor" to examiner in scan result) — small.
6. **F-1/L-1 wording** ("identity" → "presence"; FaceMeter per-camera message) — trivial.
7. **T-1 clamp/refresh**, **L-4 timer cleanup**, **L-5 dedupe helpers** — hygiene batch.
8. **S-4 fusion & LA-1 model upgrade** (optical flow, scene diversity; MediaPipe-class head pose) — larger CV work, host-app timeframe.

---

*End of review. This document supersedes ad-hoc notes as the permanent architecture reference; `architecture.md` (build/deploy details) and `docs/PROJECT_STATUS.md` (PoC scope) remain companions.*
