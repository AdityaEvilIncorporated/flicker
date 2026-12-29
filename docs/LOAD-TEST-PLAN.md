# Load Test Plan (Small Server)

Plan for load-testing Flicker on the small Google Cloud server in Mumbai (`asia-south1-a`) before moving off the 90-day trial credit or onboarding paying restaurants beyond the first pilot.

## Target Envelope

From `infra/cloud/create.sh`, `infra/server/setup.sh`, `infra/server/postgres.conf`, and `infra/server/systemd/`:

| Component | Limit / Setting |
|---|---|
| VM (target after trial) | `e2-micro` (2 shared vCPUs, 1 GB RAM, 1 GB `/swapfile`, 20 GB `pd-standard`) |
| VM (recommended during trial, per `docs/LAUNCH.md`) | `e2-medium` (run baseline here first, then re-run on `e2-micro` before day 80) |
| PostgreSQL 16 | `listen_addresses = ''` (Unix socket, peer auth), `max_connections = 40`, `shared_buffers = 128MB`, `effective_cache_size = 384MB`, `work_mem = 4MB`, `maintenance_work_mem = 32MB`, `max_parallel_workers_per_gather = 0`, `wal_compression = on` |
| API (`flicker-api`) | Single Node 24.24.0 process, `NODE_OPTIONS=--max-old-space-size=256`, `MemoryMax=450M`, `TimeoutStopSec=15` |
| Tunnel (`flicker-tunnel`) | `cloudflared 2026.12.2 --protocol quic`, `MemoryMax=150M` |
| Backup (`flicker-backup`) | Every 6 h (`05,11,17,23:00:00 UTC`), `Nice=10`, `IOSchedulingClass=idle`, `MemoryMax=300M`, `TimeoutStartSec=30min` |
| DB connection pools (`apps/api/src/start.ts`, `packages/db/src/connect.ts`) | `control` max 5, `data` max 5, `admin` max 2, `signup` max 2, `jobs` max 1 (when docks mounted), one more for cleaning up diner visits, plus Better Auth pool (default pool size) and backup connections |
| Built-in guardrails | Global IP limit: 120 req/min; signed-in caller: 300 req/min; diner IP: 3,000 req/min; `/api/health`: 60 req/min; default body: 64 KiB; data export: 1 concurrent globally (`503` + `Retry-After: 30`) |
| Edge quota (`docs/LAUNCH.md`) | Cloudflare Workers free plan: 100,000 req/day across all sites (plan $5/mo upgrade at 70,000/day) |

## Preconditions & Safety

- Run ONLY against a dedicated staging/trial VM or local replica with **made-up data** — never against production or real customer records.
- Do NOT run load tests from the VM itself (that steals CPU/RAM from the API and Postgres). Run `k6` or `autocannon` from a separate machine inside `asia-south1` or over the real Cloudflare preview link depending on the scenario.
- Test both paths separately:
  1. **Straight to the server** (measures Node + Postgres without Cloudflare or its daily quota). The server has no open port, so forward one first: `gcloud compute ssh flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --tunnel-through-iap -- -N -L 3000:127.0.0.1:3000`, then aim at `http://127.0.0.1:3000`. Google's tunnel adds its own delay: measure an idle `/api/health` first and subtract it. Send a different made-up `cf-connecting-ip` header for each pretend device and diner. Without it all requests count as one address and stop at 120 a minute.
  2. **End-to-end through Cloudflare Pages → Worker → VPC link → QUIC tunnel** (smaller rate, verifies proxy latency, header forwarding, SSE streaming, and no premature disconnects). Here the address cannot be made up, so stay under 120 requests a minute from each network for callers who are not signed in, and 300 for each sign-in.

## Seeded Dataset

Populate a realistic pilot-scale database before running scenarios:

- **20 restaurants (`tenants`)**, each with 1–2 outlets, 8 staff members (1 owner, 1 manager, 2 cashiers, 3 waiters, 1 kitchen), and 3 shared devices (`devices`).
- **Menu & notes data** (when docks are enabled): ~150 menu items, 20 categories, 50 compressed JPEG photos (30–50 KiB each), 200 customers per restaurant.
- **Activity & historical rows**: 10,000 `activity_log` rows and 5,000 offline sync records across the 20 tenants (to exercise RLS policies and index scans at realistic size, per `L-143`).

## Scenarios

