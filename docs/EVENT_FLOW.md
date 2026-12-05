# EVENT_FLOW.md — Socket Events, REST, Synchronization & Recording

> Reviewed at **v3.5.39**. Contract source: `packages/shared/src/events.ts` + `types.ts`. Server handlers: `server/src/sockets/index.ts`. Companions: [ARCHITECTURE.md](ARCHITECTURE.md), [STATE_MACHINE.md](STATE_MACHINE.md), [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md).

---

## 1. Socket Event Inventory (25 events)

Rooms: every joined device is in `session:{sessionId}`; dashboards join `proctors`. "Relay" handlers are stateless one-liners; only **EXAM_FLAG** is stateful on the server.

| Event | Direction | Server action | Relayed to | Persisted (SessionEvent) | Counted |
|---|---|---|---|---|---|
| `session:join` | device→server | verify HMAC token, `socket.data={sessionId,role}`, join room, `Device.create`, cancel unpair grace (secondary), `tryPair()` | — | ✓ `device_joined` | — |
| `session:paired` | server→ | emitted by `tryPair` when both roles connected; `Pairing.create`, `status='active'` | session + proctors | ✓ `paired` | — |
| `session:unpaired` | server→primary | after 12 s grace (`UNPAIR_GRACE_MS`) if secondary didn't rejoin | primary + proctors | ✓ (disconnect logged) | — |
| `session:repair` (+`repairAck`) | primary→server | log reason/notes | — | ✓ `repair_requested` | — |
| `session:closed` | server→ | on flag-limit termination | session + proctors | ✓ `session_terminated` | — |
| `rtc:offer` / `rtc:answer` / `rtc:ice` | peer→peer | pure relay | session room | — | — |
| `rtc:restartRequest` *(v3.5.31)* | secondary→primary | pure relay; primary responds with `createOffer({iceRestart:true})` | session room | — | — |
| `exam:flag` | primary→server | **findOrCreate SessionFlag + atomic increment; threshold check; terminate** | ACK to emitter; ACK+source to proctors | ✓ `exam_flag` | **✓** |
| `exam:flagAck` | server→primary | count/threshold/remaining | (+proctors) | — | — |
| `ai:flag` | primary→server | log + relay | session + proctors | ✓ `ai_flag` | — |
| `session:scanRequest` | primary→secondary | relay | session | — | — |
| `session:scanOk` / `session:scanIssues` | primary→secondary | relay | session + proctors | — | — |
| `session:scanHeading` (~8 Hz) | secondary→primary | relay, no logging (volume) | session | — | — |
| `session:faceAlert` | primary→secondary | relay (`hint`, `angleWarn`, `examActive`) | session + proctors | — | — |
| `session:lookingAway` | primary→ | relay (advisory, `active`+`direction`) | session + proctors | — | — |
| `session:roomPaused` *(v3.5.29)* | secondary→ | relay (advisory, `active`) | session + proctors | — | — |
| `session:phoneMoved` *(v3.5.34)* | secondary→ | relay (advisory, `headingDelta`) | session + proctors | — | — |
| `scan:done` | server→ | emitted after scan blob saved (HTTP path) | session + proctors | ✓ `room_scan_complete` | — |
| `rec:chunk` | device→server | **validates `socket.data` vs payload** (v3.5.29), append to WriteStream | — | — | — |
| `health:ping`/`pong` | any↔server | echo | — | — | — |

**Guarantees:** Socket.IO ordered delivery per connection; no app-level ack/replay for `exam:flag` (a flag emitted in a reconnect gap is lost — PoC deferral D-6 in PROJECT_REVIEW §13). No server-side state resync on reconnect (PROJECT_REVIEW R-2/R-3).

## 2. REST Endpoints

| Route | Purpose | Validation / limits |
|---|---|---|
| `POST /api/sessions` | create session → `{sessionId, primaryToken, secondaryUrl, qrDataUrl}` | — |
| `GET /api/sessions` | list w/ stats | limit 100, DESC |
| `GET /api/sessions/:id/events` | event log (JSON payloads native) | UUID regex, limit 500 |
| `POST /api/sessions/clear-all` | truncate + purge recordings | **unauthenticated (PoC)** |
| `POST /api/recordings/:sid/scan` | 360° scan blob upload | UUID regex, `express.raw` 100 MB; emits `scan:done` |
| `GET /api/recordings/:sid` / `/:file` | list / range-stream playback | UUID regex + `.webm` suffix check |

## 3. Full-Session Sequence (happy path)

