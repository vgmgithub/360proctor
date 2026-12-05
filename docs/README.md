# Sify 360° Proctor — Documentation Index

**Quick start for next session:** Read this guide first, then pick the docs you need.

---

## 📚 Documentation Files

### 1. **PROJECT_STATUS.md** — Start here! ⭐
**What:** Complete overview of what's been built, architecture, all features  
**Who:** Anyone starting a new session, want to understand what exists  
**Read time:** 15–20 min  
**Contents:**
- Project overview & versions (v1 → v3.3)
- Tech stack
- What's implemented
- Socket event flow
- Deployment paths
- Testing checklist

**👉 Start with this if:** You're new to the project and need the big picture.

---

### 2. **CAPACITY.md** — Scaling & Performance ⚡
**What:** How many users can this system handle? Where are the bottlenecks?  
**Who:** Ops, DevOps, anyone deploying at scale  
**Read time:** 10–15 min  
**Contents:**
- Per-user resource usage
- Bottleneck analysis (network, disk, RAM, database)
- Capacity by scenario (school, university, enterprise)
- How to increase capacity (quick wins, medium-term, long-term)
- Storage growth projections
- Performance tuning checklist

**👉 Start with this if:** You need to scale beyond 100 users, or want to understand infrastructure limits.

---

### 3. **../../architecture.md** — Technical Design 🏗️
**What:** High-level system architecture, design decisions, key files  
**Who:** Developers, architects, anyone diving into code  
**Read time:** 10 min  
**Contents:**
- Project objective
- Stack overview
- Pairing flow
- Secondary state flow
- Deploy paths
- Key files index

**👉 Start with this if:** You're diving into the code or making architectural changes.

---

### 4. **../../changes.md** — Changelog & Revert Guide 📝
**What:** What changed in each version? How to revert?  
**Who:** Anyone troubleshooting or rolling back changes  
**Read time:** 5–10 min (skim for your version)  
**Contents:**
- v1 through v3.3 changes (one entry per version)
- Files changed per version
- What each version fixes / adds
- Revert instructions (copy from backups/)

**👉 Start with this if:** You need to revert to a prior version, or understand what changed between versions.

---

## 🔍 Quick Navigation by Role

### I'm a **developer** (writing code)
1. Start with **PROJECT_STATUS.md** (understand what exists)
2. Read **architecture.md** (understand design)
3. Check **changes.md** for your version (what to expect)
4. Dive into code: start at `apps/web/src/App.tsx` or `server/src/index.ts`

### I'm **DevOps** (deploying & scaling)
1. Start with **CAPACITY.md** (understand current limits)
2. Read **PROJECT_STATUS.md** section "Deployment Architecture"
3. Check **changes.md** for what's changed since last deployment
4. Reference **../../env_setup.md** for credentials, MySQL setup

### I'm a **tester** (QA / testing)
1. Start with **PROJECT_STATUS.md** section "Testing Checklist"
2. Read **CAPACITY.md** for expected performance metrics
3. Check **changes.md** for what's new to test
4. Reference "Key Features Implemented" in PROJECT_STATUS.md

### I'm **troubleshooting** an issue
1. Check **changes.md** — was this working before? When did it break?
2. Read **CAPACITY.md** — is it a scaling/performance issue?
3. Check **PROJECT_STATUS.md** section "Known Limitations"
4. If still stuck, look at `backups/` to revert to prior version

---

## 📂 File Map

```
360/
├── docs/                     ← You are here
│   ├── README.md            ← This file
│   ├── PROJECT_STATUS.md    ← What's been built
│   ├── CAPACITY.md          ← How many users? Scaling analysis
│   └── (add more as needed)
│
├── architecture.md          ← Technical design
├── changes.md               ← Changelog v1 → v3.3
├── backups/                 ← Snapshots before each version
│   ├── 2026-06-05_v1_qr-in-pwa/
│   ├── 2026-06-05_v2_pwa-guard/
│   └── 2026-06-05_v3_angle-gaze/
│
├── env_setup.md             ← MySQL credentials, paths
└── ... (rest of repo)
```

---

## 🚀 Common Tasks

### "I need to revert to a prior version"
1. Go to `changes.md`
2. Find your target version
3. Follow "Revert:" instructions (copy from `backups/` folder)
4. Rebuild (`npm run build`)
5. Redeploy

### "System is slow / can't handle more users"
1. Read `CAPACITY.md` → identify bottleneck
2. Follow "How to Increase Capacity" recommendations
3. Benchmark before + after

### "I'm adding a new feature"
1. Read `PROJECT_STATUS.md` → understand socket events, states, flow
2. Check `architecture.md` → understand design patterns
3. Check `changes.md` → see how prior features were implemented
4. Code in `apps/web/src/App.tsx` or `server/src/`
5. Build, test, then document in `changes.md` (next version)

### "I'm deploying to production"
1. Read `CAPACITY.md` → ensure infrastructure is adequate
2. Read `PROJECT_STATUS.md` → "Deployment Architecture"
3. Check `env_setup.md` → ensure credentials are set
4. Test in staging first (safety: use `backups/` to revert if needed)
5. Document the deploy in `changes.md`

---

## 📋 Checklist for Next Session

- [ ] Read **PROJECT_STATUS.md** (understand scope)
- [ ] Read **architecture.md** (understand design)
- [ ] Skim **changes.md** (know what versions exist)
- [ ] Check **CAPACITY.md** if scaling needed
- [ ] Run the app locally (`npm run dev` in apps/web)
- [ ] Test pairing flow (primary → QR → secondary)
- [ ] Check backups/ exist (snapshots are safe to restore from)

---

## 🆘 Need Help?

- **"What does `<component>` do?"** → Check `architecture.md` + grep in code
- **"When was `<feature>` added?"** → Check `changes.md`
- **"How do I revert?"** → Check `changes.md` revert instructions
- **"Can the system handle N users?"** → Check `CAPACITY.md` scenarios
- **"What changed in v3.3?"** → Check `changes.md` v3.3 entry

---

## 📅 Version History at a Glance

| Version | Date | Focus | Status |
|---|---|---|---|
| **v1** | 2026-06-05 | In-app QR scanner | ✅ Complete |
| **v2** | 2026-06-05 | PWA enforcement | ✅ Complete |
| **v3** | 2026-06-05 | Angle + gaze detection | ✅ Complete |
| **v3.2** | 2026-06-05 | Gaze optimization | ✅ Complete |
| **v3.3** | 2026-06-05 | Scan motion detection | ✅ Complete |

---

## 🔐 Sensitive Information

- `.env` file: **NOT in repo** — ask for credentials separately
- `env_setup.md` in root: Contains path references (safe to read)
- Server secrets: Ask session lead for access

---

## 👋 Session Handoff Notes

This documentation was created on **2026-06-05** at the end of a v1→v3.3 implementation sprint. All features are tested and working. The next session should:

1. Read this docs folder
2. Understand current capacity limits (100 concurrent users)
3. Plan scaling strategy if needed
4. Add any new features with confidence that prior versions can be reverted

**Safe to deploy:** All versions have backups. Can revert anytime.

**Key insight:** As a **PoC**, the system *handles* 80–100 concurrent users before network bandwidth and disk I/O become the bottlenecks (not code). This is a **demo-capacity** statement, not a production-readiness or security claim — see `PROJECT_STATUS.md` → "Scope". Production hardening (auth, server-side rule enforcement, rate limiting, MySQL upgrade) is deferred to the host application this PoC will be integrated into.

---

**Created by:** Session ending 2026-06-05  
**For:** Next session starting after  
**Questions?** Refer to relevant doc above, or ask session lead for context.
