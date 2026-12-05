# Capacity & Scalability Analysis — Sify 360° Proctoring

**Date:** 2026-06-05  
**Last Updated:** v3.3  
**Status:** Active proctoring system

---

## Executive Summary

**Current capacity: 80–100 concurrent exam sessions**

The system can safely handle 80–100 simultaneous students taking exams with current hardware. Bottleneck is **disk I/O** for video recording and **network bandwidth**. Database and Socket.IO are not constraints.

---

## Per-User Resource Usage (During 10-min exam)

| Resource | Per-user load | Unit |
|----------|---|---|
| **Bandwidth (up)** | 1.0 | MB/s |
| **Server RAM** | 15 | MB |
| **Disk write speed** | 1.0 | MB/s |
| **MySQL queries** | 0.5–1 | q/s |
| **Socket.IO events** | 2–5 | evt/s |
| **Storage per exam** | 300 | MB |

### Bandwidth breakdown
- Primary camera stream (H.264 video): **500 KB/s** (1280×720, 15 fps)
- Secondary camera stream (H.264 video): **500 KB/s** (1280×720, 15 fps)
- WebRTC signaling, events, detection data: **~20 KB/s**
- **Total per user: ~1.0 MB/s**

---

## Bottleneck Analysis

### 1. Network Bandwidth (PRIMARY BOTTLENECK)

**Calculation:** Total users = `Internet speed (Mbps) ÷ (Per-user MB/s × 8 bits)`

| Internet Speed | Max Concurrent Users | Notes |
|---|---|---|
| **10 Mbps** | 10–12 | Small office/school |
| **50 Mbps** | 50–60 | Common office fiber |
| **100 Mbps** | 100–120 | ✅ Current assumed speed |
| **500 Mbps** | 500–600 | Enterprise fiber |
| **1 Gbps** | 1000–1200 | Data center / ISP upgrade |

**Current assumption:** 100 Mbps upstream  
**Current limit from bandwidth:** **~100–120 concurrent users**

---

### 2. Disk I/O (SECOND BOTTLENECK)

Each exam writes 2 video files (primary + secondary). Total write speed: ~3 MB/s per exam.

| Disk Type | Write Speed | Max Concurrent | Notes |
|---|---|---|---|
| **HDD (7200 RPM)** | 50–80 MB/s | 15–25 | Slow, avoid |
| **SATA SSD** | 300–500 MB/s | 80–150 | ✅ Recommended |
| **NVMe SSD** | 2000–3500 MB/s | 600–1000 | High performance |

**Current assumption:** SATA SSD (likely)  
**Current limit from disk:** **~80–100 concurrent users**

---

### 3. Server RAM

Node.js process baseline: **~200 MB**  
Per active socket: **~15 MB**

| Total RAM | Max Sockets | Notes |
|---|---|---|
| **4 GB** | 250–300 | Small deployments |
| **8 GB** | 500–600 | ✅ Likely current |
| **16 GB** | 1000–1200 | Enterprise |
| **32 GB** | 2000–2500 | Large scale |

**Current assumption:** 8 GB  
**Current limit from RAM:** **~500–600 concurrent users**

---

### 4. Database (MySQL 5.1)

Query load per user: ~0.5–1 query/second  
Exam events: ~10 inserts per minute (sporadic flags)

**MySQL 5.1 capacity:** 1000+ queries/second  
**Current load:** ~50–100 q/s (100 users)  
**Database limit:** **NOT A BOTTLENECK** (huge headroom)

⚠️ **However:** MySQL 5.1 is end-of-life (unsupported since 2013). **Must upgrade to MySQL 8.0 or PostgreSQL for security.**

---

### 5. Socket.IO (Real-time events)

Per-socket events per second: 2–5  
Events per session (100 users): 200–500 evt/s

**Socket.IO capacity:** 10,000+ events/second on modern hardware  
**Current load:** ~200 e/s  
**Socket.IO limit:** **NOT A BOTTLENECK**

---

## Realistic Capacity by Scenario

### Scenario 1: School exam (limited bandwidth)
- **Internet:** 100 Mbps
- **Disk:** SATA SSD
- **Server RAM:** 8 GB
- **Expected capacity:** **80–100 concurrent students**

