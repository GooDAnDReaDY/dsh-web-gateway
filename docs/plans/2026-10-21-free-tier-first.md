# Free-Tier-First Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spend keyless free-tier capacity (Firecrawl, Keenable, local providers) before any API key, with per-mode caps, telemetry, circuit breaker, and a bounded chain.

**Architecture:** A provider is expanded into one or more attempts: `{ provider, mode: 'free'|'key', keyIndex?, apiKey?, label }`. `expandAttempts()` puts every free attempt before every keyed attempt. Each attempt is guarded independently by a label (`firecrawl:free`, `firecrawl:key#2`). Provider runners receive their mode and key explicitly, so a keyless attempt can never carry credentials.

**Tech Stack:** Node 20+, ESM, `node:test`, mocked `fetch`, no new runtime dependency.

**Spec:** `docs/design/2026-10-21-free-tier-first-design.md`

## Global Constraints

- Tool names stay `web_gateway_search`, `web_gateway_extract`, `web_gateway_research`.
- Do not register `web_search` or `web_fetch`.
- Every card-editable `Config` field must be `.volatile()` and unwrapped by `readConfig`.
- Settings namespace is `dsh-web-gateway`; card writes use `scope.set()`, reads use `getSnapshot()` / `subscribe()`.
- Host refresh listens on `loader/volatile-update`.
- `allowInternalUrls` stays off by default.
- No secrets in `skipped`, telemetry, cache keys, or logs.
- No new runtime dependency. Keep `npm test` and `npm run check` green.
- Peer ranges stay `^0.1.7-rc.2 || ^0.2.0-rc.1`.
- Keyless calls must not send `Authorization` or `X-API-Key`.

## Review Focus

1. `category=news` or `freshness=day` must not be silently dropped when a free provider wins; an attempt that cannot honor a filter must be ineligible.
2. `take_screenshot=true` must still return a screenshot; free attempts that cannot return one must be skipped.
3. With `allowInternalUrls=true`, an internal URL must reach only the local `readability` extractor, never a cloud provider.
4. Every key of a provider, including `firecrawl:key#2`, must share the provider's keyed daily cap and must not become unlimited.
5. A chain with many attempts must not outlive the DSH tool budget; a run-wide deadline must skip remaining attempts with an explicit reason.

---

### Task 1: Attempt model and expansion

**Files:**
- Create: `lib/attempts.js`
- Test: `test/attempts.test.mjs`

**Interfaces:**
- Produces:
  - `attemptLabel(provider: string, mode: 'free'|'key', keyIndex?: number): string`
  - `normalizeCapLabel(label: string): string`
  - `supportsRequestFilters(provider: string, kind: 'search'|'extract', request: object): boolean`
  - `expandAttempts({ kind, order, cfg, keys, request }): Attempt[]`
  - `Attempt = { provider, mode, keyIndex?, apiKey?, label }`
- `keys` shape: `{ [provider: string]: string[] }`.
- `request` shape: `{ category?, freshness?, includeDomains?, excludeDomains?, takeScreenshot?, publicTarget? }`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { attemptLabel, normalizeCapLabel, expandAttempts, supportsRequestFilters } from '../lib/attempts.js'

test('attempt labels encode mode and key index', () => {
  assert.equal(attemptLabel('firecrawl', 'free'), 'firecrawl:free')
  assert.equal(attemptLabel('firecrawl', 'key', 0), 'firecrawl:key')
  assert.equal(attemptLabel('firecrawl', 'key', 1), 'firecrawl:key#2')
  assert.equal(normalizeCapLabel('firecrawl:key#2'), 'firecrawl:key')
  assert.equal(normalizeCapLabel('firecrawl:free'), 'firecrawl:free')
})

test('global free-first puts every free attempt before every keyed attempt', () => {
  const attempts = expandAttempts({
    kind: 'search',
    order: ['firecrawl', 'keenable', 'tavily'],
    cfg: { firecrawlKeylessSearch: true, keenableEnabled: true, freeTierFirst: true },
    keys: { firecrawl: ['fc1', 'fc2'], keenable: ['k1'], tavily: ['tv1'] },
    request: { category: 'general', freshness: 'any' },
  })
  assert.deepEqual(attempts.map((a) => a.label), [
    'firecrawl:free', 'keenable:free',
    'firecrawl:key', 'firecrawl:key#2', 'keenable:key', 'tavily:key',
  ])
})

test('freeTierFirst=false interleaves per provider', () => {
  const attempts = expandAttempts({
    kind: 'search',
    order: ['firecrawl', 'keenable'],
    cfg: { firecrawlKeylessSearch: true, keenableEnabled: true, freeTierFirst: false },
    keys: { firecrawl: ['fc1'], keenable: ['k1'] },
    request: { category: 'general', freshness: 'any' },
  })
  assert.deepEqual(attempts.map((a) => a.label), [
    'firecrawl:free', 'firecrawl:key', 'keenable:free', 'keenable:key',
  ])
})

