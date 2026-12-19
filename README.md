# bondok-wa-host

WhatsApp session host for the Bondok WhatsApp manager (`bondok-wa-multi`).

This service holds the WhatsApp sockets (one per number slot) and exposes a small HTTP
API that the relay reaches over a reverse bridge. It does **not** talk to WhatsApp's
official API: it runs WhatsApp Web sessions and therefore needs a real, always-on process.

## Why this repo exists

The host used to live only on a free VPS provider. When that provider's node went down,
the code existed nowhere else. From now on the code lives here, so the host can be
redeployed anywhere in minutes.

## Where it runs

Render, free web service. Free services spin down after 15 minutes without traffic, but
since February 2026 an open WebSocket with messages counts as activity, so the bridge
socket keeps it awake. A Cloudflare cron also pings `/health` every 5 minutes as a
belt-and-braces measure.

## Environment

| var | meaning |
| --- | --- |
| `RELAY_WS_URL` | `wss://bondok-wa-multi.bondok-sales.workers.dev/relay-bridge` |
| `RELAY_SECRET` | shared secret with the relay (same value as the relay's `RELAY_SECRET`) |
| `MAX_SESSIONS` | how many number slots this host accepts (manager limit is 3) |
| `PORT` | set by Render |

## Endpoints

- `GET /health` — liveness for the keep-alive cron. Returns `{ok:true, sessions:{...}}`.
- The rest is reached **only through the bridge socket**, never over public HTTP.
  See `docs/PROTOCOL.md`.

## Deploy

1. Create the Render web service from this repo (Node, free plan, health check `/health`).
2. Set `RELAY_WS_URL`, `RELAY_SECRET`, `MAX_SESSIONS`.
3. Deploy. The host connects out to the relay and the manager page shows the slots as live.
