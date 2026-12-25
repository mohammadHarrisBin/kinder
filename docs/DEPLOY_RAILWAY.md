# Deploy the site online (Railway, free)

This guide puts the Kinder website online at a public HTTPS address for $0, with the
waitlist stored on a persistent disk.

Status: **testnet only, unaudited, no real money.** The bot is not started on this host.

## Why Railway and not Render free

Free hosts mostly use a throw-away disk. The site keeps its waitlist in one SQLite file,
so the disk must survive restarts.

| Host | Free disk | Waitlist on free |
| --- | --- | --- |
| Render free web service | No persistent disk. Free Postgres expires 30 days after you create it. | Signups are lost on restart or sleep. |
| Railway free plan | 1 volume, 0.5 GB. Kept through restarts, sleep and deploys. | Safe. No card needed. |

So Kinder uses the `Dockerfile` that is already in the repo, plus one Railway volume
mounted at `/data`.

## What runs on the host

- The Next.js site and API: `/`, `/early`, `/registry`, `/demo`, `/api/status`,
  `/api/health`, `/api/waitlist`.
- The bot does **not** run. `scripts/start-all.mjs` starts the website only when
  `KINDER_BOT_SECRET` is not set. The bot stays off (dry run / paused as before).
- The database file is `/data/kinder.db` (`KINDER_DB_PATH` is set in the `Dockerfile`).
- On a fresh disk the site loads the public test rows (the Base Sepolia test position,
  the three fork-test receipts, the last bot heartbeat) from `db/seed/public-seed.json`.
  Existing rows are kept, so waitlist signups are never overwritten.

## One-time setup (about 3 minutes)

1. Open <https://railway.com> and sign in with GitHub.
2. Click **New Project** -> **Deploy from GitHub repo** -> allow Railway to read the
   repository if asked -> choose **`mohammadHarrisBin/kinder`**.
   Railway finds the `Dockerfile` and builds it. The first build takes a few minutes.
3. Open the service -> **Settings** -> **Volumes** -> **Add Volume**, mount path
   `/data`. Wait for the redeploy. Without this volume the waitlist is lost on restart.
4. Open **Settings** -> **Networking** -> **Generate Domain** (public HTTPS address on
   `*.up.railway.app`). Open it: the landing page, receipts and `/early` waitlist work.
5. Optional: **Variables** -> add `BASE_SEPOLIA_RPC_URL` =
   `https://sepolia.base.org`. The site already defaults to this public RPC, so it is
   only needed if you want your own RPC later.

Do not add `KINDER_BOT_SECRET`, `BOT_PRIVATE_KEY` or any other secret to this service.
Only the website runs here.

## Free plan rules (read before launch)

- Free plan: **$5 of usage each month, no card**. When the $5 is used up, the service
  stops until the next month; the volume and its data are kept.
- Free services sleep after 5 to 10 minutes without outbound traffic and wake on the
  next request (first load after sleep takes about a minute).
- New accounts start on a 30-day Trial (higher limits, no sleep, one-time $5). After the
  Trial ends, open <https://railway.com/workspace/plans>, switch to **Free**, and
  redeploy. Railway deletes Trial volumes 30 days after the Trial credit expires, so
  do not skip this switch.
- Free plan has no custom domain on container services. When you buy a domain, either
  upgrade to Hobby ($5/month, includes $5 usage) or move the image to a host that
  allows custom domains with a disk.

## Check the deployment

```bash
curl -s https://YOUR-APP.up.railway.app/api/health
# {"ok":true,"status":"ok","database":"ok","positionsWatched":1,"liquidationsDone":3,...}

curl -s https://YOUR-APP.up.railway.app/api/waitlist
# {"count":N}
```

- `database` must be `"ok"`. `bot.alive` is `false`: the bot is off on this host.
- Join the waitlist on `/early` once, then reload and check the count went up.
- Sleep check: wait 15 minutes, open the site again (it wakes in about a minute), and
  confirm the count is still there.

## Backup and restore the waitlist

The whole database is one file on the volume: `/data/kinder.db` (plus `-wal`/`-shm`
while it runs). If your plan allows Railway CLI shell access (`railway ssh`), copy
`/data/kinder.db` to your machine now and then. A safe copy is the file plus the two
sidecar files, or stop the service first and copy the single file.

Restore: put the file back at `/data/kinder.db` on the volume and restart the service.

## Homemade host instead (Docker Compose)

The same image runs site and bot together with a named volume; see `docker-compose.yml`
and `docs/RUNBOOK.md`.

## Files used by this deploy

- `Dockerfile` (builds the site, copies `data/` for `/demo`, seeds the public rows)
- `scripts/start-all.mjs` (site; bot only when `KINDER_BOT_SECRET` is set)
- `scripts/db-seed-public.mjs` and `db/seed/public-seed.json` (public test rows)
- `db/`, `config/`, `bot/`, `deployments/` (runtime files copied into the image)
