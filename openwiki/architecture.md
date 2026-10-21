# Architecture — dsh-web-gateway

## Request flow

1. The model calls `web_gateway_search`, `web_gateway_extract`, or `web_gateway_research`.
2. `lib/index.js` reads the live volatile config and builds attempts through `lib/attempts.js`.
3. A provider expands into `provider:free` and one or more `provider:key` / `provider:key#N` attempts. With `freeTierFirst` (default), all free attempts run before all keyed attempts.
4. `lib/chain.js` executes the attempts in fallback, race, or aggregate mode with a per-attempt timeout and a run-wide deadline.
5. `lib/guards.js` applies per-mode daily caps, circuit breaker, and telemetry.
6. `lib/providers.js` performs the HTTP call with bounded response reads and normalizes provider errors.
7. `lib/url-policy.js` validates extract URLs and, for public targets, provides a connect-time `undici` dispatcher that re-checks the resolved IP.
8. Results are cached and returned with `provider`, `skipped`, `cached`, and timing fields.

## Routes

| Route | Methods | Access |
|---|---|---|
| `/api/dsh-web-gateway/health` | GET, HEAD, POST | loopback or same-origin |
| `/api/dsh-web-gateway/update` | GET, HEAD, POST | loopback or same-origin; POST also requires `x-dsh-plugin-update: 1` |

Same-origin means `Sec-Fetch-Site: same-origin`, or `Origin` and `Host` matching. Cross-site requests are rejected.

## Settings card

The card registers on `plugins.item` and `plugins.row.config` with the settings namespace `dsh-web-gateway`. Card fields are volatile in `Config`; the client reads them through `scope.getSnapshot()` and `scope.subscribe()`, writes through `scope.set(field, value)`, and reports each field-level save error.

## Publication

`package.json.files` is the npm allowlist. The public GitHub tree is produced by the sanitized release flow and excludes `docs/`, `openwiki/`, `AGENTS.md`, `index.md`, tests, plans, scripts, and audit artifacts. `npm pack --dry-run --json` and the GitHub tree are checked before a release.

## Known decisions

- Provider timeouts count as circuit-breaker failures; only race-loser/parent `AbortError` is ignored.
- Local `readability` rejects PDF/DOCX; Jina and Firecrawl handle binary documents.
- Provider JSON responses use the 2 MB bounded reader.
- Large host/client/provider files stay cohesive until a product-driven split boundary appears.
