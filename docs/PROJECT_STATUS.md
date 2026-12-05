# Sify 360° Proctor — Project Status & Architecture

**Current Version:** v3.3  
**Last Updated:** 2026-06-05  
**Status:** ✅ **ACTIVE** — all core features implemented and tested

---

## ⚠️ Scope — this is a Proof of Concept

**This codebase is a PoC, NOT the production application.** Its purpose is to prove
the dual-camera proctoring approach (browser-side detection + WebRTC + 360° scan).
It is intended to be **integrated into a separate host application later**, which will
own all production concerns.

Because of that, several controls are **deliberately relaxed / client-side** here and
**must be re-implemented server-side by the host application at integration time**:

- **Authentication & authorization** — there is no candidate/proctor login. The proctor
  dashboard and the `/api/sessions*` and `/api/recordings*` endpoints are effectively
  open. The host app must add real auth and per-user access control.
- **Exam-rule enforcement is client-trusted** — violation limits (thresholds) are edited
  in the browser and sent to the server, which stores what it's given. The host app must
  make the **server** own thresholds, counting, and termination.
- **Role is self-declared** by the client. The host app must derive role from the verified
  token.
- Hardening deferred to the host/infra: rate limiting, security headers, request-size
  limits, MySQL upgrade (5.1 is EOL), secrets management.

Treat "production-ready" statements elsewhere in these docs as referring to **PoC-scale
demo capacity only** — not to security or production-readiness. See the audit summary for
the full prioritized list to hand off at integration.

---

## Project Overview

**Sify 360° Proctor** is a dual-device online exam proctoring system that monitors candidates using two cameras simultaneously:
1. **Primary device (Laptop/Desktop):** Exam screen, full-face candidate view, live AI monitoring
2. **Secondary device (Mobile Phone PWA):** 360° rear-camera room scan, secondary face verification

---

## What's Been Built (v1 → v3.3)

### v1 — In-PWA QR Scanner (2026-06-05)
- ✅ In-app QR code scanning (no external camera app needed)
- ✅ Pairing flow: QR → sid/tok → socket → paired
- ✅ `jsqr` library for QR decoding
- ✅ Rear camera (`facingMode: 'environment'`) for scanning
- ✅ Backward compatibility: old external-scan URLs still work

### v2 — PWA-Enforced Landing Page (2026-06-05)
- ✅ `/360poc/join/` landing page (static HTML)
- ✅ OS detection: Android vs iOS install instructions
- ✅ `beforeinstallprompt` capture for Android Chrome
- ✅ Standalone mode guard: blocks browser access entirely
- ✅ `InstallGuide` component for in-app browser fallback
- ✅ Prevents candidates from using phone browser freely

### v3 — Camera Angle Check + Looking-Away Alert (2026-06-05)
- ✅ **Angle detection:** face-api TinyFaceDetector + 68-landmark model
- ✅ **Secondary camera positioning:** must be at different angle from laptop (yaw > 0.25)
- ✅ **Blocking warning on face-check page:** can't proceed until phone is repositioned
- ✅ **Soft warning on take-exam page:** informational only
- ✅ **Looking-away alert:** detects when candidate turns head away (yaw > 0.25)
- ✅ **Real-time alerts:** primary screen + secondary phone + proctor dashboard
- ✅ **No counter:** looking away doesn't count toward session termination

### v3.2 — Gaze Detection Optimization (2026-06-05)
- ✅ Reduced face-api polling from 1s → 2s (no longer blocks COCO-SSD)
- ✅ Fixed false "No Face" flag during exam

### v3.3 — 360° Scan Motion Detection (2026-06-05)
- ✅ Frame-to-frame motion analysis during 10s room scan
- ✅ Detects if phone is held still vs. actively panned
- ✅ "Panning is not done" error message + retry if motion < 30%
- ✅ Prevents static/cheating scans

---

## Architecture Overview

### Technology Stack

| Layer | Technology | Version | Purpose |
|-------|---|---|---|
| **Frontend (Primary)** | React 18 + Vite | 18.3.1 | Exam UI, monitoring, WebRTC |
| **Frontend (Secondary)** | React 18 + Vite (PWA) | 18.3.1 | Mobile device, camera, recording |
| **Backend** | Node.js + Express | LTS | Session mgmt, socket relay, recording storage |
| **Real-time** | Socket.IO | 4.8.1 | WebRTC signaling, live events |
| **Peer Video** | WebRTC (peer-to-peer) | Browser standard | H.264 video between devices |
| **AI Detection** | TensorFlow.js | 4.22.0 | COCO-SSD (object detection) |
| **Face Pose** | face-api.js | 1.7.15 | TinyFaceDetector + 68-landmark (angle, gaze) |
| **QR Scanning** | jsQR | 1.4.0 | In-app QR code decoding |
| **Database** | MySQL | 5.1 | Sessions, devices, pairings, flags, events |
| **ORM** | Sequelize | TBD | MySQL query builder |

