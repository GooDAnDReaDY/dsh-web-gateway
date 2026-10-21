import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EXTRACT_ORDER,
  DEFAULT_SEARCH_ORDER,
  EXTRACT_PROVIDER_IDS,
  SEARCH_PROVIDER_IDS,
  parseProviderOrder,
  runProviderChain,
  runProviderRace,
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

test('runProviderChain explains an empty attempt list', async () => {
  const out = await runProviderChain([])
  assert.equal(out.ok, false)
  assert.match(out.skipped[0].reason, /filters/)
})

test('runProviderChain infers an empty failure and skips remaining keys', async () => {
  const ran = []
  const out = await runProviderChain([
    {
      name: 'firecrawl:key', provider: 'firecrawl', mode: 'key',
      run: async () => { ran.push(1); return { ok: false, provider: 'firecrawl:key', reason: 'empty' } },
    },
    {
      name: 'firecrawl:key#2', provider: 'firecrawl', mode: 'key',
      run: async () => { ran.push(2); return { ok: true, provider: 'firecrawl:key#2' } },
    },
  ])
  assert.equal(out.ok, false)
  assert.deepEqual(ran, [1])
})

test('runProviderChain infers a server failure from HTTP 500', async () => {
  const ran = []
  const out = await runProviderChain([
    {
      name: 'firecrawl:key', provider: 'firecrawl', mode: 'key',
      run: async () => { ran.push(1); throw new Error('HTTP 500') },
    },
    {
      name: 'firecrawl:key#2', provider: 'firecrawl', mode: 'key',
      run: async () => { ran.push(2); return { ok: true, provider: 'firecrawl:key#2' } },
    },
  ])
  assert.equal(out.ok, false)
  assert.deepEqual(ran, [1])
})

test('runProviderChain aborts an attempt after timeoutMs', async () => {
  const out = await runProviderChain([
    {
      name: 'slow', provider: 'slow', mode: 'free',
      run: (signal) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: true, provider: 'slow' }), 1000)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve({ ok: false, provider: 'slow', reason: 'aborted', kind: 'network' })
        }, { once: true })
      }),
    },
  ], { timeoutMs: 10 })
  assert.equal(out.ok, false)
  assert.match(out.skipped[0].reason, /aborted|timeout/i)
})

test('runProviderRace respects a spent deadline', async () => {
  const out = await runProviderRace([
    {
      name: 'a', provider: 'a', mode: 'free',
      run: async () => { throw new Error('should not run') },
    },
  ], { concurrency: 1, deadlineAt: Date.now() - 1 })
  assert.equal(out.ok, false)
  assert.match(out.skipped[0].reason, /deadline/)
})
