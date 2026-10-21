import test from 'node:test'
import assert from 'node:assert/strict'
import { makeGuards } from '../lib/guards.js'

function noopCircuitBreaker() {
  return {
    check: () => ({ ok: true }),
    recordSuccess: () => {},
    recordFailure: () => {},
  }
}

test('a free success increments only the free cap', async () => {
  const checks = []
  const records = []
  const dailyCaps = {
    check: (label, cap) => { checks.push([label, cap]); return { ok: true } },
    record: (label) => { records.push(label) },
  }
  const { withGuards } = makeGuards({
    dailyCaps,
    circuitBreaker: noopCircuitBreaker(),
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
    dailyCaps: {
      check: (label, cap) => { checks.push([label, cap]); return { ok: true } },
      record: () => {},
    },
    circuitBreaker: noopCircuitBreaker(),
    telemetry: { record: () => {} },
    capsFromConfig: () => ({ 'firecrawl:key': 10 }),
  })
  const run = withGuards({ label: 'firecrawl:key#2' }, {}, async () => ({ ok: true }))
  await run()
  assert.deepEqual(checks, [['firecrawl:key', 10]])
})

test('a disabled cap returns the cap reason with the attempt label', async () => {
  const { withGuards } = makeGuards({
    dailyCaps: {
      check: () => ({ ok: false, reason: 'daily cap reached' }),
      record: () => {},
    },
    circuitBreaker: noopCircuitBreaker(),
    telemetry: { record: () => {} },
    capsFromConfig: () => ({ 'firecrawl:free': 1 }),
  })
  const run = withGuards({ label: 'firecrawl:free' }, {}, async () => ({ ok: true }))
  const out = await run()
  assert.equal(out.ok, false)
  assert.equal(out.provider, 'firecrawl:free')
  assert.match(out.reason, /daily cap/)
})