| # | Scenario | Mix & Arrival Rate | Duration | Purpose |
|---|---|---|---|---|
| S1 | Baseline meal-hour steady state | 10 restaurants × 3 tills + 30 concurrent diner reads: 40 req/s total (65% GET read/switches/settings, 20% POST writes with unique `x-record-id`, 10% `/api/public/:code`, 5% `/api/health`) | 15 min | Confirm steady p95 latency, RSS stability, and zero swap thrashing |
| S2 | Peak dinner burst (3× surge) | Ramp 20 → 120 req/s over 2 min, hold 5 min, ramp down | 9 min | Find saturation point, connection pool wait time, and event-loop lag |
| S3 | Offline reconnect storm | 20 devices flush 25-record batches (`POST /api/sync`, ~40–50 KiB each) simultaneously after simulated outage | 2 min (3 waves) | Verify no duplicate writes, no 5xx spikes, memory stays under `MemoryMax=450M` |
| S4 | Live SSE fan-out | 100 staff `GET /api/live` connections across 20 tenants, then 500 diner ones as well, while generating 20 state-changing mutations/s. Limits: 10 per sign-in, 200 staff and 500 diners per restaurant, 5 per visit, 500 diners per address, 2,000 diners in all | 10 min | Measure memory per stream, recheck overhead, and graceful shutdown (`< 15s`) |
| S5 | Backup during meal-hour load | Run S1 steady state + trigger `sudo systemctl start flicker-backup` mid-run (with GCS upload mocked or targeting a test bucket) | 10 min | Verify `Nice=10` / `IOSchedulingClass=idle` / `MemoryMax=300M` keep API p95 within SLO and avoid OOM |
| S6 | Export contention | Run S1 + fire 3 simultaneous `POST /api/export` requests (2 owners + 1 repeat) | 5 min | Confirm exactly 1 returns `200`, others return `503` with `Retry-After: 30`, no temp files leaked in `/tmp`, API latency stays healthy |
| S7 | Public site + legal KV fallback | 50 req/s against `/`, `/features`, `/privacy` (static + legal Pages Function); stop `flicker-api` mid-run for 2 min | 5 min | Confirm legal pages continue serving `200` from KV copy while API is down |
| S8 | Hostile rate-limit & memory abuse | Send 1,000 req/min from 1 IP, 100 KiB bodies, slow/stalled SSE readers, and repeated `POST /api/health` | 5 min | Confirm `429`/`413` responses, bounded rate-limit map, stalled SSE clients dropped, no OOM or crash |

## Pass / Fail SLOs

| Metric | Pass threshold (`e2-micro`) | Fail / action trigger |
|---|---|---|
| API reads p95 / p99 | ≤ 150 ms / ≤ 400 ms | p95 > 300 ms |
| API writes p95 / p99 | ≤ 250 ms / ≤ 600 ms | p95 > 500 ms |
| 5xx error rate (excluding deliberate `503` on concurrent export / outage test) | < 0.1% | ≥ 0.5% |
| `flicker-api` RSS memory | ≤ 300 MB steady, ≤ 380 MB peak (below `450M` cgroup cap) | Hits `420 MB` or OOM restart |
| `flicker-tunnel` RSS memory | ≤ 80 MB steady (below `150M` cap) | > 120 MB or disconnects |
| `flicker-backup` RSS & API impact | Backup ≤ 250 MB; API p95 increase ≤ 25% during dump | OOM or API p95 > 500 ms |
| Swap usage | < 100 MB during S1; no sustained swap-in/out thrashing | Sustained `si`/`so` > 0 |
| Postgres active connections | Peak ≤ 28 / 40 | ≥ 35 / 40 or `connectionTimeoutMillis` errors |
| Node event-loop lag p99 | ≤ 50 ms | > 150 ms |
| Graceful shutdown with all SSE streams of S4 | Clean stop in ≤ 5 s (below `15s` systemd limit) | Killed by SIGKILL |
| Duplicate or lost sync records (S3) | Exactly 0 duplicates, 0 lost | Any mismatch |
| Cross-tenant data leaks | Exactly 0 | Any leak is a stop-ship blocker |

## Monitoring Commands During Run

Collect every 5 s on the server (or via a non-intrusive shell loop):

- `systemctl status flicker-api flicker-tunnel postgresql@16-main` (watch `NRestarts` and cgroup memory)
- `systemd-cgtop --iterations=1 --batch`
- `vmstat 5` (watch `r`, `free`, `si`, `so`, `wa`, `id`)
- `sudo -u postgres psql -c "SELECT state, count(*) FROM pg_stat_activity GROUP BY state;"`
- `sudo flicker status` (before and after each scenario)
- `journalctl -u flicker-api --since '15 min ago' | grep -E 'http\.error|server\.error'` (verify zero leaked values per `L-039`)

## Sizing Decision Matrix (Before Day 80)

| Outcome on `e2-micro` | Decision |
|---|---|
| Passes S1–S8 with headroom (RSS < 300 MB, p95 < 150 ms, no swap thrash) | Move to `e2-micro` before day 80 (~₹1,300/month with tax). Re-test when approaching 10 active restaurants or after adding D03 Billing + D06 Kitchen. |
| Passes S1, struggles in S2 or S5 (memory near 450 MB or CPU steal) | Upgrade to `e2-small` (2 GB RAM) and re-run S2/S5. Confirm cost with the owner before changing (`AGENTS.md` budget rule). |
| Fails S1 steady state or hits `max_connections` | Investigate slow RLS/query plans first (`L-077`, `EXPLAIN ANALYZE` as `flicker_app`), then consider `e2-medium` or adding PgBouncer (revisiting `D-012`). |
| Daily Cloudflare Worker requests cross 70,000/day | Move Cloudflare Workers to the $5/month paid plan (`docs/LAUNCH.md`). |

## Running the Test Sequence

1. Provision `e2-medium` during the trial: `FLICKER_PROJECT=<id> FLICKER_MACHINE=e2-medium bash infra/cloud/create.sh`
2. Complete `docs/LAUNCH.md` steps C1–C5 and seed the synthetic dataset.
3. Run S1 → S8 on `e2-medium` and record baseline metrics.
4. Stop the server, resize to `e2-micro`:
   `gcloud compute instances stop flicker --project "$FLICKER_PROJECT" --zone asia-south1-a`
   `gcloud compute instances set-machine-type flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --machine-type e2-micro`
   `gcloud compute instances start flicker --project "$FLICKER_PROJECT" --zone asia-south1-a`
5. Wait for `sudo flicker status` to show all services active and repeat S1 → S8.
6. Record results and delete the synthetic load-test data (or rebuild fresh before the first real restaurant).
