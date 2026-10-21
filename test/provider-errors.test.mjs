import test from 'node:test'
import assert from 'node:assert/strict'
import {
  splitApiKeys,
  resolveApiKeys,
  classifyHttpError,
  ProviderError,
} from '../lib/providers.js'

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
  assert.equal(classifyHttpError(403), 'auth')
  assert.equal(classifyHttpError(402), 'quota')
  assert.equal(classifyHttpError(429), 'rate')
  assert.equal(classifyHttpError(500), 'server')
  assert.equal(classifyHttpError(432), 'quota')
  assert.equal(classifyHttpError(433), 'quota')
  assert.equal(classifyHttpError(400), 'server')
})

test('ProviderError carries its kind', () => {
  const err = new ProviderError('x', 'rate')
  assert.equal(err.kind, 'rate')
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'ProviderError')
})