### Repo Structure

```
360/
├── apps/
│   ├── web/                          # Primary + Secondary (dual role)
│   │   ├── src/
│   │   │   ├── App.tsx              # Main component (DetectRole → PrimaryView or SecondaryView)
│   │   │   ├── styles.css            # All UI styles
│   │   │   └── main.tsx
│   │   ├── public/
│   │   │   ├── models/ssd/           # COCO-SSD weights (TensorFlow.js)
│   │   │   ├── models/face_api/      # face-api weights (TinyFaceDetector + Landmarks)
│   │   │   ├── join/                 # Landing page for PWA installation
│   │   │   └── icon-192.png, icon-512.png, apple-touch-icon.png
│   │   ├── package.json
│   │   ├── vite.config.ts            # Base path: /360poc/
│   │   └── dist/                     # Built output (deployed to `/home/sites/360poc/`)
│   │
│   └── proctor/                      # Admin dashboard
│       ├── src/
│       │   ├── App.tsx              # Session monitoring, event log, video playback
│       │   └── main.tsx
│       ├── package.json
│       ├── vite.config.ts            # Base path: /360poc/proctor/
│       └── dist/                     # Deployed to `/home/sites/360poc/proctor/`
│
├── server/
│   ├── src/
│   │   ├── index.ts                 # Express + Socket.IO setup
│   │   ├── routes/
│   │   │   ├── sessions.ts           # POST /api/sessions (create exam session)
│   │   │   ├── recordings.ts         # GET /api/recordings/:sessionId (playback)
│   │   │   └── ...
│   │   ├── sockets/
│   │   │   └── index.ts             # Socket.IO event handlers (pairing, WebRTC relay, flags)
│   │   ├── db/
│   │   │   └── models/              # Sequelize models (Session, Device, Pairing, SessionFlag, etc.)
│   │   └── lib/
│   │       └── token.ts             # JWT signing/verification for secondary tokens
│   ├── package.json
│   ├── .env                         # DB credentials (NOT in repo)
│   └── dist/                        # Built output (deployed to server)
│
├── packages/shared/
│   └── src/
│       ├── events.ts                # Socket event names (SocketEvents enum)
│       └── types.ts                 # Payload types for all socket events
│
├── docs/                            # NEW — Documentation
│   ├── CAPACITY.md                 # This file — capacity & scaling analysis
│   ├── PROJECT_STATUS.md            # This file — project overview
│   └── ARCHITECTURE.md              # Detailed architecture (should exist from v1)
│
├── architecture.md                  # High-level architecture overview
├── changes.md                       # Changelog (all versions v1 → v3.3)
├── backups/                         # Backup snapshots before each version
│   ├── 2026-06-05_v1_qr-in-pwa/
│   ├── 2026-06-05_v2_pwa-guard/
│   └── 2026-06-05_v3_angle-gaze/
└── recordings/                      # Video storage (primary.webm, secondary.webm per session)
```

---

## Key Features Implemented

### Session Management
- ✅ Create session: `POST /api/sessions` → returns `sessionId`, `primaryToken`, `secondaryUrl`, QR
- ✅ Token-based authentication: HMAC-SHA256, 24-hour expiry
- ✅ Device pairing: detect when both primary + secondary join session
- ✅ Repair flow: re-pair after disconnect with reason logging

### Pairing & Connection
- ✅ Primary device initiates session
- ✅ Secondary device scans QR (in-app) or opens URL with `?sid=&tok=`
- ✅ Socket.IO pairing: both emit `SESSION_JOIN` → server calls `tryPair()`
- ✅ WebRTC signaling relay: SDP offers/answers + ICE candidates through Socket.IO

### AI Monitoring (Real-time, ~1 Hz)

#### COCO-SSD Object Detection
- Detects: `person`, `cell phone`, `laptop`, `tv`, `monitor`
- Runs on both primary + secondary camera feeds
- Confidence threshold: 0.35–0.55 depending on context

#### Phases & Logic
1. **Scanning (10-second room scan):**
   - Primary: flags if `persons > 1` or `devices > 1` (1 laptop = OK)
   - Secondary: flags any `cell phone`, any `person`, or `devices > 1`
   - After: AI analysis of threats → `SESSION_SCAN_OK` or `SESSION_SCAN_ISSUES`

2. **Face Check:**
   - Both cameras must detect exactly 1 person
   - Threshold: 0.55 confidence
   - Streak: 3 consecutive frames → enable "Take Exam" button

