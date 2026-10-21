import test from 'node:test'
import assert from 'node:assert/strict'
import { firecrawlSearch } from '../lib/providers.js'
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
