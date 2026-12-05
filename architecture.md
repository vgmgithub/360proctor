# 360° Proctor — Architecture & Objective

> Single source of truth for what this project is and how it fits together.
> Read this first instead of re-scanning the whole codebase.

## Objective

A **dual-device online exam proctoring POC**. A candidate takes an exam on their PC
(the **primary** device). Their phone (the **secondary** device) acts as a second
camera: it does a **360° room scan** (rear camera) to detect prohibited items
(extra people, phones, monitors) and then a **face check** + live monitoring
(front camera) during the exam. A **proctor** watches everything from an admin
dashboard. Object/person detection runs **in the browser** (no server GPU).

> **This is a proof of concept, not a standalone product.** It is meant to be
> **integrated into a separate host application** later. The host app owns production
> concerns that are intentionally out of scope here: authentication/authorization,
> **server-side enforcement of exam rules** (thresholds, counting, termination — today
> the client is trusted), and infra hardening. See `docs/PROJECT_STATUS.md` → "Scope".

## Roles & apps

| Role | App | What it is |
|------|-----|-----------|
| Primary | `apps/web` → `PrimaryView` | Exam PC web app. Creates the session, shows the pairing QR, drives the step flow, runs AI checks, takes the exam. |
| Secondary | `apps/web` → `SecondaryView` | Candidate's phone PWA. Rear cam for 360° scan, front cam for face check + live stream. |
| Proctor | `apps/proctor` | Admin dashboard. Live session list, event log, AI alerts, recordings. No token needed. |

> Note: primary and secondary are **the same app** (`apps/web/src/App.tsx`), split at
> runtime by `detectRole()` (URL params / viewport / standalone display-mode).

## Stack

- **Monorepo:** npm workspaces — `apps/web`, `apps/proctor`, `server/`, `packages/shared`.
- **Frontends:** React 18 + Vite + TypeScript.
- **Server:** Node + Express + Socket.IO + Sequelize → **MySQL 5.1**.
- **Shared:** `packages/shared` exports socket event names (`SocketEvents`) + payload types — used by both ends so events never drift.
- **Browser AI:** COCO-SSD (`@tensorflow-models/coco-ssd`) on TF.js. Model is **self-hosted** at `apps/web/public/models/ssd/` (served from `/360poc/models/ssd/`) — no Google CDN dependency.
- **QR generation:** `qrcode` (server-side).

## Pairing flow (how the two devices connect)

1. Primary calls `POST /api/sessions` (`server/src/routes/sessions.ts`). Server issues
   `sessionId` (UUID), a `secondaryToken` (HMAC-SHA256, 24 h expiry), and a QR (`qrcode`)
   that encodes the URL `…/360poc/?sid=<id>&tok=<token>`.
2. Secondary obtains `sid`+`tok` — either from that URL (external camera scan, old flow)
   **or** by scanning the QR with the **in-app scanner** (`QrScanGate` in `SecondaryView`).
3. Both devices emit `session:join` with their token → server `tryPair()`
   (`server/src/sockets/index.ts`) creates a `Pairing` row and emits `session:paired`
   to room `session:{id}`.
4. WebRTC offer/answer/ICE are relayed over that same room (`rtc:offer` / `rtc:answer` / `rtc:ice`).

## State flows (SecondaryView)

- **Pairing:** `connecting → pairing → active` (`error` on invalid token).
- **Camera:** `idle → requesting → active` (`denied` / `no_https` / `error`).
- **Scan:** `waiting → scanning → uploading → (issues | front_cam) → monitoring`.

Primary step bar: `Pair Mobile → 360° Scan → AI Check → Face Check → Take Exam`.

## Deployment

| Artifact | Build output | Deploy to (server) |
|----------|--------------|--------------------|
| Web (primary+secondary) | `apps/web/dist/` | `/home/sites/360poc/` |
| Proctor dashboard | `apps/proctor/dist/` | `/home/sites/360poc/proctor/` |
| Server | `server/dist/` | `/home/sites/gopal/360/server/dist/` |

- Base paths: `/360poc/` (web, PWA scope) and `/360poc/proctor/` (admin).
- **Nginx** terminates TLS and proxies `/360poc/socket.io/` and `/360poc/api/` → `localhost:4000`
  (needs `proxy_http_version 1.1` + `Upgrade`/`Connection "upgrade"` headers for WebSocket).
- `apps/web` is a **PWA** (vite-plugin-pwa, autoUpdate). After deploy, unregister the old
  service worker / hard-refresh (Ctrl+Shift+R) to clear the cached bundle.
- Deploy is **manual file copy** (no CI). Do **not** upload `backups/`.

## Key files index

| Path | Purpose |
|------|---------|
| `apps/web/src/App.tsx` | Primary + Secondary views (role-split). Camera, WebRTC, AI detection, QR scan gate. |
| `apps/web/src/socket.ts` | `createSocket(role)` client factory. |
| `apps/web/vite.config.ts` | Base path `/360poc/` + PWA manifest/SW config. |
| `apps/web/public/models/ssd/` | Self-hosted COCO-SSD model weights. |
| `apps/proctor/src/App.tsx` | Admin dashboard. |
| `server/src/routes/sessions.ts` | `POST /api/sessions` — session + token + QR generation. |
| `server/src/sockets/index.ts` | Socket.IO handlers, `tryPair()`, signaling relay. |
| `packages/shared` | `SocketEvents` + payload types shared by all ends. |

## Security note

Real DB credentials (`360user` / production password) live **only** in
`/home/sites/gopal/360/.env` on the server. They must **never** be committed to the
repo, this file, or any backup snapshot.