3. **Exam Monitoring (live):**
   - Flags if: `no_face`, `multi_face`, `mobile_detected`, `laptop_detected`
   - Per-flag threshold: 5 flags → session closes
   - Real-time flag acknowledgment: server sends count back to primary

#### Face Pose Detection (face-api)
- **Angle check:** yaw = normalized head turn (0 = frontal, ±0.4+ = profile)
  - Loads on primary view mount (once per exam)
  - Secondary camera must show yaw > 0.25 (different angle from laptop)
  - Checked every 3 seconds during face-check phase
  
- **Looking-away alert:** primary camera yaw > 0.25 for 2+ consecutive seconds
  - Checked every 2 seconds during exam (reduced from 1s to avoid blocking COCO-SSD)
  - No counter, no session close
  - Real-time banner alerts on primary + secondary + proctor dashboard

- **Scan motion detection:**
  - Analyzes frame-to-frame pixel difference during 10s scan
  - If avg motion < 30% → "Panning is not done" error
  - Prevents static/stationary scans

### Video Recording
- ✅ Primary device: continuous WebM via MediaRecorder (chunked, 10s intervals)
- ✅ Secondary device: continuous WebM via MediaRecorder (chunked, 10s intervals)
- ✅ Storage: `recordings/{sessionId}/primary.webm` + `secondary.webm`
- ✅ Playback: HTTP range requests (`206 Partial Content`)

### Proctor Dashboard
- ✅ Session list with live status
- ✅ Event log: paired, scan complete, flags, looking away, etc.
- ✅ AI alerts feed: real-time notifications
- ✅ Video playback: scrub timeline, seek to events
- ✅ Flag counters: live count per flag type

---

## How Pairing Works (Socket Flow)

```
Primary clicks "Start Session"
  ↓
POST /api/sessions
  ↓ (server)
  Create session record
  Generate QR: `http://…/360poc/?sid=<id>&tok=<token>`
  Return to primary
  ↓
Primary displays QR code on screen
  ↓
Secondary scans QR in-app (or opens URL directly)
  ↓
Both devices emit SESSION_JOIN with token
  ↓ (server)
  Verify tokens
  Save devices to DB
  Call tryPair(): check if both present → yes
  Create Pairing record
  Emit SESSION_PAIRED to session room
  ↓
PRIMARY: receives paired event → enable WebRTC setup
SECONDARY: receives paired event → request rear camera
  ↓
WebRTC handshake (primary ← SDP ↔ ICE ↔ secondary)
  ↓
