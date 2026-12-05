# ARCHITECTURE.md — Dual-Camera AI Proctoring System

> Reviewed at **v3.5.39** (`apps/web/src/lib/constants.ts`). Companion documents:
> [PROJECT_REVIEW.md](PROJECT_REVIEW.md) (classification + issue register) · [EVENT_FLOW.md](EVENT_FLOW.md) · [STATE_MACHINE.md](STATE_MACHINE.md) · [AI_PIPELINE.md](AI_PIPELINE.md) · [ROOM_SCAN.md](ROOM_SCAN.md) · [ANGLE_VALIDATION.md](ANGLE_VALIDATION.md) · [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md)
> PoC scope & deferred security controls: [PROJECT_STATUS.md](PROJECT_STATUS.md). Root-level `architecture.md` holds earlier build/deploy notes; this file is the definitive system architecture.

---

## 1. System Overview

A candidate takes an exam on a **laptop (primary device)** while their **phone (secondary device)** is propped to the side as a room camera. The system proctors the exam with two cameras and on-device AI:

- **Primary (laptop)** — the intelligence. Runs *all* AI inference (its own webcam **and** the phone's video, received over WebRTC), owns the exam state machine, emits every violation, stamps every piece of evidence with one clock.
- **Secondary (phone, installed PWA)** — a camera + sensor node. Captures the room, performs the 360° scan, streams orientation sensor data, renders guidance banners driven by the primary.
- **Server (Node + Socket.IO + Express)** — a relay hub, violation counter, and recorder. **No AI runs server-side.**
- **Proctor dashboard** — read-only observer fed by a `proctors` socket room + REST.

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
                  │  relay + counters │   │  dashboard   │
                  │  + recordings     │   └──────────────┘
                  └─────────┬─────────┘
                            ▼
                  ┌───────────────────┐    recordings/{sid}/
                  │ MySQL 8 (5 tables)│    primary.webm · secondary.webm · scan.webm
                  └───────────────────┘
```

### 1.1 Core design decisions (and why)

| Decision | Rationale | Trade-off |
|---|---|---|
| All AI on the primary | One set of tunables, phone stays battery-light, single evidence clock | Phone feed analyzed post-WebRTC-compression → per-camera thresholds required ([AI_PIPELINE.md](AI_PIPELINE.md) §4) |
| Server does relay/count/record only | Horizontal simplicity; host exam-engine will own enforcement | Client-trusted inputs are PoC deferrals (PROJECT_STATUS.md) |
| Phone must run as installed PWA | Reliable camera/wake behavior; blocks casual browser tabs | Install friction; `InstallGuide` gate |
| Evidence = base64 frames captured client-side at flag time | Zero-latency capture, no extra upload path | Memory-capped (8/flag, 40 advisory) |
| Refs mirror React state for the async loop | 1 Hz loop reads live values without effect churn | "Who resets which ref" is the #1 regression surface ([STATE_MACHINE.md](STATE_MACHINE.md) §4) |

---

## 2. Repository Layout

```
360/
├─ apps/
│  ├─ web/                    # candidate app (primary + secondary in one bundle, role-detected)
│  │  └─ src/
│  │     ├─ App.tsx           # PrimaryView (~1,290 ln) + SecondaryView (~900 ln)
│  │     ├─ hooks/
│  │     │  ├─ useDetectionLoop.ts   # THE AI ENGINE (models, 1 Hz loop, 300 ms scan loop)
│  │     │  ├─ usePrimarySocket.ts   # primary socket + all inbound handlers
│  │     │  └─ usePrimaryWebRTC.ts   # offerer PC, recorder, ICE-restart
│  │     ├─ lib/
│  │     │  ├─ constants.ts   # every tunable + APP_VERSION/APP_BUILD_TAG
│  │     │  ├─ detection.ts   # pure CV math (pose, de-dup, heading clustering)
│  │     │  ├─ media.ts       # frame capture, boxes, chunked recorder
│  │     │  ├─ messages.ts    # labels/advice text
│  │     │  ├─ types.ts       # client-only types
│  │     │  └─ webrtc.ts      # role detection, answerOffer
│  │     └─ components/       # 10 presentational components
│  └─ proctor/                # read-only dashboard
├─ packages/shared/src/       # events.ts (25 events) + types.ts (payload contract)
├─ server/src/
│  ├─ sockets/index.ts        # all socket handlers
│  ├─ routes/                 # sessions.ts, recordings.ts
│  ├─ db/                     # sequelize + 5 models, utf8mb4, JSON payload col
│  └─ lib/token.ts            # HMAC-SHA256 tokens, 24 h expiry
├─ ecosystem.config.cjs       # PM2: fork, 500 MB cap, crash-loop guard, kill_timeout 10 s
├─ nginx-360poc.conf          # /360poc/ SPA + /api + /socket.io proxy (WS upgrade)
└─ docs/                      # this documentation suite
```

## 3. Module Dependency Graph

```
PrimaryView ──► useDetectionLoop ──► lib/detection, lib/media, lib/constants
     │      ──► usePrimarySocket ──► socket.ts, lib/constants, lib/media
     │      ──► usePrimaryWebRTC ──► lib/constants, lib/media
     │      ──► components/*     ──► lib/types, lib/constants
SecondaryView ──► lib/webrtc (answerOffer), lib/media (recorder), lib/detection (frame diff)
             ──► components/QrScanGate, InstallGuide
BOTH ──► @360/shared (events + payloads) ◄── server/src/sockets ◄── db/models
proctor ──► @360/shared + REST /api/sessions
```

Rules that keep this clean (post v3.5.30 refactor):
- `lib/` is **pure** — no React imports, no side effects.
- Hooks own behavior, **views own state**: every ref/setter a hook needs is passed in from the view (explicit, compiler-checked parameter objects).
- `@360/shared` is the single wire contract; both client and server compile against it. Adding an event = edit `events.ts` + `types.ts` + rebuild shared **before** either side.

## 4. Technology Stack

| Layer | Tech |
|---|---|
| Client | React 18, TypeScript, Vite, vite-plugin-pwa (`registerType:'prompt'`), @fontsource/inter (self-hosted) |
| CV | TensorFlow.js, COCO-SSD `lite_mobilenet_v2` (self-hosted, ~17.7 MB), @vladmandic/face-api tiny detector + 68-landmark tiny (~0.27 MB) |
| Media | WebRTC (6 STUN, ICE pool 10), MediaRecorder (webm vp9/vp8 fallback chain) |
| Transport | Socket.IO (rooms: `session:{sid}`, `proctors`), REST (Express) |
| Persistence | MySQL 8 via Sequelize; utf8mb4; native JSON column for event payloads |
| Ops | PM2 fork mode, nginx reverse proxy, PWA prompt-update + in-app version badge |

## 5. Deployment Topology

- Vite `base:'/360poc/'`; nginx serves web + proctor statics, proxies `/360poc/api/` → `:4000/api` and `/360poc/socket.io/` with WS upgrade headers.
- PWA precaches app shell only; navigateFallback excludes `/360poc/proctor`. Updates are **user-prompted** (never auto-reload mid-exam); `UpdateButton` drives skip-waiting; header shows `APP_VERSION` on both devices to visually confirm a deploy landed.
- PM2: single fork (Socket.IO cluster adapter deferred), `max_memory_restart 500M`, `min_uptime/max_restarts` crash-loop guard, `kill_timeout 10s` to flush recording streams.
- Live-server requirement: `client_max_body_size 100m` in the outer nginx block (scan blob upload).
- `DEPLOY_EXCLUDE.txt` guards secrets/artifacts on rsync (no git in this repo; versioned snapshots in `backups/`).

## 6. Security Model (PoC)

Authoritative list in [PROJECT_STATUS.md](PROJECT_STATUS.md). Summary: HMAC-signed 24 h session tokens verified at `SESSION_JOIN`; `RECORDING_CHUNK` validates authenticated `socket.data` (path-traversal fix v3.5.29); UUID-regex validation on file routes; everything else (endpoint auth, proctor auth, rate limits, server-owned thresholds, token-out-of-URL) is **deliberately deferred to the host exam-engine**.

## 7. Workflow Index

| Workflow | Document |
|---|---|
| Pairing (QR/URL, tokens, grace/unpair, repair) | [EVENT_FLOW.md](EVENT_FLOW.md) §3, [STATE_MACHINE.md](STATE_MACHINE.md) |
| 360° Room Scan (both devices, gates, aggregation) | [ROOM_SCAN.md](ROOM_SCAN.md) |
| Face Verification (dual-camera presence gate) | [AI_PIPELINE.md](AI_PIPELINE.md) §6 |
| Camera Angle Validation | [ANGLE_VALIDATION.md](ANGLE_VALIDATION.md) |
| Continuous Monitoring (exam) | [AI_PIPELINE.md](AI_PIPELINE.md) §7, [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md) |
| Violations, warnings, evidence, termination | [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md) |
| Recording pipeline | [EVENT_FLOW.md](EVENT_FLOW.md) §6 |
| Self-healing (frozen feed, phone resume, ICE restart) | [EVENT_FLOW.md](EVENT_FLOW.md) §7 |
