# Deploy the site online (Render, free)

This guide puts the Kinder website online on Render's free web service with the
`render.yaml` blueprint in the repo root, and makes the waitlist durable with a free
Postgres database (Neon, no card).

Status: **testnet only, unaudited, no real money.** The bot is not started on this host.

## What runs on the host

- The Next.js site and API: `/`, `/early`, `/registry`, `/demo`, `/api/status`,
  `/api/health`, `/api/waitlist`.
- The bot does **not** run. `scripts/start-all.mjs` starts the website only when
  `KINDER_BOT_SECRET` is not set. The bot stays off (dry run / paused as before).
- The SQLite file is `/data/kinder.db` (`KINDER_DB_PATH` is set in `render.yaml`).
  On a fresh disk the site loads the public test rows (the Base Sepolia test position,
  the three fork-test receipts, the last bot heartbeat) from `db/seed/public-seed.json`.
  Existing rows are kept.

## Waitlist storage: read this

Render free web services have an **ephemeral disk**. Render's docs: any change on the
local filesystem is lost when the service restarts, redeploys, or spins down (it spins
down after 15 minutes without traffic). A free Render Postgres expires 30 days after
creation. So SQLite alone on Render free loses waitlist signups.

The fix in this repo: when `WAITLIST_DATABASE_URL` is set, the waitlist (and only the
waitlist) is stored in Postgres. Everything else stays in SQLite. With it unset, the
waitlist uses SQLite as before, and signups do not survive a Render restart.

What the site reports: `GET /api/health` has `"waitlistStore": "postgres"` or
`"sqlite"`. `"postgres"` means the waitlist is durable. `"sqlite"` means it is not.

### Set up the free durable waitlist (about 2 minutes, no card)

Done for the live service: project `kinder-waitlist` (region Singapore, Free plan), and
`WAITLIST_DATABASE_URL` is set in Render's **kinder** service. `/api/health` reports
`"waitlistStore":"postgres"`. The steps below are kept for a rebuild or a second
service.

1. Open <https://neon.com>, click **Sign up** and use **Continue with GitHub**.
2. Create a project (any name; pick a region near Singapore if offered).
3. Copy the **connection string** (it starts with `postgresql://` and includes
   `sslmode=require`). Keep it out of chat and out of the repo.
4. In Render: open the **kinder** service -> **Environment** -> **Add Environment
   Variable** -> key `WAITLIST_DATABASE_URL`, paste the connection string -> **Save**.
   Render redeploys the service.
5. Check: `curl -s https://kinder-pfk3.onrender.com/api/health` shows
   `"waitlistStore":"postgres"`. On the first signup the site creates the `waitlist`
   table in that database.

Neon's free plan: 0.5 GB storage, no credit card, compute sleeps when idle and wakes
on the next request. The data stays. If the Neon account's only organization is managed
by Vercel, project creation there is blocked; create a Free organization first (account
menu -> **Create organization** -> **Free** plan).

## One-time deploy (Blueprint)

The site is already live at <https://kinder-pfk3.onrender.com> (service `kinder`,
Blueprint `kinder`, free plan, region singapore).

1. Sign in at <https://dashboard.render.com> (GitHub sign-in works).
2. Click **New** -> **Blueprint**.
3. Paste the public repo URL **`https://github.com/mohammadHarrisBin/kinder`** in
   **Public Git Repository** and click **Continue** (or connect GitHub and pick the
   repo).
4. Blueprint name `kinder`, branch `main`, **Blueprint Path** empty (`render.yaml` at
   the repo root), click **Deploy Blueprint**.
5. Wait for the first build (Docker). When it is live, open the service URL
   `https://kinder-XXXX.onrender.com` (here `kinder-pfk3.onrender.com`).
6. Set `WAITLIST_DATABASE_URL` as in the section above (already set on the live
   `kinder` service).

## Update the live site

This service was created from the public repo URL, so Render does not auto-deploy on
push. After a push to `main`: open the **kinder** service -> **Manual Deploy** ->
**Deploy latest commit**. Health check path is `/api/health`; the first check after a
build can take a minute.

The `render.yaml` has the free plan, Docker runtime, `/api/health` health check, and
`BASE_SEPOLIA_RPC_URL` (the free public RPC). Do not add `KINDER_BOT_SECRET`,
`BOT_PRIVATE_KEY` or any other secret to this service: only the website runs here.

## Free plan rules

- Free web service: 512 MB RAM, spins down after 15 minutes without traffic and wakes
  in about a minute. The first visit after sleep is slow; that is normal.
- Ephemeral disk: the public receipts are re-seeded on every start (they come from the
  repo), so the site looks the same. Only the waitlist needs `WAITLIST_DATABASE_URL`
  to survive.
- Free plan has no shell access and no background workers.

## Check the deployment

```bash
curl -s https://kinder-pfk3.onrender.com/api/health
# {"ok":true,"status":"ok","database":"ok","waitlistStore":"postgres",...}

curl -s https://kinder-pfk3.onrender.com/api/waitlist
# {"count":N}
```

- `bot.alive` is `false`: the bot is off on this host.
- Join the waitlist on `/early` once, then reload and check the count went up.
- Sleep check: wait 15+ minutes, open the site again, and confirm the count is still
  there.
- Delete a test signup from the Neon SQL editor:
  `DELETE FROM waitlist WHERE contact = 'the-test-email@example.com';`

## Backup the waitlist

Neon keeps the data; you can export it from the Neon dashboard (SQL editor:
`SELECT * FROM waitlist ORDER BY id`), or with `psql "$WAITLIST_DATABASE_URL" -c "\copy
(SELECT * FROM waitlist ORDER BY id) TO 'waitlist.csv' CSV HEADER"`.

## Homemade host instead (Docker Compose)

The same image runs site and bot together with a named volume; see `docker-compose.yml`
and `docs/RUNBOOK.md`.

## Files used by this deploy

- `render.yaml` (free web service, Docker runtime, health check, env vars)
- `Dockerfile` (builds the site, copies `data/` for `/demo`, seeds the public rows)
- `scripts/start-all.mjs` (site; bot only when `KINDER_BOT_SECRET` is set)
- `scripts/db-seed-public.mjs` and `db/seed/public-seed.json` (public test rows)
- `lib/waitlist.ts` (optional Postgres waitlist, used when `WAITLIST_DATABASE_URL` is set)
