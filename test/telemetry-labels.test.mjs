import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTelemetry } from '../lib/telemetry.js'

test('telemetry charges free labels zero and keyed labels the provider rate', () => {
  const tel = makeTelemetry()
  tel.record('firecrawl:free', 50, true)
  tel.record('firecrawl:key#2', 60, true)
  const snap = tel.snapshot()
  assert.equal(snap.providers['firecrawl:free'].estimatedUsd, 0)
  assert.equal(snap.providers['firecrawl:key#2'].estimatedUsd, 0.005)
})