test('ineligible attempts are dropped', () => {
  assert.equal(supportsRequestFilters('duckduckgo', 'search', { category: 'general', freshness: 'day' }), false)
  assert.equal(supportsRequestFilters('keenable', 'search', { category: 'news', freshness: 'any' }), false)
  assert.equal(supportsRequestFilters('exa', 'search', { category: 'code', freshness: 'day' }), true)
  assert.equal(supportsRequestFilters('readability', 'extract', { takeScreenshot: true }), false)
  assert.equal(supportsRequestFilters('firecrawl', 'extract', { takeScreenshot: true }), true)

  const attempts = expandAttempts({
    kind: 'extract',
    order: ['firecrawl', 'jina', 'readability'],
    cfg: { firecrawlKeylessFetch: true },
    keys: {},
    request: { takeScreenshot: true, publicTarget: true },
  })
  assert.deepEqual(attempts.map((a) => a.label), ['firecrawl:free'])
})

test('disabling keyless leaves keyed attempts only', () => {
  const attempts = expandAttempts({
    kind: 'search',
    order: ['firecrawl'],
    cfg: { firecrawlKeylessSearch: false, freeTierFirst: true },
    keys: { firecrawl: ['fc1'] },
    request: { category: 'general', freshness: 'any' },
  })
  assert.deepEqual(attempts.map((a) => a.label), ['firecrawl:key'])
})

