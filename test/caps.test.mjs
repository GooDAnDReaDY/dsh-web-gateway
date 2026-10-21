import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capsFromConfig, makeDailyCaps } from '../lib/caps.js'
import { normalizeCapLabel } from '../lib/attempts.js'

test('daily caps gate and record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-caps-'))
  const path = join(dir, 'daily-caps.json')
  try {
    const caps = makeDailyCaps({ path })
    assert.equal(caps.check('tavily', 0).ok, true)
    assert.equal(caps.check('tavily', 1).ok, true)
    caps.record('tavily')
    const blocked = caps.check('tavily', 1)
    assert.equal(blocked.ok, false)
    assert.match(blocked.reason, /daily cap reached/)
    const snap = caps.snapshot(capsFromConfig({ dailyCapTavily: 1, dailyCapFirecrawl: 0 }))
    assert.equal(snap.providers.tavily.used, 1)
    assert.equal(snap.providers.tavily.cap, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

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
  assert.equal('firecrawl' in caps, false)
})

test('cap labels fold providers without split caps', () => {
  assert.equal(normalizeCapLabel('firecrawl:key#2'), 'firecrawl:key')
  assert.equal(normalizeCapLabel('firecrawl:free'), 'firecrawl:free')
  assert.equal(normalizeCapLabel('tavily:key'), 'tavily')
  assert.equal(normalizeCapLabel('searxng:free'), 'searxng')
  assert.equal(normalizeCapLabel('crawl4ai:key'), 'crawl4ai')
})
