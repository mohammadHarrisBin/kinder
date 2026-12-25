# Uptime alerts (plain words)

The host can be pinged in two ways:

- `GET /api/health` (health check). Returns HTTP 200 with `{"ok":true,...}` when the
  site and the SQLite database work. Returns HTTP 503 when the database cannot be
  read. The body also shows `bot.alive`.
- `GET /api/status` (public status). Returns bot liveness, last heartbeat age, dry-run
  flag, positions watched and liquidations done.

If the bot is down, nobody watches positions and no cashback is paid. A free uptime
checker can warn you within a few minutes.

## Free checker setup (example: UptimeRobot free plan)

Any checker that can send an HTTP request every few minutes works (UptimeRobot,
Better Stack, Healthchecks.io, your host's own monitor). Steps are the same:

1. Make an account on the checker's site.
2. Add a monitor for the site:
   - Type: HTTP(s)
   - URL: `https://YOUR-DOMAIN/api/health`
   - Interval: 5 minutes (free plans allow this or 1 minute)
   - Advanced / keyword check: alert if the response does not contain `"ok":true`
     (or if the HTTP status is not 200).
3. Add a second monitor for the bot:
   - Type: HTTP(s), keyword check
   - URL: `https://YOUR-DOMAIN/api/status`
   - Keyword: `"alive":true`
   - Interval: 5 minutes
   - Note: the keyword monitor alerts when the bot is paused, in error, or has not
     sent a heartbeat for over 2 minutes. During planned maintenance, mute this
     monitor.
4. Add your email (and phone app if the free plan has one) as the alert contact.
5. Test it: stop the container (`docker compose stop kinder`), wait for the next
   check, and make sure the alert arrives. Start it again (`docker compose up -d`).

No secret is needed for either URL. Do not put the bot secret in a checker URL.

## What to do when an alert fires

See [RUNBOOK.md](RUNBOOK.md): "What to check when an alert fires".
