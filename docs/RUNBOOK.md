# Runbook (plain words)

How to run Kinder on a small server, rotate the bot secret, pause the bot in a hurry,
and what to check when something breaks. No mainnet, test funds only for now.

## 1. Files you need on the server

- This repo (or a copy of it).
- `deployments/base-sepolia.json` (the real contracts from round 4). It is gitignored
  on purpose. Copy it from the machine that deployed, or run
  `npm run deploy:base-sepolia` on the server with your deploy key.
- `.env.production` (made by you, never committed; see `.env.production.example`).
- `config/owner.config.json` and `config/chains.json` (in the repo).

Secrets never go in the repo, in chat, or in logs.

## 2. Deploy to a small host (Docker)

Needs: a small Linux host (1 vCPU, 1 GB RAM is enough; 2 GB is safer for the build),
Docker Engine and the Docker Compose plugin, and port 3000 open or a reverse proxy
with HTTPS in front.

```bash
# 1. Get the code and the deployment file
cd /opt && git clone YOUR_REPO_URL kinder && cd kinder
# copy deployments/base-sepolia.json here if it is not in git

# 2. Create the env file (no secrets in the repo)
cp .env.production.example .env.production
chmod 600 .env.production
# edit .env.production:
#   KINDER_BOT_SECRET  -> openssl rand -hex 32
#   BOT_PRIVATE_KEY    -> funded testnet bot wallet key
#   BASE_SEPOLIA_RPC_URL -> https://sepolia.base.org or your own RPC
# start in dry run the first time:
#   KINDER_BOT_DRY_RUN=1

# 3. Build and start (site + bot in one container)
docker compose build
docker compose up -d

# 4. Check it
docker compose ps                       # health: healthy
docker compose logs --tail=50 kinder    # [start-all] site is healthy; starting bot
curl -s http://127.0.0.1:3000/api/health
curl -s http://127.0.0.1:3000/api/status
```

What runs where:

- Site + registry API: `http://HOST:3000` (put HTTPS in front with Caddy, Nginx or
  your host's proxy; open only 80/443, not 3000, once the proxy works).
- Bot: same container, starts after the site is healthy.
- Database: SQLite file at `/data/kinder.db` inside the container, stored in the named
  volume `kinder-data`. It survives rebuilds and restarts.

Backup and restore the database:

```bash
# backup (copy the whole volume folder, including -wal/-shm if present)
docker compose exec kinder sh -c 'ls -la /data'
docker run --rm -v kinder_kinder-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/kinder-data-$(date +%F).tgz -C /data .

# restore into a fresh volume
docker compose down
docker run --rm -v kinder_kinder-data:/data -v "$PWD":/backup alpine \
  tar xzf /backup/kinder-data-YYYY-MM-DD.tgz -C /data
docker compose up -d
```

After the dry run looks right: remove `KINDER_BOT_DRY_RUN=1` from `.env.production`,
then `docker compose up -d` to apply. Set up the uptime checks in
[UPTIME.md](UPTIME.md).

Update to new code:

```bash
git pull
docker compose build
docker compose up -d
curl -s http://127.0.0.1:3000/api/health
```

## 3. Rotate `KINDER_BOT_SECRET`

Do this if the secret leaked or a person with access leaves. The site and the bot
share the secret, so both get the new value at the same restart. Old secret stops
working at once; bot writes with the old value get HTTP 401 and the bot logs errors
until it is restarted.

```bash
cd /opt/kinder
# 1. Write a new secret (do not print it into logs or chat)
NEW=$(openssl rand -hex 32)
sed -i "s/^KINDER_BOT_SECRET=.*/KINDER_BOT_SECRET=$NEW/" .env.production
chmod 600 .env.production
unset NEW

# 2. Restart the container (site + bot together)
docker compose up -d --force-recreate kinder

# 3. Check the bot's next loop succeeds (no 401 in the log)
docker compose logs --tail=30 kinder
curl -s http://127.0.0.1:3000/api/health
```

When running without Docker: change the env var for both the site process and the bot
process, then restart both with the same new value.

## 4. Pause the bot in an emergency

The bot switch stops all health checks and liquidations. It is the fastest stop.

```bash
# Docker: one line in .env.production, then restart the container
sed -i 's/^# *KINDER_BOT_PAUSED=.*/KINDER_BOT_PAUSED=1/' .env.production
grep -q '^KINDER_BOT_PAUSED=1' .env.production || echo 'KINDER_BOT_PAUSED=1' >> .env.production
docker compose up -d --force-recreate kinder
curl -s http://127.0.0.1:3000/api/status   # bot.alive=false, status=paused
```

Other ways to stop, from lightest to heaviest:

1. Bot pause: above, or set `"paused": true` under `bot` in
   `config/owner.config.json` and restart the container.
2. Containers off: `docker compose stop kinder` (site is down too). `docker compose
   start kinder` brings both back.
3. On-chain stop (owner wallet, real networks): call
   `KinderLiquidator.setMarketAllowed(AAVE_ADAPTER, false)` and
   `KinderLiquidator.setRouterAllowed(UNISWAP_ADAPTER, false)`. Every liquidation
   then reverts, also for someone else holding owner keys. Reverse with `true`.
4. Bot wallet: drain or move the test ETH from the bot wallet by changing
   `BOT_PRIVATE_KEY` to an empty wallet; the bot cannot pay gas.

To resume: `docker compose up -d` after removing the pause line, or set
`"paused": false`, and check `/api/status` shows `"alive":true`.

## 5. What to check when an alert fires

### Site down (`/api/health` fails or 503)

```bash
cd /opt/kinder
docker compose ps             # is the container running / healthy?
docker compose logs --tail=100 kinder
df -h                         # disk full?
curl -s http://127.0.0.1:3000/api/health
```

- Container stopped or restarting: read the first error in the log. A missing
  `KINDER_BOT_SECRET` stops `start-all` with a clear message. A bad `deployments/*.json`
  or `config/*.json` stops the bot with `ConfigError`.
- HTTP 503 with `"database":"error"`: check disk space and that `/data` is mounted
  (`docker compose exec kinder ls -la /data`). Restore the latest backup if the file is
  damaged.
- Port 3000 not answering but container is up: check the reverse proxy and firewall.
- Fix, then `docker compose up -d` and confirm `/api/health` shows `"ok":true`.

### Bot down, site up (`/api/status` shows `"alive":false` or status `paused`)

```bash
docker compose logs --tail=100 kinder | grep -E "\[bot\]|step="
curl -s http://127.0.0.1:3000/api/status
```

- `status=paused`: someone paused it on purpose. Check `.env.production` and
  `config/owner.config.json` (`bot.paused`). Remove the pause only when it is safe.
- No heartbeat for over 2 minutes and no `paused`: the bot crashed or cannot reach the
  RPC/API. Look for `step=heartbeat status=error`, `ERROR`, RPC rate-limit or 401
  messages. A 401 means the secret differs between site and bot: rotate it (section 3)
  and restart. A rate-limited public RPC needs your own RPC URL.
- Still stuck: `docker compose restart kinder`. Watch the first loop in the log.

### Bot runs but never liquidates / keeps skipping

Look for `step=liquidate ... skipped=<reason>` in the log:

- `skipped=cooldown`: a receipt exists for this position within `bot.cooldownMs`
  (default 10 minutes). Normal after a liquidation.
- `skipped=healthy-on-recheck`: the position recovered before the send. Nothing to do.
- `skipped=healthy`: health factor is 1.00 or more. Normal.
- `skipped=cap-per-tx` / `skipped=cap-daily`: the debt is over `bot.maxPerTxWei` or
  the daily cap `bot.maxDailyVolumeWei`. Check those values use the debt asset's
  decimals (Base USDC: 6).
- `skipped=dust`: the close amount would leave less than the minimum leftover on
  Aave. The bot skips instead of sending a reverting transaction. Nothing to fix.
- `skipped=min-profit`: after the swap quote, flash loan fee and gas, profit is below
  `bot.minNetProfitWei`. Lower it only if you accept thinner profit.
- `skipped=profit-check-failed`: the Uniswap quote or price read failed. Check the
  RPC and the Uniswap quoter address for that chain in `config/owner.config.json`.
- `skipped=no-debt`: the position has no variable debt left.

## 6. If a liquidation fails

A failed transaction costs gas, so read the reason before retrying.

1. Find the line:
   `docker compose logs --tail=200 kinder | grep -E "step=liquidate|step=receipt|ERROR"`
2. Read the revert reason in the error:
   - `MustNotLeaveDust`: the close amount is too small or leaves too little debt or
     collateral. The bot should now skip this as `skipped=dust`; if you see this after a
     partial close, check `bot/src/risk.js` is the current code (rebuild the image).
   - `MinOutputTooLow` / `TooLittleReceived`: the swap output fell under the floor.
     This is the slippage protection. No state changed. It can retry next loop after
     cooldown; if it repeats, the market is thin or the swap fee tier is wrong.
   - `HealthFactorNotBelowThreshold` / healthy revert: the position recovered or
     another liquidator moved it. The bot logs `skipped=healthy-on-recheck` next time.
   - `NotAllowedMarket` / `NotAllowedRouter`: the owner removed the adapter or router.
   - `insufficient funds`: the bot wallet has no gas. Top up the test wallet.
   - RPC errors (`timeout`, `429`, `rate limit`): nothing was sent. The bot retries
     reads; switch to your own RPC URL for steady operation.
3. Check the position is still unhealthy and the bot wallet still has gas.
4. Let the next loop run. If it did not retry (cooldown), wait `bot.cooldownMs`
   (10 minutes by default) or lower it in the config and restart.
5. If the bot cannot proceed and funds are at risk, pause it (section 4) and inspect
   by hand with the owner wallet. Never paste keys or `.env.production` into chat or
   an issue.

## 7. Quick commands

```bash
docker compose up -d                      # start site + bot
docker compose down                       # stop (keeps the data volume)
docker compose ps                         # container + health state
docker compose logs -f --tail=100 kinder  # follow logs
docker compose build && docker compose up -d   # rebuild after a code change
curl -s http://127.0.0.1:3000/api/health  # site + DB + bot alive flag
curl -s http://127.0.0.1:3000/api/status  # public status
```
