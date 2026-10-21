import test from 'node:test'
import assert from 'node:assert/strict'
import { keenableSearch } from '../lib/providers.js'
import { freshnessToKeenableAfter } from '../lib/filters.js'

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status })
}

test('keyless Keenable uses the public endpoint and title header', async () => {
  let seen
  const out = await keenableSearch(
    {}, {}, 'q', 5, undefined,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return json({ results: [{ title: 'K', url: 'https://k.test', snippet: 'S' }] })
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
      return json({ results: [] })
    },
    {},
    { mode: 'key', apiKey: 'keen-key' },
  )
  assert.equal(seen.url, 'https://api.keenable.ai/v1/search')
  assert.equal(seen.headers['X-API-Key'], 'keen-key')
  assert.equal(seen.headers['X-Keenable-Title'], undefined)
})

test('keenableSearch skips when disabled', async () => {
  const out = await keenableSearch(
    {}, { keenableEnabled: false }, 'q', 5, undefined,
    async () => { throw new Error('should not fetch') },
  )
  assert.equal(out.ok, false)
  assert.equal(out.provider, 'keenable')
  assert.match(out.reason, /disabled/)
})

test('freshness maps to Keenable relative deltas', () => {
  assert.equal(freshnessToKeenableAfter('day'), '1d')
  assert.equal(freshnessToKeenableAfter('week'), '7d')
  assert.equal(freshnessToKeenableAfter('month'), '30d')
  assert.equal(freshnessToKeenableAfter('any'), undefined)
})

test('keyless 429 becomes a rate ProviderError', async () => {
  await assert.rejects(
    () => keenableSearch(
      {}, {}, 'q', 5, undefined,
      async () => new Response('rate limited', { status: 429 }),
      {},
      { mode: 'free' },
    ),
    (err) => err.kind === 'rate',
  )
})

test('keyed 402 becomes a quota ProviderError', async () => {
  await assert.rejects(
    () => keenableSearch(
      {}, {}, 'q', 5, undefined,
      async () => new Response('out of credits', { status: 402 }),
      {},
      { mode: 'key', apiKey: 'keen-key' },
    ),
    (err) => err.kind === 'quota',
  )
})
