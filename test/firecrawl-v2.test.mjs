import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { firecrawlSearch, firecrawlExtract } from '../lib/providers.js'
import { freshnessToFirecrawlTbs } from '../lib/filters.js'

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status })
}

test('free Firecrawl search omits Authorization and uses v2', async () => {
  let seen
  const out = await firecrawlSearch(
    {}, { firecrawlKeylessSearch: true }, 'q', 5, undefined,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return json({
        success: true,
        data: { web: [{ title: 'A', url: 'https://a.test', description: 'D' }] },
      })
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
    {}, {}, 'q', 5, undefined,
    async (_url, init) => {
      auth = init.headers.authorization
      return json({ success: true, data: { web: [] } })
    },
    {},
    { mode: 'key', apiKey: 'fc-key' },
  )
  assert.equal(auth, 'Bearer fc-key')
})

test('Firecrawl search maps category and freshness', async () => {
  let body
  await firecrawlSearch(
    {}, {}, 'q', 5, undefined,
    async (_url, init) => {
      body = JSON.parse(init.body)
      return json({ success: true, data: { news: [] } })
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

test('Firecrawl maps code and academic categories', async () => {
  async function bodyFor(category) {
    let body
    await firecrawlSearch(
      {}, {}, 'q', 5, undefined,
      async (_url, init) => { body = JSON.parse(init.body); return json({ success: true, data: { web: [] } }) },
      { category },
      { mode: 'free' },
    )
    return body
  }
  assert.deepEqual((await bodyFor('code')).categories, ['developer'])
  assert.deepEqual((await bodyFor('academic')).categories, ['research'])
})

test('Firecrawl 429 becomes a rate ProviderError', async () => {
  await assert.rejects(
    () => firecrawlSearch(
      {}, {}, 'q', 5, undefined,
      async () => new Response('slow down', { status: 429 }),
      {},
      { mode: 'free' },
    ),
    (err) => err.kind === 'rate',
  )
})

const PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('free Firecrawl extract omits Authorization and sends v2 scrape fields', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-fc-v2-'))
  try {
    let seen
    const out = await firecrawlExtract(
      {}, {}, 'https://example.com', undefined,
      async (url, init) => {
        seen = { url, headers: init.headers, body: JSON.parse(init.body) }
        return json({ success: true, data: { markdown: '# hi', screenshot: PNG_DATA_URI } })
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
    assert.ok(out.screenshot)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Firecrawl extract fails when a requested screenshot is missing', async () => {
  const out = await firecrawlExtract(
    {}, {}, 'https://example.com', undefined,
    async () => json({ success: true, data: { markdown: '# hi' } }),
    { mode: 'free', takeScreenshot: true },
  )
  assert.equal(out.ok, false)
  assert.match(out.reason, /screenshot/i)
})

test('keyed Firecrawl extract sends bearer auth', async () => {
  let auth
  await firecrawlExtract(
    {}, {}, 'https://example.com', undefined,
    async (_url, init) => {
      auth = init.headers.authorization
      return json({ success: true, data: { markdown: '# hi' } })
    },
    { mode: 'key', apiKey: 'fc-key' },
  )
  assert.equal(auth, 'Bearer fc-key')
})

test('Firecrawl extract 402 becomes a quota ProviderError', async () => {
  await assert.rejects(
    () => firecrawlExtract(
      {}, {}, 'https://example.com', undefined,
      async () => new Response('out of credits', { status: 402 }),
      { mode: 'free' },
    ),
    (err) => err.kind === 'quota',
  )
})