### Scenario 2: University exam (good infrastructure)
- **Internet:** 1 Gbps (fiber)
- **Disk:** NVMe SSD
- **Server RAM:** 16 GB
- **Expected capacity:** **500–800 concurrent students**

### Scenario 3: Large-scale platform (cloud)
- **Internet:** 10 Gbps (AWS/Azure egress)
- **Disk:** S3 or managed storage (unlimited)
- **Server RAM:** 32 GB + multi-instance load balancing
- **Expected capacity:** **5000+ concurrent students**

---

## Bottleneck Locations (Most to Least Constrained)

1. **Network bandwidth** — Hard limit, expensive to upgrade
2. **Disk I/O** — Moderate cost to upgrade (SSD vs. NVMe)
3. **Server RAM** — Cheap to upgrade ($300–1000)
4. **Socket.IO** — Massive headroom
5. **MySQL** — Massive headroom (upgrade for security, not capacity)

---

## How to Increase Capacity

### Quick wins (1–2 days):
- **Upgrade disk to NVMe SSD** — 2–3x improvement
  - Cost: $500–1000
  - Disk bottleneck: 80 → 250+ concurrent users
  - ROI: **Excellent**

- **Store recordings to S3/cloud** — Removes disk bottleneck entirely
  - Cost: $10–50/month
  - New bottleneck: Network bandwidth only
  - ROI: **Excellent** (simplifies scaling)

### Medium-term (1–2 weeks):
- **Upgrade internet to 1 Gbps** — 10x improvement
  - Cost: $100–300/month
  - New bottleneck: Disk I/O (unless using S3)
  - ROI: **Good**

- **Upgrade MySQL 5.1 → MySQL 8.0 / PostgreSQL** — Security fix, 2x performance
  - Cost: $0 (open source) to $200/month (managed)
  - Capacity impact: Minimal (not bottleneck) but **must do for security**
  - ROI: **Essential**

### Long-term (1–2 months):
- **Multi-server setup with load balancing**
  - 5× Node.js instances + 1× Load balancer + 1× MySQL cluster
  - Cost: $500–2000/month
  - Capacity: 500+ concurrent users
  - ROI: **Good** if expecting scale

---

## Current Infrastructure Assumptions

Based on typical deployment (`/home/sites/...` on Linode/DigitalOcean/similar):

- **Internet:** 100 Mbps shared
- **Disk:** SATA SSD (likely)
- **Server RAM:** 8 GB
- **Database:** MySQL 5.1 (shared hosting)
- **Load balancing:** None (single server)

**Resulting safe capacity:** **80–100 concurrent exams**

---

## Storage Growth Calculation

Per exam (10 min):
- Primary video: 150 MB
- Secondary video: 150 MB
- Total per exam: 300 MB

Growth projections:

| Exams/day | Monthly storage | Yearly storage | Notes |
|---|---|---|---|
| 10 exams/day | 90 GB | 1.1 TB | Small school |
| 100 exams/day | 900 GB | 11 TB | Medium university |
| 1000 exams/day | 9 TB | 110 TB | Large platform |

**Recommendation:** Use S3 / cloud storage for anything > 1TB/year. Cheaper and easier to scale than on-premise disks.

---

## Performance Tuning Checklist

- [ ] Enable gzip compression on Nginx
- [ ] Set appropriate WebRTC codec (VP8/VP9 for bandwidth, H.264 for quality)
- [ ] Tune MySQL buffer pool size (50% of RAM)
- [ ] Enable Redis caching for frequently-queried data
- [ ] Use CDN for static assets (models, icons, CSS)
- [ ] Monitor disk I/O during peak hours
- [ ] Monitor socket connections in production
- [ ] Set up alerting for bandwidth usage

---

## Next Steps

**If scaling beyond 100 concurrent users:**
1. Upgrade to NVMe SSD (immediate 2–3x gain)
2. Move recordings to S3 (eliminates disk bottleneck)
3. Upgrade internet to 1 Gbps (10x gain)
4. Add multi-server load balancing (unlimited scale)

**Critical (not optional):**
- [ ] Upgrade MySQL 5.1 → MySQL 8.0 (security)

---

## References

- Current deployment: `/home/sites/360poc/` (primary device web app)
- Server code: `server/` (Node.js + Socket.IO)
- Database: MySQL 5.1 (see `env_setup.md` for credentials)
- Video recording location: `/home/sites/gopal/360/recordings/`
