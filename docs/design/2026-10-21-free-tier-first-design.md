# Free-Tier-First Design

Date: 2026-10-21
Status: approved
Scope: search and extract provider chains

## Intent

Add keyless free tiers (Firecrawl, Keenable) alongside the existing keyed
providers, and spend free capacity before any API key. The plugin should never
burn a key while an enabled free attempt is still available.

The reference plugin treats "free" as "no key configured": if a key exists, the
key is used immediately. This design deliberately goes further. A provider is
not one slot in the chain; it is one or more **attempts**, each with a mode
(`free` or `key`). Free attempts from every provider run before any keyed
attempt.

## Reference

The behavioral reference is the external project `liustack/modsearch`
(https://github.com/liustack/modsearch), studied at version 5.10.10. It is not
vendored in this repository. Its relevant behavior is keyless Firecrawl
search/scrape, Keenable `/public` search, per-key rotation, and quota cooldown.
The official Firecrawl and Keenable API docs remain the authority for request
and response shapes.

## Goals

1. Global free-first ordering: all enabled free attempts, then all keyed
   attempts.
2. Per provider+mode accounting for daily caps, per-label circuit breaker and
   telemetry, and label-aware skipped reasons and the `provider` returned to
   the agent.
3. Keyless Firecrawl search and extract, plus Keenable search (keyless and
   keyed).
4. Multi-key rotation for keyed providers: a comma-separated credential value
   is split into ordered keys; auth/rate/quota failures rotate to the next key.
5. Backward compatibility: existing configs keep working; `freeTierFirst=false`
   restores per-provider interleaving, while the keyless flags control whether
   keyless runs at all.
6. Settings card controls for the new modes and caps, in English and Chinese.
7. Offline tests with mocked `fetch`.

## Non-goals

- Replacing the built-in `web_search` / `web_fetch` tools or registering under
  those names. This phase keeps the `web_gateway_*` tool names.
- X/Twitter search, Antigravity CLI, or Grok CLI integration.
- Tracking monthly free allowances attached to keys (for example Tavily's
  1,000 credits/month). This phase only distinguishes keyless from keyed.
- A new `attempts[]` output array. The existing `skipped[]` carries the
  diagnostics; an attempts array can be added later if needed.
- Changes to SSRF policy, tool schemas, or the settings-card transport.

## Anti-goals

The design is a failure if any of these happen:

- A keyed attempt runs before an enabled, untried free attempt.
- A keyless attempt receives an `Authorization` / `x-api-key` header.
- Free and keyed usage share one daily counter, so a free call consumes a key's
  budget or vice versa.
- A private or loopback target reaches a cloud provider.
- Secrets appear in `skipped`, telemetry, cache keys, or logs.
- `freeTierFirst=false` is mistaken for a global "disable keyless" switch; it
  only changes ordering.

## Constraints

- DSH builds a namespace's settings form from `.volatile()` fields only; every
  card-editable field must be volatile and unwrapped by `readConfig`.
- Settings namespace is `dsh-web-gateway`; the card writes via `scope.set()` and
  reads via `getSnapshot()` / `subscribe()`.
- Host config refresh arrives through `loader/volatile-update`.
- Tool names must not collide with `web_search` / `web_fetch`.
- No secrets, internal IPs, or host paths in published files.
- `allowInternalUrls` remains off by default.
- Node 20+; no new mandatory runtime dependency in this phase.
- Peer ranges stay `^0.1.7-rc.2 || ^0.2.0-rc.1`.

## Attempt Model

```js
/**
 * @typedef {Object} Attempt
 * @property {string} provider   // firecrawl, keenable, tavily, ...
 * @property {'free'|'key'} mode
 * @property {number} [keyIndex] // zero-based, only for mode === 'key'
 * @property {string} label      // `${provider}:free`, `${provider}:key`, `${provider}:key#2`
 */
```

The label is the identity used by circuit breaker, telemetry, skipped reasons,
and the winning `provider` string. Daily caps normalize the label to
`provider:mode`, dropping the `#N` suffix, so all keys of a provider share one
budget. Provider order stays a user-facing list of provider ids; the attempt
expansion is derived from it.

### Capability Matrix

Search:

| Provider | free | key | Notes |
| --- | --- | --- | --- |
| firecrawl | yes (keyless v2) | yes | default free search enabled |
| keenable | yes (public v1) | yes | search only |
| searxng | yes (local) | no | requires `searxngUrl` |
| duckduckgo | yes (keyless) | no | `duckduckgoEnabled` |
| tavily | no | yes | |
| brave | no | yes | |
| exa | no | yes | |

Extract:

| Provider | free | key | Notes |
| --- | --- | --- | --- |
| firecrawl | yes (keyless v2 scrape) | yes | opt-out via `firecrawlKeylessFetch` |
| jina | yes (keyless cloud) | no | `jinaEnabled` |
| readability | yes (local) | no | `readabilityEnabled` |
| tavily | no | yes | |
| crawl4ai | no | yes | requires `crawl4aiUrl`; token optional |

### Expansion

```
expandAttempts(kind, cfg, request):
  order = parseProviderOrder(cfg.<kind>ProviderOrder, allowedIds)
  free = []
  keyed = []
  for provider of order:
    for attempt of attemptsFor(provider, kind, cfg, request):
      (attempt.mode === 'free' ? free : keyed).push(attempt)
  return cfg.freeTierFirst ? [...free, ...keyed] : interleaveByProvider(order)
```

`interleaveByProvider` yields `firecrawl:free, firecrawl:key#1, firecrawl:key#2,
keenable:free, ...` and is the compatibility mode.

### Eligibility

An attempt is eligible for a request only when it can honor that request's
constraints. `attemptsFor` receives the request filters (`category`,
`freshness`, `includeDomains`, `excludeDomains`, `takeScreenshot`) and drops an
attempt that cannot express them. Ineligible attempts do not run and do not
consume quota.

Firecrawl v2 search maps what it can:

- `category=general` -> `sources: ['web']`
- `category=news` -> `sources: ['news']`
- `category=code` -> `categories: ['developer']`
- `category=academic` -> `categories: ['research']`
- `freshness=day|week|month` -> `tbs: 'qdr:d'|'qdr:w'|'qdr:m'`

If the v2 contract cannot express a requested filter, `firecrawl:free` and
`firecrawl:key` are ineligible for that request. Domain filters are applied
client-side by `filterSearchResults` and do not make an attempt ineligible.

For extract, `firecrawl:free` is eligible for `take_screenshot` only when it
requests `formats: ['markdown', 'screenshot']` and the keyless tier accepts
that; otherwise it is ineligible and the chain starts with keyed Firecrawl or
Crawl4AI.

### Parallel strategies

`race` and `aggregate` operate inside a tier, never across the free/keyed
boundary. With `freeTierFirst=true`:

1. Build the free attempt list.
2. Run race/aggregate over the free attempts only.
3. If the free tier yields no result, run the remaining free attempts
   sequentially, then start the keyed tier with the same strategy.

A keyed attempt therefore never runs concurrently with an untried free attempt.
`aggregate` labels the winning provider as `firecrawl:free+keenable:free`.

`attemptsFor` rules:

- Firecrawl search: `free` if `firecrawlKeylessSearch`, then one `key` per
  configured key.
- Firecrawl extract: `free` if `firecrawlKeylessFetch`, then one `key` per key.
- Keenable: `free` if `keenableEnabled`, then one `key` per key.
- SearXNG: `free` if `searxngUrl` is non-empty; otherwise a single `free`
  attempt that fails with `searxng not configured` so `skipped` stays
  informative.
- DuckDuckGo: `free` if `duckduckgoEnabled`; otherwise a single `free` attempt
  that fails with `duckduckgo disabled`.
- Tavily / Brave / Exa: one attempt per key; if no key exists, one `key`
  attempt that fails with `no <NAME>` so the skip reason is visible.
- Jina / readability: one `free` attempt each.
- Crawl4AI: one `key` attempt; missing URL is a `config` failure.

Keys are read with `resolveApiKeys(ctx, envName)`: resolve the credential, split
on commas, trim, drop empty entries, deduplicate. Never log values.

## Chain Execution

`runProviderChain` keeps its contract: sequential attempts, first success wins,
`skipped[]` collects failures. The only change is that attempts carry
`{ provider, mode, keyIndex, label }`.

### Error Classes

Add a small `ProviderError` (or a `kind` field on the returned failure) with:

- `config` — missing key, missing URL, disabled by config.
- `auth` — 401/403.
- `quota` — 402, Tavily 432/433, messages containing quota/credit language.
- `rate` — 429 or explicit rate-limit text.
- `server` — 5xx.
- `network` — fetch throw, abort, timeout.
- `empty` — successful request with no results.
- `policy` — SSRF / URL policy rejection.

Rotation rules inside one provider:

- `auth` / `rate` / `quota` on a key attempt: try the next key.
- `network` / `server` / `empty` on a key attempt: skip remaining keys and move
  to the next provider. This avoids burning every key on a shared outage.
- `auth` / `rate` / `quota` on a free attempt: move to the next attempt. The
  keyed attempt for the same provider comes later in global free-first order.
- `config` / `empty`: move on.
- `policy`: stop the extract chain; no provider should fetch a blocked target.

When a key failure short-circuits the remaining keys of a provider, `skipped[]`
gets one entry for the provider:
`{ provider: 'firecrawl:key', reason: 'remaining keys not tried after
server/network/empty failure' }`. Keys that were never attempted are not listed
individually.

### Run-wide deadline

A chain can now contain more attempts than the old three-provider budget
assumed. Add `searchDeadlineMs` and `extractDeadlineMs` (default `60000` each).
Each attempt gets `min(timeoutMs, remaining)`. When the deadline is spent, the
remaining attempts are skipped with
`reason: 'run deadline spent before this attempt'`. The tool `timeoutMs` getter
returns the deadline plus a small margin instead of `timeoutMs * 3 + 5000`.

### Guards

`withGuards` changes signature from `(provider, cfg, run)` to
`(attempt, cfg, run)` and keys everything by `attempt.label`.

- Circuit breaker: one entry per label. A free quota wall must not open the
  keyed circuit, and vice versa.
- Daily caps: `capsFromConfig(cfg)` returns a label map:

  | Label | Setting |
  | --- | --- |
  | `firecrawl:free` | `dailyCapFirecrawlFree` |
  | `firecrawl:key` and `firecrawl:key#N` | `dailyCapFirecrawl` |
  | `keenable:free` | `dailyCapKeenableFree` |
  | `keenable:key` and `keenable:key#N` | `dailyCapKeenable` |
  | other providers | existing `dailyCap<Provider>` |

  Caps are normalized by dropping the `#N` suffix: all keys of a provider share
  one keyed daily budget. This closes the hole where `firecrawl:key#2` would
  resolve to an undefined cap and therefore unlimited.

- Telemetry: record by full label, so per-key latency stays visible. Free
  labels use a `$0` rate; keyed labels use the existing per-provider rate.
- Daily counters are recorded on success only, matching current behavior.

## Provider Implementations

### Firecrawl (search and extract)

Use the v2 REST API for both modes:

- Search: `POST https://api.firecrawl.dev/v2/search`
  body `{ query, limit, sources: ['web'] }`.
- Extract: `POST https://api.firecrawl.dev/v2/scrape`
  body `{ url, formats: ['markdown'], onlyMainContent: true, maxAge: 0,
  storeInCache: false, skipTlsVerification: false }`.
- Free mode omits the `Authorization` header entirely.
- Keyed mode sends `Authorization: Bearer <key>`.
- Parse search results from `data.web[]` (`title`, `url`, `description`).
- Parse extract markdown from `data.markdown`.
- Map 401/403 to `auth`, 402/quota text to `quota`, 429 to `rate`, 5xx to
  `server`.

The current `/v1` implementation is replaced for both modes. The filter mapping
and keyless screenshot eligibility are described under Eligibility. Verify the
v2 contract, including `categories`, `sources`, `tbs`, and keyless
`formats: ['markdown', 'screenshot']`, against Firecrawl's official docs before
coding; the reference implementation is the behavioral source, not the API
authority.

### Keenable (search only)

- Free: `POST https://api.keenable.ai/v1/search/public`
  headers `{ 'content-type': 'application/json', 'x-keenable-title':
  'dsh-web-gateway' }`.
- Keyed: `POST https://api.keenable.ai/v1/search`
  headers `{ 'content-type': 'application/json', 'x-api-key': <key> }`.
- Body `{ query, max_results }`, with `max_results` clamped to 1-50.
- Map `results[]` to `{ title, url, snippet: snippet || description }`.
- Keyless 429 is a shared-IP hourly cap: `rate`.
- Keyed 402/quota text is `quota`; 401/403 is `auth`.

### Unchanged providers

SearXNG, DuckDuckGo, Tavily, Brave, Exa, Crawl4AI, Jina, and readability keep
their request formats. Only the key resolution and error classification are
shared.

## Cache

The cache key must include the expanded attempt labels, not just the provider
order. Adding a key or toggling a free mode changes the labels and therefore
invalidates the cached result. Example:

```
gsearch:<normalized query>:<limit>:<strategy>:<depth>:<category>:<labels>:<filters>
gextract:<url>:<labels>:<compact>:<screenshot>
```

Labels never contain secrets.

## Output Contract

- `provider` is the winning label, for example `firecrawl:free`.
- `skipped[]` entries use `{ provider: label, reason }`.
- `cached` and `tookMs` are unchanged.
- No new output field is required in this phase. If `attempts[]` is added later,
  it must not replace `skipped[]`.

The render functions are unchanged except that the provider string may now
contain `:free` / `:key`.

## Settings

New volatile fields:

| Field | Default | Meaning |
| --- | --- | --- |
| `freeTierFirst` | `true` | Free attempts from all providers before any keyed attempt. |
| `firecrawlKeylessSearch` | `true` | Allow Firecrawl search without a key. |
| `firecrawlKeylessFetch` | `true` | Allow Firecrawl extract without a key. Sends public URLs to Firecrawl's cloud. |
| `keenableEnabled` | `true` | Enable Keenable search (keyless, plus keyed when a key exists). |
| `keenableApiKeyEnv` | `KEENABLE_API_KEY` | Credential name for Keenable. |
| `dailyCapFirecrawlFree` | `0` | Daily cap for keyless Firecrawl attempts. |
| `dailyCapKeenableFree` | `0` | Daily cap for keyless Keenable attempts. |
| `dailyCapKeenable` | `0` | Daily cap for keyed Keenable attempts. |
| `searchDeadlineMs` | `60000` | Wall-clock budget for one search chain. |
| `extractDeadlineMs` | `60000` | Wall-clock budget for one extract chain. |

Existing fields keep their meaning:

- `dailyCapFirecrawl` applies to keyed Firecrawl only.
- `firecrawlApiKeyEnv` remains the keyed Firecrawl credential name.
- `searchProviderOrder` gains `keenable` as an allowed id. New default:
  `firecrawl,keenable,searxng,duckduckgo,tavily,brave,exa`.
- `extractProviderOrder` keeps its default; free modes are expanded
  automatically.

The card gains a "Free tier" group with the toggle and the three cap fields,
plus the Keenable credential name. All labels are added to the English and
Chinese dictionaries in `lib/client.js`.

## Privacy and Security

- Keyless calls never carry credentials.
- `prepareExtractUrl` still runs before the extract chain. It reports whether
  the target is public. Cloud attempts (`firecrawl:free`, `firecrawl:key`,
  `tavily`, `jina`, remote `crawl4ai`) are ineligible for a non-public target
  even when `allowInternalUrls=true`; only local `readability` remains. This
  matches the reference rule that private targets never go to a cloud crawler.
- `firecrawlKeylessFetch=true` is a deliberate cloud boundary: the public URL
  is sent to Firecrawl. The setting's description must say so, and setting it to
  `false` must leave keyed Firecrawl and local readability available.
- SearXNG remains the local/free option and keeps its existing
  `allowInternal: true` dispatcher because the user explicitly configures its
  URL.
- Keyless free-tier responses are untrusted input like any other provider
  response; no new execution or HTML rendering is introduced.

## Backward Compatibility

- Existing configs parse unchanged.
- `freeTierFirst=false` means "interleave free and keyed attempts per
  provider", not "disable keyless". To disable keyless entirely set
  `firecrawlKeylessSearch=false`, `firecrawlKeylessFetch=false`, and
  `keenableEnabled=false`; that reproduces the old provider-level chain, except
  that Firecrawl moves to v2 endpoints.
- The new default `searchProviderOrder` includes `keenable`, so an install that
  never saved the field will start using Keenable after upgrade. This is a new
  third-party destination and must be called out in the changelog. Opt out with
  `keenableEnabled=false` or by removing it from the order.
- Existing `dailyCapFirecrawl` now scopes to keyed Firecrawl. Users who want a
  total cap must set both the keyed and free caps.
- The settings namespace and tool names do not change.

## Testing

Offline unit tests, mocked `fetch`:

1. Attempt expansion: free-before-key globally; provider interleaving when
   `freeTierFirst=false`.
2. Availability matrix: missing key, disabled free mode, missing SearXNG URL.
3. Firecrawl free request has no `Authorization`; keyed request has it.
4. Keenable free uses `/v1/search/public` and `x-keenable-title`; keyed uses
   `/v1/search` and `x-api-key`.
5. Free quota failure falls through to the keyed attempt for the same provider.
6. Key rotation: 401 on key 1, success on key 2; 5xx on key 1 does not try key 2.
7. Caps separation: a free success increments only `firecrawl:free`; a
   `firecrawl:key#2` success increments the shared `firecrawl:key` counter.
8. Circuit breaker separation: a free failure does not open `firecrawl:key`.
9. Cache key changes when a key is added or a free mode is toggled.
10. Settings contract: every new card field is `.volatile()`, and the client
    defaults include it.
11. Eligibility: a free attempt that cannot honor `category`/`freshness` is
    dropped, and `take_screenshot` skips a free attempt that cannot return a
    screenshot.
12. Internal target: with `allowInternalUrls=true`, no cloud attempt receives
    the URL; only local readability runs.
13. Parallel strategies: race/aggregate never include a keyed attempt while a
    free attempt is untried; aggregate labels use `provider:mode`.
14. Deadline: an exhausted run deadline skips the remaining attempts with an
    explicit reason.
15. No network access in tests.

## Rollout

- Version bump to `0.3.0`.
- Update `CHANGELOG.md`, `README.md`, `README.ru.md`, `README.zh.md`, and
  `docs/design/DESIGN.md`.
- Manual verification:
  - No credentials: search succeeds through Firecrawl keyless or Keenable.
  - Credentials present: first call uses the free label.
  - Free tier disabled: first call uses the keyed label.
  - `category=news` and `freshness=day` still reach a provider that honors them.
  - `take_screenshot` still returns a screenshot.
  - With `allowInternalUrls=true`, a private URL reaches only the local fetcher.
  - Private URL extract is blocked by default before any provider.
- No new runtime dependency; keep `npm test` and `npm run check` green.

## Calls Made in This Revision

The builder check surfaced ten gaps. The following calls are mine; override any
of them before implementation:

1. Parallel strategies are tier-bounded: race/aggregate never cross the
   free/keyed boundary.
2. A request filter or screenshot that an attempt cannot honor makes that
   attempt ineligible; filters are never silently dropped.
3. Daily caps are per provider+mode and shared across keys; circuit breaker and
   telemetry stay per label.
4. Cloud attempts are ineligible for non-public targets even when
   `allowInternalUrls=true`.
5. `freeTierFirst=false` means per-provider interleaving, not "disable
   keyless".
6. The new default provider order includes Keenable; upgraders are opted in and
   can opt out with `keenableEnabled=false`.
7. A run-wide deadline (`searchDeadlineMs`, `extractDeadlineMs`, 60 s) bounds the
   longer chain.
8. Untried keys after a short-circuit get one provider-level `skipped` entry,
   not one per key.
9. The external reference is named explicitly and is not treated as vendored
   code.

## Decisions Left to the Builder

These are implementation calls; they do not change the agreed behavior:

- Whether `ProviderError` is a class or a `{ ok:false, kind }` field.
- Whether the expanded label list is built in `chain.js` or `index.js`.
- Whether the free-tier settings are one group or flat fields in the card.
- Exact wording of the privacy warning for `firecrawlKeylessFetch`.
- Whether Keenable is added to the health snapshot in this phase.
- Exact Firecrawl v2 filter parameter names and keyless screenshot support,
  verified against official docs.
- Whether the default deadline is a fixed 60 s or derived from `timeoutMs`.
