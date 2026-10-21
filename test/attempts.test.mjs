import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attemptLabel,
  normalizeCapLabel,
  expandAttempts,
  supportsRequestFilters,
} from '../lib/attempts.js'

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

test('firecrawl is ineligible when news meets freshness', () => {
  assert.equal(
    supportsRequestFilters('firecrawl', 'search', { category: 'news', freshness: 'day' }),
    false,
  )
  assert.equal(
    supportsRequestFilters('firecrawl', 'search', { category: 'news', freshness: 'any' }),
    true,
  )
  assert.equal(
    supportsRequestFilters('firecrawl', 'search', { category: 'general', freshness: 'day' }),
    true,
  )
})

test('tavily needs the news category for a day filter', () => {
  assert.equal(
    supportsRequestFilters('tavily', 'search', { category: 'general', freshness: 'day' }),
    false,
  )
  assert.equal(
    supportsRequestFilters('tavily', 'search', { category: 'news', freshness: 'day' }),
    true,
  )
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