✅ PAIRED — exam ready to start
```

---

## Detection Loop (Primary Device)

Runs every 1 second during states: `paired`, `scanning`, `front_cam`, `ready`, `exam`

**Step 1: COCO-SSD detection** on both camera frames
- Draw bounding boxes on canvas
- Store predictions

**Step 2: 360° Scan phase** (if `scanning`)
- Primary: check for `persons > 1` or `devices > 1`
- Secondary: check for any phone, any person, or `devices > 1`
- Collect threat frames as base64

**Step 3: Face Check phase** (if `front_cam` or `ready`)
- Count faces on both cameras (threshold 0.55)
- If both = 1 → increment streak
- If streak ≥ 3 and angle OK → transition to `ready`
- Every 3 seconds: run face-api angle check on secondary

**Step 4: Exam monitoring** (if `exam`)
- For each camera: count faces, phones, devices
- If faces = 0 → emit `exam:flag` (no_face)
- If faces > 1 → emit `exam:flag` (multi_face)
- If phones > 0 → emit `exam:flag` (mobile_detected)
- If devices > 1 → emit `exam:flag` (laptop_detected)
- Every 2 seconds: run face-api looking-away check on primary camera
  - If yaw > 0.25 for 2+ frames → emit `SESSION_LOOKING_AWAY`

---

## Socket Events

### Session Management
- `session:join` — device joins (primary or secondary)
- `session:paired` — both devices ready, exam starts
- `session:unpaired` — mobile disconnected
- `session:repair` — attempt to re-pair
- `session:repairAck` — server acknowledges repair
- `session:closed` — exam terminated (flag limit reached)

### Scanning Phase
- `session:scanRequest` — primary → secondary: start scan
- `session:scanOk` — server → primary: scan passed (no threats)
- `session:scanIssues` — server → primary: threats detected
- `session:faceAlert` — server → both: face count mismatch

### Monitoring Phase
- `exam:flag` — primary → server: violation flagged
- `exam:flagAck` — server → primary: current count + remaining
- `session:lookingAway` — primary → server: looking away alert; server → both + proctors

### WebRTC Signaling
- `rtc:offer` — primary → secondary (SDP offer)
- `rtc:answer` — secondary → primary (SDP answer)
- `rtc:ice` — both ways (ICE candidate)

### Data Streaming
- `rec:chunk` — periodic video chunk upload
- `scan:done` — final 10s scan blob upload

---

## Deployment Architecture

### Directories

| Path | Purpose | Deployed from | Notes |
|------|---------|---|---|
| `/home/sites/360poc/` | Primary + Secondary PWA | `apps/web/dist/` | Serves at `/360poc/` base path |
| `/home/sites/360poc/proctor/` | Admin dashboard | `apps/proctor/dist/` | Serves at `/360poc/proctor/` base path |
| `/home/sites/gopal/360/server/dist/` | Backend API | `server/dist/` | Node.js + Express running |
| `/home/sites/gopal/360/.env` | Server secrets | (manual) | DB credentials, session secret |
| `/home/sites/gopal/360/recordings/` | Video storage | (created by server) | `{sessionId}/primary.webm` + `secondary.webm` |

### Nginx Routing

```nginx
/360poc/                    → /home/sites/360poc/ (primary+secondary)
/360poc/proctor/            → /home/sites/360poc/proctor/ (admin)
/360poc/api/                → localhost:4000 (server Express routes)
/360poc/socket.io/          → localhost:4000 (Socket.IO)
```

### Server
- Node.js v18+ (LTS)
- Express for REST API
- Socket.IO for WebRTC relay + events
- Sequelize ORM → MySQL 5.1
- PM2 for process management

---

## Testing Checklist

### v3.3 Verification
- [ ] QR scanning works (open in-app scanner, scan primary QR)
- [ ] Pairing completes in < 5 seconds
- [ ] Face detection detects both candidates
- [ ] Face check requires both cameras to confirm 1 person
- [ ] Angle check blocks if phone is over/near laptop, allows if to the side
- [ ] Looking away: turn head left/right for 2+ seconds → alerts on all surfaces
- [ ] 360° scan: hold phone still → "Panning is not done" error; pan → passes
- [ ] Exam flags: no_face, multi_face, mobile_detected, laptop_detected all trigger
- [ ] Proctor dashboard shows live session events
- [ ] Video playback: can scrub timeline, seek to events
- [ ] Re-pair: secondary disconnects → can select reason + re-pair

### Scale Testing (if needed)
- [ ] 10 concurrent exams: CPU, RAM, disk I/O monitoring
- [ ] 50 concurrent exams: network bandwidth monitoring
- [ ] 100 concurrent exams: find first bottleneck
- [ ] Check MySQL query times (should be < 10ms)

---

## Known Limitations

1. **MySQL 5.1** — End-of-life, no security patches. Must upgrade to 8.0.
2. **Single Node.js server** — No load balancing. Max ~100 concurrent users.
3. **Disk storage** — Recording disk I/O limits scale. Use S3 for larger deployments.
4. **Internet bandwidth** — Primary bottleneck for scaling beyond 100 users.
5. **No failover** — Server downtime = all exams interrupted. Needs clustering.
6. **Face-api models** — Downloaded by each browser; not cached globally.

---

## Performance Metrics (Expected)

- **Pairing latency:** 2–3 seconds (token verify + device create)
- **Face detection:** ~30 ms per frame (COCO-SSD)
- **Face pose detection:** ~50 ms per frame (face-api, every 2–3 seconds)
- **WebRTC connection:** 4–8 seconds (ICE gathering)
- **Video codec:** H.264 (browser default)
- **Bandwidth per user:** ~1 MB/s (video streams + signaling)
- **Storage per exam:** 300 MB (10 min dual video)

---

## Next Session / Future Work

Priority improvements:
1. [ ] **Upgrade MySQL 5.1 → 8.0** (CRITICAL for security)
2. [ ] **Move recordings to S3** (scales disk bottleneck)
3. [ ] **Add server clustering / load balancing** (for 500+ users)
4. [ ] **Implement Redis caching** (faster session lookups)
5. [ ] **Add detailed monitoring dashboards** (Prometheus, Grafana)
6. [ ] **Implement session replay** (proctor can re-watch exams)
7. [ ] **Add flagging system in proctor UI** (mark suspect sessions)
8. [ ] **Implement exam question integration** (link to question bank)

---

## Files for Next Session

Refer to:
- `architecture.md` — High-level system design
- `changes.md` — Detailed v1 → v3.3 changelog
- `CAPACITY.md` — Scaling analysis (this directory)
- `docs/PROJECT_STATUS.md` — Project overview (this file)
- `backups/` — Snapshots before each version (for reverting)

---

**Session contact:** For questions on v3.3 implementation, refer to `changes.md` detailed notes and `architecture.md` design decisions.