test('non-public targets keep only the local readable extractor', () => {
  const attempts = expandAttempts({
    kind: 'extract',
    order: ['firecrawl', 'jina', 'readability'],
    cfg: { firecrawlKeylessFetch: true },
    keys: { firecrawl: ['fc1'] },
    request: { publicTarget: false },
  })
  assert.deepEqual(attempts.map((a) => a.label), ['readability:free'])
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/attempts.test.mjs`
Expected: FAIL with `Cannot find module '../lib/attempts.js'`.

- [ ] **Step 3: Implement `lib/attempts.js`**

Define `CATEGORY_SUPPORT` and `FRESHNESS_SUPPORT` tables from the spec. Firecrawl supports all four categories; Keenable supports `general` only; DuckDuckGo and Brave support `general` only; Tavily supports `general` and `news`; Exa and SearXNG support all four. Freshness is unsupported only by DuckDuckGo. For extract, only `takeScreenshot` and `publicTarget` matter: screenshot is limited to `firecrawl` and `crawl4ai`; non-public targets are limited to `readability`.

`attemptsFor(provider, kind, cfg, keys, request)` returns free attempts first, then one key attempt per key. Respect `firecrawlKeylessSearch`, `firecrawlKeylessFetch`, `keenableEnabled`, `jinaEnabled`, `readabilityEnabled`. When `firecrawlKeylessSearch` is false, omit the free attempt; if no key exists, return one `key` attempt with `apiKey: undefined` so the `no <NAME>` reason stays visible. When `keenableEnabled` is false, return one `free` attempt so the disabled reason stays visible. For any provider with no keys, return a single `key` attempt with `apiKey: undefined`. For SearXNG and DuckDuckGo, always return one `free` attempt so their configuration errors stay visible.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/attempts.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/attempts.js test/attempts.test.mjs
git commit -m "feat: add free-first attempt model"
```

---

### Task 2: Key parsing and provider errors

**Files:**
- Modify: `lib/providers.js` (near `resolveApiKey`)
- Test: `test/provider-errors.test.mjs`

**Interfaces:**
- Produces:
  - `splitApiKeys(value: string|undefined|null): string[]`
  - `resolveApiKeys(ctx, ref): Promise<string[]>`
  - `class ProviderError extends Error { kind: 'config'|'auth'|'quota'|'rate'|'server'|'network'|'empty'|'policy' }`
  - `classifyHttpError(status: number, detail?: string): ProviderError['kind']`
- `resolveApiKeys` uses the existing `resolveApiKey`, then splits and deduplicates.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { splitApiKeys, resolveApiKeys, classifyHttpError, ProviderError } from '../lib/providers.js'

test('splitApiKeys trims, drops empties, dedupes', () => {
  assert.deepEqual(splitApiKeys(' a, b ,, a '), ['a', 'b'])
  assert.deepEqual(splitApiKeys(undefined), [])
})

test('resolveApiKeys reads a comma-separated credential', async () => {
  const ctx = { credentials: { resolve: async () => ({ value: 'k1, k2' }) } }
  assert.deepEqual(await resolveApiKeys(ctx, 'X'), ['k1', 'k2'])
})

test('classifyHttpError maps status classes', () => {
  assert.equal(classifyHttpError(401), 'auth')
  assert.equal(classifyHttpError(402), 'quota')
  assert.equal(classifyHttpError(429), 'rate')
  assert.equal(classifyHttpError(500), 'server')
  assert.equal(classifyHttpError(432), 'quota')
  assert.equal(classifyHttpError(433), 'quota')
})

test('ProviderError carries its kind', () => {
  const err = new ProviderError('x', 'rate')
  assert.equal(err.kind, 'rate')
  assert.ok(err instanceof Error)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/provider-errors.test.mjs`
Expected: FAIL with missing exports.

- [ ] **Step 3: Implement in `lib/providers.js`**

`splitApiKeys` splits on commas, trims, drops empties, dedupes. `resolveApiKeys` awaits `resolveApiKey(ctx, ref)` and returns `splitApiKeys(value)`. `classifyHttpError` maps 401/403 to `auth`, 402/432/433 and quota language to `quota`, 429 to `rate`, 5xx to `server`, otherwise `server`. `ProviderError` sets `name = 'ProviderError'`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/provider-errors.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/providers.js test/provider-errors.test.mjs
git commit -m "feat: add provider error kinds and multi-key parsing"
```

---

### Task 3: Firecrawl v2 search with free and keyed modes

**Files:**
- Modify: `lib/providers.js` (`firecrawlSearch`)
- Modify: `lib/filters.js` (add `freshnessToFirecrawlTbs`)
- Test: `test/firecrawl-v2.test.mjs`
- Modify: `test/providers.test.mjs` (replace the v1 `data: [...]` fixture with `data.web`)

**Interfaces:**
- Consumes: `classifyHttpError`, `ProviderError`, `splitApiKeys`.
- Produces: `firecrawlSearch(ctx, cfg, query, limit, depth, signal, fetchImpl, filters, opts)` where `opts = { mode?: 'free'|'key', apiKey?: string }`.
- Produces: `freshnessToFirecrawlTbs(freshness): 'qdr:d'|'qdr:w'|'qdr:m'|undefined`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { firecrawlSearch } from '../lib/providers.js'
import { freshnessToFirecrawlTbs } from '../lib/filters.js'

test('free Firecrawl search omits Authorization and uses v2', async () => {
  let seen
  const out = await firecrawlSearch(
    {}, { firecrawlKeylessSearch: true }, 'q', 5, 'basic', undefined,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({
        success: true,
        data: { web: [{ title: 'A', url: 'https://a.test', description: 'D' }] },
      }), { status: 200 })
    },
    {},
    { mode: 'free' },
  )
  assert.equal(seen.url, 'https://api.firecrawl.dev/v2/search')
  assert.equal(seen.headers.authorization, undefined)
  assert.equal(out.ok, true)
  assert.equal(out.results[0].url, 'https://a.test')
})

test('keyed Firecrawl search sends bearer auth', async () => {
  let auth
  await firecrawlSearch(
    {}, {}, 'q', 5, 'basic', undefined,
    async (_url, init) => {
      auth = init.headers.authorization
      return new Response(JSON.stringify({ success: true, data: { web: [] } }), { status: 200 })
    },
    {},
    { mode: 'key', apiKey: 'fc-key' },
  )
  assert.equal(auth, 'Bearer fc-key')
})

test('Firecrawl search maps category and freshness', async () => {
  let body
  await firecrawlSearch(
    {}, {}, 'q', 5, 'basic', undefined,
    async (_url, init) => {
      body = JSON.parse(init.body)
      return new Response(JSON.stringify({ success: true, data: { news: [] } }), { status: 200 })
    },
    { category: 'news', freshness: 'day' },
    { mode: 'free' },
  )
  assert.deepEqual(body.sources, ['news'])
  assert.equal(body.tbs, 'qdr:d')
  assert.equal(freshnessToFirecrawlTbs('week'), 'qdr:w')
  assert.equal(freshnessToFirecrawlTbs('month'), 'qdr:m')
  assert.equal(freshnessToFirecrawlTbs('any'), undefined)
})

test('Firecrawl 429 becomes a rate ProviderError', async () => {
  await assert.rejects(
    () => firecrawlSearch(
      {}, {}, 'q', 5, 'basic', undefined,
      async () => new Response('slow down', { status: 429 }),
      {},
      { mode: 'free' },
    ),
    (err) => err.kind === 'rate',
  )
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/firecrawl-v2.test.mjs`
Expected: FAIL because the endpoint is `/v1/search` and the response parser expects `data`.

- [ ] **Step 3: Implement the v2 request**

Build the body as `{ query, limit, timeout }`; set `sources` to `['news']` for `category === 'news'`, otherwise `['web']`; set `categories` to `['developer']` for `code` and `['research']` for `academic`; set `tbs` from `freshnessToFirecrawlTbs`. Pass `includeDomains` or `excludeDomains` only when exactly one list is non-empty (Firecrawl rejects both). Parse `data.news` for news and `data.web` otherwise, mapping `description` or `snippet` into `snippet`. Convert non-2xx responses into `ProviderError` with `classifyHttpError`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/firecrawl-v2.test.mjs test/providers.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/providers.js lib/filters.js test/firecrawl-v2.test.mjs test/providers.test.mjs
git commit -m "feat: move Firecrawl search to v2 with free and keyed modes"
```

---

### Task 4: Firecrawl v2 extract with free and keyed modes

**Files:**
- Modify: `lib/providers.js` (`firecrawlExtract`)
- Test: `test/firecrawl-v2.test.mjs`

**Interfaces:**
- Produces: `firecrawlExtract(ctx, cfg, url, signal, fetchImpl, opts)` where `opts = { mode?: 'free'|'key', apiKey?: string, takeScreenshot?: boolean, dir?: string }`.

- [ ] **Step 1: Write the failing tests**

```js
test('free Firecrawl extract omits Authorization and sends v2 scrape fields', async () => {
  let seen
  const out = await firecrawlExtract(
    {}, {}, 'https://example.com', undefined,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ success: true, data: { markdown: '# hi' } }), { status: 200 })
    },
    { mode: 'free', takeScreenshot: true, dir: tmpDir },
  )
  assert.equal(seen.url, 'https://api.firecrawl.dev/v2/scrape')
  assert.equal(seen.headers.authorization, undefined)
  assert.deepEqual(seen.body.formats, ['markdown', 'screenshot'])
  assert.equal(seen.body.maxAge, 0)
  assert.equal(seen.body.storeInCache, false)
  assert.equal(seen.body.skipTlsVerification, false)
  assert.equal(out.ok, true)
})

test('keyed Firecrawl extract sends bearer auth', async () => {
  let auth
  await firecrawlExtract(
    {}, {}, 'https://example.com', undefined,
    async (_url, init) => {
      auth = init.headers.authorization
      return new Response(JSON.stringify({ success: true, data: { markdown: '# hi' } }), { status: 200 })
    },
    { mode: 'key', apiKey: 'fc-key' },
  )
  assert.equal(auth, 'Bearer fc-key')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/firecrawl-v2.test.mjs`
Expected: FAIL because the endpoint is `/v1/scrape` and auth is always required.

- [ ] **Step 3: Implement the v2 request**

Use `/v2/scrape`, omit `Authorization` in free mode, send `Bearer` in key mode. Send `{ url, formats, onlyMainContent: true, maxAge: 0, storeInCache: false, skipTlsVerification: false }`. Keep `persistScreenshot` behavior. Convert non-2xx responses into `ProviderError`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/firecrawl-v2.test.mjs test/providers.test.mjs test/release-2.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/providers.js test/firecrawl-v2.test.mjs
git commit -m "feat: add keyless Firecrawl extract"
```

---

### Task 5: Keenable search provider

**Files:**
- Modify: `lib/providers.js` (add `keenableSearch`)
- Modify: `lib/filters.js` (add `freshnessToKeenableAfter`)
- Test: `test/keenable.test.mjs`

**Interfaces:**
- Produces: `keenableSearch(ctx, cfg, query, limit, signal, fetchImpl, filters, opts)` where `opts = { mode?: 'free'|'key', apiKey?: string }`.
- Produces: `freshnessToKeenableAfter(freshness): '1d'|'7d'|'30d'|undefined`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { keenableSearch } from '../lib/providers.js'

test('keyless Keenable uses the public endpoint and title header', async () => {
  let seen
  const out = await keenableSearch(
    {}, {}, 'q', 5, undefined,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [{ title: 'K', url: 'https://k.test', snippet: 'S' }] }), { status: 200 })
    },
    { freshness: 'week' },
    { mode: 'free' },
  )
  assert.equal(seen.url, 'https://api.keenable.ai/v1/search/public')
  assert.equal(seen.headers['X-Keenable-Title'], 'dsh-web-gateway')
  assert.equal(seen.headers['X-API-Key'], undefined)
  assert.equal(seen.body.published_after, '7d')
  assert.equal(out.ok, true)
  assert.equal(out.results[0].url, 'https://k.test')
})

test('keyed Keenable uses the authenticated endpoint and X-API-Key', async () => {
  let seen
  await keenableSearch(
    {}, {}, 'q', 5, undefined,
    async (url, init) => {
      seen = { url, headers: init.headers }
      return new Response(JSON.stringify({ results: [] }), { status: 200 })
    },
    {},
    { mode: 'key', apiKey: 'keen-key' },
  )
  assert.equal(seen.url, 'https://api.keenable.ai/v1/search')
  assert.equal(seen.headers['X-API-Key'], 'keen-key')
  assert.equal(seen.headers['X-Keenable-Title'], undefined)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/keenable.test.mjs`
Expected: FAIL with missing export.

- [ ] **Step 3: Implement `keenableSearch`**

Choose `/v1/search/public` with `X-Keenable-Title: dsh-web-gateway` in free mode, `/v1/search` with `X-API-Key` in key mode. Body: `{ query, max_results: Math.min(limit, 50) }`, plus `published_after` from freshness. Map `results[]` to `{ title, url, snippet: snippet || description }`. Return `{ ok: results.length > 0, provider: 'keenable', results, reason }`. Map 401/403/402/429 to `ProviderError` kinds.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/keenable.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/providers.js lib/filters.js test/keenable.test.mjs
git commit -m "feat: add Keenable search provider"
```

---

### Task 6: Per-mode caps and telemetry rates

**Files:**
- Modify: `lib/caps.js` (`capsFromConfig`)
- Modify: `lib/telemetry.js` (label-aware rate)
- Test: `test/caps.test.mjs`, `test/telemetry-labels.test.mjs`

**Interfaces:**
- Consumes: `normalizeCapLabel` from `lib/attempts.js`.
- Produces: `capsFromConfig(cfg)` map keyed by `firecrawl:free`, `firecrawl:key`, `keenable:free`, `keenable:key`, `tavily`, `brave`, `exa`, `searxng`, `duckduckgo`, `crawl4ai`, `jina`, `readability`.
- Produces: `makeTelemetry().snapshot()` treats `*:free` as `$0` and strips `:key#N` for the provider rate.

- [ ] **Step 1: Write the failing tests**

```js
test('capsFromConfig exposes free and keyed labels', () => {
  const caps = capsFromConfig({
    dailyCapFirecrawlFree: 100,
    dailyCapFirecrawl: 10,
    dailyCapKeenableFree: 200,
    dailyCapKeenable: 20,
  })
  assert.equal(caps['firecrawl:free'], 100)
  assert.equal(caps['firecrawl:key'], 10)
  assert.equal(caps['keenable:free'], 200)
  assert.equal(caps['keenable:key'], 20)
})

test('telemetry charges free labels zero and keyed labels the provider rate', () => {
  const tel = makeTelemetry()
  tel.record('firecrawl:free', 50, true)
  tel.record('firecrawl:key#2', 60, true)
  const snap = tel.snapshot()
  assert.equal(snap.providers['firecrawl:free'].estimatedUsd, 0)
  assert.equal(snap.providers['firecrawl:key#2'].estimatedUsd, 0.005)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/caps.test.mjs test/telemetry-labels.test.mjs`
Expected: FAIL with missing labels and wrong rate for the keyed label.

- [ ] **Step 3: Implement**

`capsFromConfig` adds the four mode labels while keeping the existing provider keys. In `lib/telemetry.js`, add a local `rateForLabel(label)` that returns `0` for labels ending in `:free`, otherwise `PROVIDER_COST_USD[normalizeProvider(label)]` where `normalizeProvider` strips `:key#N` and `:key`. Keep the existing snapshot shape.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/caps.test.mjs test/telemetry-labels.test.mjs test/release-2.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/caps.js lib/telemetry.js test/caps.test.mjs test/telemetry-labels.test.mjs
git commit -m "feat: track free and keyed usage separately"
```

---

### Task 7: Chain ids, labels, short-circuit, and deadline

**Files:**
- Modify: `lib/chain.js`
- Test: `test/chain.test.mjs`, `test/release-2.test.mjs`

**Interfaces:**
- `SEARCH_PROVIDER_IDS = ['firecrawl','keenable','searxng','duckduckgo','tavily','brave','exa']`.
- `runProviderChain(attempts, opts)` accepts `opts = { deadlineAt?: number, signal?: AbortSignal }`.
- Attempt wrappers may carry `{ name, provider, mode }`.
- When a keyed attempt fails with `kind in ['server','network','empty']`, remaining keyed attempts of the same provider are skipped with one entry:
  `{ provider: '<provider>:key', reason: 'remaining keys not tried after server/network/empty failure' }`.

- [ ] **Step 1: Write the failing tests**

```js
test('default search order includes keenable', () => {
  assert.deepEqual([...SEARCH_PROVIDER_IDS], ['firecrawl', 'keenable', 'searxng', 'duckduckgo', 'tavily', 'brave', 'exa'])
  assert.equal(DEFAULT_SEARCH_ORDER, SEARCH_PROVIDER_IDS.join(','))
})

test('runProviderChain skips remaining keys after a server failure', async () => {
  const ran = []
  const attempts = [
    { name: 'firecrawl:key', provider: 'firecrawl', mode: 'key', run: async () => { ran.push(1); return { ok: false, provider: 'firecrawl:key', reason: 'HTTP 500', kind: 'server' } } },
    { name: 'firecrawl:key#2', provider: 'firecrawl', mode: 'key', run: async () => { ran.push(2); return { ok: true, provider: 'firecrawl:key#2' } } },
  ]
  const out = await runProviderChain(attempts)
  assert.equal(out.ok, false)
  assert.deepEqual(ran, [1])
  assert.equal(out.skipped[1].provider, 'firecrawl:key')
  assert.match(out.skipped[1].reason, /remaining keys/)
})

test('runProviderChain stops at the deadline', async () => {
  const ran = []
  const out = await runProviderChain([
    { name: 'a', provider: 'a', mode: 'free', run: async () => { ran.push('a'); return { ok: false, provider: 'a', reason: 'empty' } } },
    { name: 'b', provider: 'b', mode: 'free', run: async () => { ran.push('b'); return { ok: true, provider: 'b' } } },
  ], { deadlineAt: Date.now() - 1 })
  assert.equal(out.ok, false)
  assert.deepEqual(ran, [])
  assert.match(out.skipped[0].reason, /deadline/)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/chain.test.mjs`
Expected: FAIL because `keenable` is absent, short-circuit is missing, and the deadline option is ignored.

- [ ] **Step 3: Implement**

Update the provider id list. In `runProviderChain`, before each attempt check `deadlineAt`; on a spent deadline push the skip reason and `continue`. Track `skipKeyProvider` after a `server`/`network`/`empty` failure on a key attempt. Pass `opts.signal` to `attempt.run`. Leave `runProviderRace` and `runProviderAggregate` behavior intact except that their attempt names are already labels; the caller passes tier-scoped attempt lists.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/chain.test.mjs test/release-2.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/chain.js test/chain.test.mjs
git commit -m "feat: add keenable to the chain and bound fallback runs"
```

---

### Task 8: Label-aware guards

**Files:**
- Create: `lib/guards.js`
- Test: `test/guards.test.mjs`

**Interfaces:**
- Produces: `makeGuards({ dailyCaps, circuitBreaker, telemetry, capsFromConfig }): { withGuards(attempt, cfg, run) }`.
- `withGuards` returns `async (overrideSignal?) => outcome`, forces `outcome.provider = attempt.label`, and uses `normalizeCapLabel(attempt.label)` for the daily cap; circuit breaker and telemetry use the full label.

- [ ] **Step 1: Write the failing tests**

```js
test('a free success increments only the free cap', async () => {
  const checks = []
  const records = []
  const dailyCaps = {
    check: (label, cap) => { checks.push([label, cap]); return { ok: true } },
    record: (label) => { records.push(label) },
  }
  const { withGuards } = makeGuards({
    dailyCaps,
    circuitBreaker: { check: () => ({ ok: true }), recordSuccess: () => {}, recordFailure: () => {} },
    telemetry: { record: () => {} },
    capsFromConfig: () => ({ 'firecrawl:free': 100, 'firecrawl:key': 10 }),
  })
  const run = withGuards({ label: 'firecrawl:free' }, {}, async () => ({ ok: true, provider: 'firecrawl' }))
  const out = await run()
  assert.equal(out.provider, 'firecrawl:free')
  assert.deepEqual(checks, [['firecrawl:free', 100]])
  assert.deepEqual(records, ['firecrawl:free'])
})

test('firecrawl:key#2 shares the keyed cap', async () => {
  const checks = []
  const { withGuards } = makeGuards({
    dailyCaps: { check: (label, cap) => { checks.push([label, cap]); return { ok: true } }, record: () => {} },
    circuitBreaker: { check: () => ({ ok: true }), recordSuccess: () => {}, recordFailure: () => {} },
    telemetry: { record: () => {} },
    capsFromConfig: () => ({ 'firecrawl:key': 10 }),
  })
  const run = withGuards({ label: 'firecrawl:key#2' }, {}, async () => ({ ok: true }))
  await run()
  assert.deepEqual(checks, [['firecrawl:key', 10]])
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/guards.test.mjs`
Expected: FAIL with missing module.

- [ ] **Step 3: Implement `lib/guards.js`**

Move the guard logic from `lib/index.js` `withGuards`. Accept the four dependencies. Use `normalizeCapLabel` for daily caps. Use the full label for circuit breaker and telemetry. On success, override `provider` with the label. On failure, keep the label in the returned value.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/guards.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/guards.js test/guards.test.mjs
git commit -m "feat: guard attempts by mode and label"
```

---

### Task 9: Config fields and search wiring

**Files:**
- Modify: `lib/index.js` (Config, imports, `apply`, `searchRunners`, `runSearch`, `web_gateway_search`)
- Modify: `test/settings-contract.test.mjs` (default `searchProviderOrder`)
- Test: `test/free-tier-search.test.mjs`

**Interfaces:**
- New `Config` volatile fields: `freeTierFirst`, `firecrawlKeylessSearch`, `firecrawlKeylessFetch`, `keenableEnabled`, `keenableApiKeyEnv`, `dailyCapFirecrawlFree`, `dailyCapKeenableFree`, `dailyCapKeenable`, `searchDeadlineMs`, `extractDeadlineMs`.
- `searchProviderOrder` default becomes `firecrawl,keenable,searxng,duckduckgo,tavily,brave,exa`.
- `buildSearchAttempts(cfg, filters)` resolves keys and returns `{ name, provider, mode, run }[]`.
- `runSearch` uses `expandAttempts`, `runProviderChain`, and tier-scoped `runProviderRace` / `runProviderAggregate`.
- Cache key uses `attempts.map((a) => a.name).join('>')`.
- `web_gateway_search` `timeoutMs` getter returns `searchDeadlineMs + 5000`.

- [ ] **Step 1: Write the failing tests**

```js
test('free-first search uses the keyless Firecrawl call first', async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.authorization })
    return new Response(JSON.stringify({
      success: true,
      data: { web: [{ title: 'A', url: 'https://a.test', description: 'D' }] },
    }), { status: 200 })
  }
  try {
    const ctx = makeFakeCtx({ FIRECRAWL_API_KEY: 'fc-key' })
    apply(ctx, {
      firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY',
      searchProviderOrder: 'firecrawl',
      diskCacheEnabled: false,
      freeTierFirst: true,
    })
    const result = await ctx.tools.web_gateway_search.execute({ query: 'q' }, { signal: undefined })
    assert.equal(result.provider, 'firecrawl:free')
    assert.equal(calls[0].auth, undefined)
  } finally {
    globalThis.fetch = original
  }
})

test('a free 429 falls through to the keyed Firecrawl attempt', async () => {
  let call = 0
  globalThis.fetch = async (_url, init) => {
    call += 1
    if (call === 1) return new Response('rate', { status: 429 })
    return new Response(JSON.stringify({
      success: true,
      data: { web: [{ title: 'B', url: 'https://b.test', description: 'D' }] },
    }), { status: 200 })
  }
  // ... same apply as above; assert result.provider === 'firecrawl:key'
})
```

```

test('key rotation uses the next key after an auth failure', async () => {
  let call = 0
  globalThis.fetch = async (_url, init) => {
    call += 1
    if (call === 1) {
      assert.match(init.headers.authorization, /fc1/)
      return new Response('bad key', { status: 401 })
    }
    assert.match(init.headers.authorization, /fc2/)
    return new Response(JSON.stringify({
      success: true,
      data: { web: [{ title: 'C', url: 'https://c.test', description: 'D' }] },
    }), { status: 200 })
  }
  // apply with firecrawlKeylessSearch:false, credential value "fc1,fc2"
  // assert result.provider === 'firecrawl:key#2'
})

test('race never starts a keyed attempt before the free tier settles', async () => {
  let freeSettled = false
  globalThis.fetch = async (url, init) => {
    const keyed = Boolean(init?.headers?.authorization)
    if (!keyed) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      freeSettled = true
      return new Response('rate', { status: 429 })
    }
    assert.equal(freeSettled, true, 'keyed attempt raced an untried free attempt')
    return new Response(JSON.stringify({
      success: true,
      data: { web: [{ title: 'D', url: 'https://d.test', description: 'D' }] },
    }), { status: 200 })
  }
  // apply with searchStrategy:'race', searchProviderOrder:'firecrawl'
  // assert result.provider === 'firecrawl:key'
})

```

Use a temp `DSH_PROFILE_DIR` for the test so daily caps and disk cache do not touch the real home; set `diskCacheEnabled: false`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/free-tier-search.test.mjs`
Expected: FAIL because `apply` still calls the keyed Firecrawl first and reports `firecrawl`.

- [ ] **Step 3a: Add the Config fields**

Add the ten volatile fields from the spec and change the `searchProviderOrder` default to `firecrawl,keenable,searxng,duckduckgo,tavily,brave,exa`. Update the `settings-contract` default-order assertion.

- [ ] **Step 3b: Add `buildSearchAttempts`**

Add `async function buildSearchAttempts(cfg, filters)` in `apply`. Resolve `firecrawl`, `keenable`, `tavily`, `brave`, and `exa` keys with `resolveApiKeys`. Call `expandAttempts({ kind:'search', order, cfg, keys, request: filters })` and map each attempt to `{ name: attempt.label, provider: attempt.provider, mode: attempt.mode, run: searchRunners[attempt.provider](cfg, query, limit, depth, signal, filters, attempt) }`.

- [ ] **Step 3c: Update runner signatures**

Add the `attempt` parameter to every `searchRunners` entry and pass `{ mode: attempt.mode, apiKey: attempt.apiKey }` to Firecrawl, Keenable, Tavily, Brave, and Exa. In those provider functions, prefer `opts.apiKey` over credential resolution. SearXNG and DuckDuckGo ignore the attempt.

- [ ] **Step 3d: Update `runSearch`**

Use `buildSearchAttempts`. For `fallback`, call `runProviderChain(attempts, { deadlineAt: Date.now() + searchDeadlineMs })`. For `race`/`aggregate` with `freeTierFirst`, split attempts by `attempt.mode` and run the free tier first, then the keyed tier. Update the cache key to use `attempts.map((a) => a.name).join('>')`.

- [ ] **Step 3e: Update the tool timeout**

Change the `web_gateway_search` `timeoutMs` getter to `Number(getConfig().searchDeadlineMs) + 5000`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/free-tier-search.test.mjs test/settings-contract.test.mjs test/chain.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/index.js test/free-tier-search.test.mjs test/settings-contract.test.mjs
git commit -m "feat: wire free-first search attempts"
```

---

### Task 10: Extract wiring and internal-target policy

**Files:**
- Modify: `lib/url-policy.js` (add `inspectExtractUrl`)
- Modify: `lib/index.js` (`runExtract`, `extractRunners`, `web_gateway_extract`, `web_gateway_research`)
- Test: `test/url-policy.test.mjs`, `test/free-tier-extract.test.mjs`

**Interfaces:**
- Produces: `inspectExtractUrl(input, opts): Promise<{ url: URL, publicTarget: boolean }>`.
- `expandAttempts` extract request includes `{ takeScreenshot, publicTarget }`.
- `extractRunners` accepts the attempt and passes `{ mode, apiKey }` into `firecrawlExtract`, `tavilyExtract`, and `crawl4aiExtract`.
- `web_gateway_extract` uses `inspectExtractUrl` instead of `prepareExtractUrl`.
- `web_gateway_research` uses `inspectExtractUrl` for each source.
- `web_gateway_extract` `timeoutMs` getter returns `extractDeadlineMs + 5000`.

- [ ] **Step 1: Write the failing tests**

```js
test('inspectExtractUrl reports a private target without throwing when allowed', async () => {
  const out = await inspectExtractUrl('http://127.0.0.1/admin', { allowInternal: true })
  assert.equal(out.publicTarget, false)
  assert.equal(out.url.hostname, '127.0.0.1')
})

test('internal target keeps only readability in the extract chain', async () => {
  // apply with allowInternalUrls: true, firecrawl key present, fetch mocked.
  // Assert no request goes to api.firecrawl.dev and provider is readability:free.
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/url-policy.test.mjs test/free-tier-extract.test.mjs`
Expected: FAIL with missing `inspectExtractUrl` and because extract still starts with keyed Firecrawl.

- [ ] **Step 3a: Add `inspectExtractUrl`**

In `lib/url-policy.js`, return `{ url, publicTarget }`. It throws for invalid scheme, embedded credentials, or DNS failure; it does not throw for a private target when `allowInternal` is true, and it sets `publicTarget: false` in that case.

- [ ] **Step 3b: Build extract attempts**

Add `async function buildExtractAttempts(cfg, request)` in `apply`. Resolve Firecrawl, Tavily, and Crawl4AI keys. Call `expandAttempts({ kind:'extract', order, cfg, keys, request })` and map each attempt to `{ name, provider, mode, run: extractRunners[provider](cfg, url, signal, opts, attempt) }`.

- [ ] **Step 3c: Update extract runners**

Add the `attempt` parameter and pass `{ mode, apiKey }` to Firecrawl, Tavily, and Crawl4AI. Jina and readability ignore it. `runExtract` accepts `{ takeScreenshot, publicTarget }` and passes it to `expandAttempts`.

- [ ] **Step 3d: Use `inspectExtractUrl` in both tools**

In `web_gateway_extract`, replace `prepareExtractUrl` with `inspectExtractUrl` and pass `publicTarget` into `runExtract`. In `web_gateway_research`, do the same for each result URL. Change the extract `timeoutMs` getter to `extractDeadlineMs + 5000` and the research getter to `searchDeadlineMs + extractDeadlineMs + 10000`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/url-policy.test.mjs test/free-tier-extract.test.mjs test/providers.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/url-policy.js lib/index.js test/url-policy.test.mjs test/free-tier-extract.test.mjs
git commit -m "feat: wire free-first extract and block internal cloud targets"
```

---

### Task 11: Settings card

**Files:**
- Modify: `lib/client.js`
- Test: `test/settings-contract.test.mjs`, `test/client-free-tier.test.mjs`

**Interfaces:**
- Card defaults add every new Config field.
- English and Chinese dictionaries add labels for the free-tier toggles and caps.
- Card renders checkboxes for `freeTierFirst`, `firecrawlKeylessSearch`, `firecrawlKeylessFetch`, `keenableEnabled`; text for `keenableApiKeyEnv`; numbers for the three caps and two deadlines.
- `firecrawlKeylessFetch` carries a visible cloud-boundary warning.

- [ ] **Step 1: Write the failing tests**

```js
test('card defaults include every new free-tier field', async () => {
  const client = await readFile(resolve(root, 'lib/client.js'), 'utf8')
  for (const key of ['freeTierFirst', 'firecrawlKeylessSearch', 'firecrawlKeylessFetch', 'keenableEnabled', 'keenableApiKeyEnv', 'dailyCapFirecrawlFree', 'dailyCapKeenableFree', 'dailyCapKeenable', 'searchDeadlineMs', 'extractDeadlineMs']) {
    assert.match(client, new RegExp(`${key}\\s*:`))
  }
})

test('card exposes the keyless fetch cloud warning', async () => {
  const client = await readFile(resolve(root, 'lib/client.js'), 'utf8')
  assert.match(client, /cloud/i)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/settings-contract.test.mjs test/client-free-tier.test.mjs`
Expected: FAIL because the defaults and labels are absent.

- [ ] **Step 3: Implement**

Add the fields to `defaults`, the English/Chinese dictionaries, and the form in `SettingsBody`. Keep every new field `.volatile()` in `Config` so `settings-contract` passes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/settings-contract.test.mjs test/client-free-tier.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/client.js test/settings-contract.test.mjs test/client-free-tier.test.mjs
git commit -m "feat: add free-tier settings to the card"
```

---

### Task 12: Docs, version, and full verification

**Files:**
- Modify: `package.json` (version `0.3.0`)
- Modify: `CHANGELOG.md`
- Modify: `README.md`, `README.ru.md`, `README.zh.md`
- Modify: `docs/design/DESIGN.md`

- [ ] **Step 1: Update the version and changelog**

Set `package.json` version to `0.3.0`. Add a `## 0.3.0` section describing free-first ordering, Firecrawl keyless search/extract, Keenable, per-mode caps, multi-key rotation, and the upgrade note that Keenable joins the default order.

- [ ] **Step 2: Update the README trio and DESIGN.md**

Document the new default order, the free-tier toggles, the cloud boundary of `firecrawlKeylessFetch`, the per-mode caps, the deadlines, and the `provider:mode` labels in `skipped` and results. Update the DESIGN.md roadmap line.

- [ ] **Step 3: Run the full suite**

Run: `npm test`
Expected: all tests pass.

Run: `npm run check`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add package.json CHANGELOG.md README.md README.ru.md README.zh.md docs/design/DESIGN.md
git commit -m "docs: release free-tier-first 0.3.0"
```