```
PRIMARY                    SERVER                       SECONDARY
POST /sessions ──────────► create tokens+QR
session:join(primaryTok) ─► Device.create ── waiting
                                   ◄──────────────────── open URL / scan QR (QrScanGate)
                                   ◄─ session:join(secTok)
                    tryPair → Pairing + status=active
◄── session:paired ────────┼──────────────────────────► session:paired → start rear camera
rtc:offer ────────────────►│ relay ───────────────────► answerOffer
◄── rtc:answer / rtc:ice ──┼◄─────────────────────────  (replaceTrack on later streams)
[chunked recording starts on primary stream]
scanRequest ──────────────►│ relay ───────────────────► 'ready_to_scan' → TAP (iOS sensor gesture)
◄── scanHeading ~8 Hz ─────┼◄─────────────────────────  10 s pan; motion 2 s; rotation bins
                           │◄── HTTP POST scan blob ──  gates: motion>30% ∧ rotation≥270°*
◄── scan:done ─────────────┤ save scan.webm             (*when sensor data exists)
'processing' 3 s aggregation (persistence, clustering, presence, left-seat)   [ROOM_SCAN.md]
scanOk ───────────────────►│ relay ───────────────────► 'front_cam' → switch to front camera
FACE-CHECK: 1 Hz both-1-face streak(3) + angle vote     [AI_PIPELINE §6, ANGLE_VALIDATION]
faceAlert{hint,angleWarn,examActive} ──────────────────► guidance banners
'ready' → examiner OK → TAKE EXAM ('exam'); faceAlert{examActive:true} re-emitted on change
EXAM: exam:flag → ACK → counters; advisory events relayed both ways  [VIOLATION_FRAMEWORK]
threshold hit → session:closed ────────────────────────► terminated overlays (both)
```

## 4. Cross-Device UI Synchronization Map

| Signal | Producer | Consumer render |
|---|---|---|
| `faceAlert.hint` (`no_face`/`facing_phone`/`ok`) | primary Step 3.5 | phone banner (facing_phone gated on `examActive`, v3.5.36) |
| `faceAlert.angleWarn` | primary angle verdict | phone "move phone" animated banner (top priority) |
| `faceAlert.examActive` | primary `curState==='exam'` | gates phone hints + phone-moved sensor (v3.5.37) |
| `session:lookingAway` | primary looking-away detector | phone banner (**currently only in dead 'monitoring' branch** — PROJECT_REVIEW R-1) |
| `session:roomPaused` / frozen-feed alert | phone visibility / primary stats | laptop banner + event log |
| `session:phoneMoved` | phone IMU | laptop: angle-buffer reset + banner + advisory snapshot |
| `exam:flagAck` | server | laptop counters; proctor live feed |
| `session:closed` | server | both terminate screens |

Emission discipline: `faceAlert` is sent **only when any of (hint, angleWarn, examActive) changes** vs `lastSec*Ref` mirrors — keeps the wire quiet at 1 Hz loop cadence.

## 5. Timeline Synchronization

- **One clock stamps all exam evidence:** the primary runs inference for both cameras, so flag/advisory timestamps (`Date.now()`) are mutually consistent by construction.
- Server writes its own `createdAt` per SessionEvent → DB log vs client timeline may skew by client-clock offset; **no offset exchange/normalization exists** (host-app item: stamp server time on ACKs for audit-grade ordering).
- UI timeline = merge(flagSnapshots ≤8/flag [violations], advisorySnapshots ≤40) sorted by `ts` → `ExamTimeline` strip (auto-scroll only on growth; violation vs advisory styling; 💻/📱 source sticker).

## 6. Recording Pipeline

```
primary stream ──► MediaRecorder(10 s chunks) ──► rec:chunk{role:'primary'} ─┐
secondary stream ─► MediaRecorder(10 s chunks) ─► rec:chunk{role:'secondary'}├─► server WriteStream pool
                                                                             │    keyed (sessionId, role), append-only
scan (10 s, 500 ms chunks) ─► single Blob ─► HTTP POST /recordings/:sid/scan ┘    closed+flushed on disconnect (both roles — verified)
Playback: GET range-stream primary.webm / secondary.webm / scan.webm
```
Scan upload is HTTP (not WS) deliberately: status codes + transport retries on weak mobile networks (v3.5.4). Chunk writes validate the **authenticated** socket identity, not payload claims (v3.5.29).

## 7. Self-Healing & Recovery Flows

| Trigger | Flow |
|---|---|
| Primary PC `failed` | `createOffer({iceRestart:true})` → re-offer (usePrimaryWebRTC) |
| Phone PC `failed` / `disconnected`>5 s | `rtc:restartRequest` → primary re-offers (v3.5.31) |
| Phone backgrounded/locked | `roomPaused{active:true}`; on resume: **always** fresh `getUserMedia` (fixes stale local preview, v3.5.39) + `replaceTrack` + `rtc:restartRequest`; `roomPaused{active:false}` |
| Room feed frozen while "connected" | primary `getStats().framesDecoded` stuck ≥4 ticks → alert + suppress secondary violations until frames resume (v3.5.31) |
| Secondary socket drop | 12 s grace → `session:unpaired` → primary `frozen` → repair flow; rejoin inside grace cancels timer |
| Scan stuck | primary 45 s auto-reset to `paired`; phone 30 s upload-stall recovery card |
| **Known gap** | Phone **page reload** mid-exam: re-pairs but no re-offer/state-resync → room feed stays down (PROJECT_REVIEW **R-2**, HIGH) |
