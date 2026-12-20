# cricprobd-push — Cloudflare Worker (push-send backend)

Twin of the Vercel route `POST /api/push/send`
(`src/app/api/push/send/route.ts`). Both entry points run the
identical shared core (`src/infrastructure/live/pushSendCore.ts`);
only the platform shell differs — Node (`node:crypto` decryptor +
`web-push` package) on Vercel, WebCrypto (`src/webpush.ts`, zero
dependencies) here. Responses, statuses, rate limit (120/min/IP,
approximate per isolate), 16 KB body cap, and the 503
`push-not-configured` degrade-off behaviour match the Node route.

CORS allows browser calls from `https://cricprobd.pages.dev` and
`https://cricket-theta-snowy.vercel.app` (POST/PUT/GET/OPTIONS,
`Authorization` + `Content-Type` headers).

## KV backup routes (2026-12-20)

`PUT /backup` / `GET /backup` store each signed-in user's
portable backup JSON (the exact `exportDatabase()` payload) in
the Workers KV namespace `cricprobd-backups`
(`ea09040711f24642a06f3bff3897f500`) under `backups/{uid}.json`,
with `exportedAt` in KV metadata (echoed as the
`X-Backup-Exported-At` response header on GET). Auth is the
same Firebase ID-token verification as push; the uid comes
only from the verified token. Firestore remains the live
database — KV is a snapshot store, not sync.

KV, not R2: R2 activation demands a card on file even at $0;
KV needs none. Free-tier shape that matters here: 1 GB
stored, 100,000 reads/day, **1,000 writes/day account-wide**
(each backup save is one write — manual saves only, never
per-ball), 25 MiB max value (matches the client's 25 MB cap).
KV is eventually consistent, so a restore moments after a
save from another region may briefly return the previous
snapshot; the `exportedAt` header makes that visible. Binding
`BACKUPS` is declared in `wrangler.toml`. Missing binding →
`503 backup-not-configured` and the client section degrades
off. `GET /health` → `200 {"ok":true}` for uptime monitoring.

## Secrets (names only — values never live in the repo)

Provision each with `wrangler secret put <NAME>` from this
directory (or the Cloudflare dashboard → Worker → Settings →
Variables and Secrets). Values are copied script-to-script from
the existing Vercel environment — never through chat:

| Name | What it is |
| --- | --- |
| `VAPID_PUBLIC_KEY` | Same value as Vercel's `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (public) |
| `VAPID_PRIVATE_KEY` | VAPID private scalar (secret) |
| `VAPID_SUBJECT` | Same as Vercel's `VAPID_SUBJECT` (optional; defaults to the Worker origin) |
| `PUSH_WRAP_PRIVATE_KEY` | RSA wrap private key, PKCS8 base64 (secret) — decrypts subscription `enc` |
| `FIREBASE_API_KEY` | Firebase web API key (public-by-design client key) |
| `FIREBASE_PROJECT_ID` | Firebase project id |

Missing push secrets → the Worker answers
`503 { "error": "push-not-configured" }` and clients treat push
as unconfigured, exactly as on Vercel.

## Deploy

```sh
cd workers/push
npx wrangler deploy        # bundles src/index.ts + shared core
npx wrangler secret put VAPID_PRIVATE_KEY   # …and the rest above
```

No `nodejs_compat` flag: the code is platform-free
(WebCrypto + fetch only). The `@/*` import alias used inside the
shared core is declared in this directory's `tsconfig.json`
(mirroring the repo root) for the bundler.

## Client switch (separate, later step)

The scorer client currently POSTs to the same-origin
`/api/push/send`. Pointing the Pages build at this Worker (an
absolute URL + the CORS allow-list above) is a client change
that rides a normal release (with its `CACHE_VERSION` bump) —
it is NOT part of deploying this Worker. Until then the Worker
can be deployed and smoke-tested without affecting production:
an unauthenticated POST answers `401`, a malformed body `400`,
and a well-formed unauthenticated notify never fans out.

## Tests

`src/__tests__/push-worker.test.ts` in the repo root suite pins:
the RFC 8291 Appendix A encryption vector byte-for-byte, the
WebCrypto decryptor against a client-style envelope (cross-checked
with the Node decryptor), VAPID JWT structure + signature, and
the sender's `statusCode` error shape on a mocked 410.
