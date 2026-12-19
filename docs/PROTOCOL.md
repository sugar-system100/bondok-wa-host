# Relay ↔ host protocol

The host is behind NAT/firewalls by design: it dials **out** to the relay and keeps a
WebSocket open. The relay's Durable Object (`RelayBridge`) forwards requests over it.

## Handshake

```
GET wss://bondok-wa-multi.bondok-sales.workers.dev/relay-bridge
Authorization: Bearer <RELAY_SECRET>
Upgrade: websocket
```

The relay closes any previous socket for the same bridge (`replaced`) and expects exactly
one live socket; with none it answers `{"error":"independent relay offline"}` — that is the
message the manager page shows when the host is down.

## Request (relay → host)

```json
{ "type": "request", "id": "<uuid>", "target": "/sessions/<id>/send", "method": "POST", "body": { } }
```

- `target` is a path; only these are permitted:
  - `/sessions`
  - `/sessions/<id>/send`
  - `/sessions/<id>/status`
  - `/sessions/<id>/qr.png`
  - `/sessions/<id>/logout`
  - `/sessions/<id>/reconnect`
  - `/sessions/<id>/reset`
  - `/metrics`
- `<id>` matches `^[a-z0-9][a-z0-9-]{2,35}$`.
- The relay gives up after ~28 s and answers `504 relay outcome uncertain; do not resend blindly`.

## Response (host → relay)

```json
{ "type": "response", "id": "<same id>", "status": 200, "contentType": "application/json", "body": "<base64 of the response bytes>" }
```

- `status` must be an integer 200–599.
- `body` is base64 of the raw response body. JSON responses must be JSON *inside* that base64.
- `contentType` is optional; `image/png` is passed through for QR images.

## Session operations

- `POST /sessions` body `{ "id": "pilots" }` → create a slot, start a session, begin emitting QR.
- `POST /sessions/<id>/send` body `{ "to": "<jid or number>", "text": "...", "image": { "mime": "image/jpeg", "data": "<base64>" } }`
  - `to` is a phone number in international digits, or a group address ending `@g.us`.
  - image data ≤ ~500 KB after base64 (the relay caps the request at 750 KB).
- `GET /sessions/<id>/status` → `{ "state": "connected" | "qr" | "connecting" | "closed", "number": "4473…", "me": { "id": "…@s.whatsapp.net" } }`
- `GET /sessions/<id>/qr.png` → PNG bytes of the current QR (short-lived; regenerate on request).
- `POST /sessions/<id>/reconnect` / `logout` / `reset` → as named.

## Session backups (restore path)

The relay stores each slot's auth state so a restart does not need a new QR:

- `PUT /backup/<id>` with `Authorization: Bearer <RELAY_SECRET>` — host pushes its session files.
- `GET /backup/<id>` — host pulls them on boot.
- `GET /backup/registry` — the list of slots the manager knows about.

On boot the host should: `GET /backup/registry`, then for each id `GET /backup/<id>`, write
the files into the session directory, and start the session without a QR. Only if a slot has
no backup does it emit a QR.
