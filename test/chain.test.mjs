import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EXTRACT_ORDER,
  DEFAULT_SEARCH_ORDER,
  EXTRACT_PROVIDER_IDS,
  SEARCH_PROVIDER_IDS,
  parseProviderOrder,
  runProviderChain,
} from '../lib/chain.js'

test('parseProviderOrder falls back to defaults on empty', () => {
  assert.deepEqual(parseProviderOrder('', SEARCH_PROVIDER_IDS), [...SEARCH_PROVIDER_IDS])
  assert.deepEqual(parseProviderOrder('  ', EXTRACT_PROVIDER_IDS), [...EXTRACT_PROVIDER_IDS])
})

test('parseProviderOrder keeps known ids, drops unknown, dedupes', () => {
  assert.deepEqual(
    parseProviderOrder('exa, tavily, nope, exa, firecrawl', SEARCH_PROVIDER_IDS),
    ['exa', 'tavily', 'firecrawl'],
  )
})

test('default order strings match allow-lists', () => {
  assert.equal(DEFAULT_SEARCH_ORDER, SEARCH_PROVIDER_IDS.join(','))
  assert.equal(DEFAULT_EXTRACT_ORDER.split(',').sort().join(','), [...EXTRACT_PROVIDER_IDS].sort().join(','))
  assert.ok(DEFAULT_EXTRACT_ORDER.includes('jina'))
})

test('runProviderChain returns skipped reasons and first success', async () => {
  const outcome = await runProviderChain([
    { name: 'a', run: async () => ({ ok: false, provider: 'a', reason: 'no key' }) },
    { name: 'b', run: async () => { throw new Error('HTTP 429') } },
    { name: 'c', run: async () => ({ ok: true, provider: 'c', results: [{ title: 't', url: 'u', snippet: 's' }] }) },
  ])
  assert.equal(outcome.ok, true)
  assert.equal(outcome.provider, 'c')
  assert.deepEqual(outcome.skipped, [
    { provider: 'a', reason: 'no key' },
    { provider: 'b', reason: 'HTTP 429' },
  ])
  assert.equal(outcome.payload.results.length, 1)
})

test('runProviderChain fails with all skipped', async () => {
  const outcome = await runProviderChain([
    { name: 'a', run: async () => ({ ok: false, provider: 'a', reason: 'empty' }) },
  ])
  assert.equal(outcome.ok, false)
  assert.deepEqual(outcome.skipped, [{ provider: 'a', reason: 'empty' }])
})

test('default search order includes keenable', () => {
  assert.deepEqual([...SEARCH_PROVIDER_IDS], [
    'firecrawl', 'keenable', 'searxng', 'duckduckgo', 'tavily', 'brave', 'exa',
  ])
  assert.equal(DEFAULT_SEARCH_ORDER, SEARCH_PROVIDER_IDS.join(','))
})

test('runProviderChain skips remaining keys after a server failure', async () => {
  const ran = []
  const attempts = [
    {
      name: 'firecrawl:key',
      provider: 'firecrawl',
      mode: 'key',
      run: async () => {
        ran.push(1)
        return { ok: false, provider: 'firecrawl:key', reason: 'HTTP 500', kind: 'server' }
      },
    },
    {
      name: 'firecrawl:key#2',
      provider: 'firecrawl',
      mode: 'key',
      run: async () => {
        ran.push(2)
        return { ok: true, provider: 'firecrawl:key#2' }
      },
    },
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
    {
      name: 'a', provider: 'a', mode: 'free',
      run: async () => { ran.push('a'); return { ok: false, provider: 'a', reason: 'empty' } },
    },
    {
      name: 'b', provider: 'b', mode: 'free',
      run: async () => { ran.push('b'); return { ok: true, provider: 'b' } },
    },
  ], { deadlineAt: Date.now() - 1 })
  assert.equal(out.ok, false)
  assert.deepEqual(ran, [])
  assert.match(out.skipped[0].reason, /deadline/)
})
