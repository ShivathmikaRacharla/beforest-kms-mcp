# Nixpacks preparation (not deployed)

Upload the contents of this wrapper folder at the ROOT of the separate
`beforest-kms-mcp` repository. Include package-lock.json, nixpacks.toml, src,
package.json and instructions. Do not upload node_modules, .npm-cache, real .env
files or credentials. No existing KMS repository or Windmill change is required.

## New resource inside the existing KMS project

1. Use the separate MCP repository and main branch. Build pack: Nixpacks.
2. Base directory: `/` when package.json is at repository root. Output: web app,
   not static. nixpacks.toml selects Node 22, installs using
   `npm ci --omit=dev --no-audit --no-fund`, and starts using `npm start`.
   There is no compilation/build command; leave the build override empty.
3. Set runtime variables (not build-time secrets):

| Variable | Value |
| --- | --- |
| WINDMILL_BASE_URL | Existing reachable Windmill base URL |
| WINDMILL_WORKSPACE | beforest-automations |
| WINDMILL_TOKEN | Token permitted to run the retrieval script |
| WINDMILL_TIMEOUT_MS | 30000 |
| KMS_MAX_PARALLEL_SEARCHES | Optional, default 2. Searches sent to Windmill at the same time; the rest wait in line. Each search holds 2 Windmill workers, so use half the KMS worker count |
| KMS_SEARCH_QUEUE_WAIT_MS | Optional, default 20000. How long a search may wait in line before "KMS is busy" |
| NODE_ENV | production |
| PORT | 3100 |
| HOST | 0.0.0.0 |
| MCP_ALLOWED_HOSTS | Exact hostname(s) the proxy/private client uses, comma-separated |
| MCP_USERS | One token per person, `name:level:token,...` (levels oceo, leader, employee); mark as secret. With HOST=0.0.0.0, this (or MCP_AUTH_TOKENS) is required unless Sign in with Zoho is on; then it may be empty |
| MCP_AUTH_TOKENS | Legacy shared secret, full access; remove once everyone is in MCP_USERS |
| ZOHO_CLIENT_ID | Optional: "Sign in with Zoho". Client ID of the Zoho Server-based Application (api-console.zoho.in), redirect URI `https://kms-mcp.ops.beforest.co/oauth/callback` |
| ZOHO_CLIENT_SECRET | Optional, secret: its Client Secret |
| KMS_AUTH_SIGNING_KEY | Optional, secret: 32+ random characters that sign the sign-in passes. Changing it signs everyone out |
| KMS_PUBLIC_URL | Optional, default `https://kms-mcp.ops.beforest.co` |
| ZOHO_ACCOUNTS_URL | Optional, default `https://accounts.zoho.in` |
| KMS_EMAIL_DOMAIN | Optional, default `beforest.co`: only these Zoho accounts can sign in |

Sign in with Zoho turns on only when ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and KMS_AUTH_SIGNING_KEY are all set,
and works next to MCP_USERS tokens. The person's level comes from the kms_people table (Windmill
f/kms/kms_level_sync, daily from Zoho People) through the Windmill script f/kms/kms_person_lookup.

MCP_ALLOWED_HOSTS entries have no scheme, port or path. Localhost and 127.0.0.1
are always permitted for internal health checks. The proxy must preserve an
allowed Host header. Forwarded host headers are not trusted. Browser Origin
headers remain rejected; remote server-to-server MCP clients do not need CORS.

4. Set Ports Exposes to 3100. No public host-port mapping or persistent volume.
   Health check: HTTP GET `/health`, port 3100, expected status 200. This checks
   process liveness, not Windmill credentials or availability.
5. Set MCP_USERS (or the legacy MCP_AUTH_TOKENS), or the three Zoho sign-in settings, before deploying: the container exits at startup with neither. Keep an MCP_USERS entry for any automation that calls the KMS, since Zoho sign-in is for people only.
   Every MCP client must send `Authorization: Bearer <secret>`. Verify after deploy:
   a POST to `/mcp` without the header returns 401.
6. After separate approval, deploy this new resource only. Check health and use
   an MCP client on the private network to initialize, list tools, and call
   search_knowledge. Its endpoint is `/mcp`. A browser GET returning 405 is normal.

The hostname allowlist mitigates unwanted Host headers; it does NOT authorize
users. The shared bearer secret authenticates clients; per-user OAuth and
document access by role are not yet implemented.

## Validation scope

Local tests verify default loopback startup, optional container binding, exact
Host allowlisting, rejection of spoofed forwarding headers and origins, MCP calls
and backend handling. Actual Nixpacks image build/Coolify routing must be verified
in that environment; no claim of a successful image build or deployment is made.

References: https://nixpacks.com/docs/configuration/file and
https://nixpacks.com/docs/providers/node
