# Ultra Stalker Private Sync (v1)

This service stores one encrypted state snapshot per private sync token. It is an API foundation for the website and Android clients; the Android application source is not in this repository, so Android-side integration must be applied in its source repository before end-to-end sync is available.

## Security model

- Generate a unique random token with at least 256 bits of entropy. Use the same token on the website and Android app. Do not hard-code it in JavaScript, APK resources, Git, or build configuration.
- The Worker hashes the bearer token with SHA-256 to derive an opaque D1 account ID. The raw token is not stored.
- State is encrypted using AES-256-GCM before being written to D1. The encryption key is a separate Cloudflare Worker secret, `SYNC_ENCRYPTION_KEY`, exactly 64 hexadecimal characters.
- HTTPS is required. Losing the sync token means losing access to that account's saved sync state. Rotating the encryption key requires a migration/re-encryption plan; do not rotate it casually.
- The Worker cannot recover a lost token, and this v1 API intentionally has no account discovery or public registration endpoint.

## Deploy

From the repository's `worker/` directory:

1. Create a D1 database:
   ```sh
   npx wrangler d1 create ultrastalker-private-sync
   ```
2. Add the following binding to `worker/wrangler.toml`, replacing the placeholder with the real ID returned by Cloudflare. Do not commit the real ID if your deployment policy treats it as sensitive:
   ```toml
   [[d1_databases]]
   binding = "SYNC_DB"
   database_name = "ultrastalker-private-sync"
   database_id = "REPLACE_WITH_D1_DATABASE_ID"
   migrations_dir = "migrations"
   ```
3. Apply the schema:
   ```sh
   npx wrangler d1 migrations apply ultrastalker-private-sync --remote
   ```
   If using the migration file directly instead of Wrangler migrations, run `npx wrangler d1 execute ultrastalker-private-sync --remote --file=migrations/0001_private_sync.sql`.
4. Add the encryption secret:
   ```sh
   npx wrangler secret put SYNC_ENCRYPTION_KEY
   ```
   Supply 32 random bytes encoded as 64 hex characters. Generate one locally, for example with Python: `python -c "import secrets; print(secrets.token_hex(32))"`. Store it safely; never commit it.
5. Deploy the Worker using your normal deployment workflow: `npx wrangler deploy`.

The Worker deployment is not performed by this source change. Confirm the binding and secret are configured before enabling clients.

## API

Base URL: `https://ultrastalker-web.zeidanhass.workers.dev`

Every request requires `Authorization: Bearer <sync-token>`. Use a random URL-safe token of 40–128 characters (a 32-byte base64url token is 43 characters). Do not use a portal password as the sync token.

- `GET /sync/v1/status` — reports whether the D1 binding and encryption secret are configured.
- `GET /sync/v1/state` — returns `{ ok, version, updatedAt, state }`; an empty account has version 0 and state null.
- `PUT /sync/v1/state` — body: `{ "expectedVersion": 0, "state": { ... } }`. A successful first write returns version 1. Each later write must supply the version previously read. A stale write returns HTTP 409; clients must fetch the latest state and resolve the conflict rather than blindly retrying.

Example read:
```sh
curl -H "Authorization: Bearer YOUR_RANDOM_SYNC_TOKEN" \
  https://ultrastalker-web.zeidanhass.workers.dev/sync/v1/state
```

Example write:
```sh
curl -X PUT \
  -H "Authorization: Bearer YOUR_RANDOM_SYNC_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"expectedVersion":0,"state":{"profiles":[],"text":[],"disabled":[],"favs":[]}}' \
  https://ultrastalker-web.zeidanhass.workers.dev/sync/v1/state
```

## Client integration contract

Clients should synchronise the same JSON schema on both platforms. For the website, the existing local keys are `us-web-profiles`, `us-web-text-profiles`, `us-web-disabled`, and `us-web-favorites`. Android should map its portal/source model to the same schema (or provide an explicit, tested mapper). Keep a last-known server version; use conditional writes; on HTTP 409, fetch and merge before retrying. Do not treat a failed sync as a successful save. For robust concurrent edit/delete merging, clients must track stable source IDs, per-source update timestamps and deletion tombstones. A whole-snapshot overwrite alone can lose concurrent changes.

The API does not store unencrypted portal data in D1, but data necessarily exists in plaintext in the clients while the user is signed in and in Worker memory during requests. The server-side encryption key is a trust boundary: anyone with access to Worker secrets and code execution could decrypt records.


## Website and Android source status

The website client lives in `web/private-sync.js` and is included by both `web/index.html` and `web/sources.html`. The Sources page has token pairing and manual sync controls. The token is kept in browser `sessionStorage` (not persistent local storage) for the current browser session. It canonicalises legacy text-import rows into the shared profile list so deleted entries are not reintroduced from the old text list.

The companion Android client source is supplied as a separate source archive based on v0.5.76. It adds a Private Sync button in Sources, stores the bearer token encrypted with Android Keystore, and uses the same versioned API. Its upload replaces the shared portal list and clears the legacy text/disabled lists; favorites remain in the cloud state. When both devices changed since the last sync, it asks which copy to keep. This is snapshot-based sync with compare-and-swap versions, not a per-portal event log.

**Not deployed or tested here:** the Worker has not been deployed, the D1 database and secret have not been provisioned, and an Android APK build could not be completed because the Gradle distribution was unavailable in the current environment. Review and test before installing or merging.
