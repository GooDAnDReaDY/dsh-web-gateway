import test from 'node:test'
import assert from 'node:assert/strict'
import { isTrustedUiRequest, isTrustedUpdateRequest } from '../lib/updater.js'

function request({ remoteAddress = '127.0.0.1', headers = {} } = {}) {
  return { socket: { remoteAddress }, headers }
}

test('loopback UI requests are trusted, update POST still needs the header', () => {
  const req = request()
  assert.equal(isTrustedUiRequest(req), true)
  assert.equal(isTrustedUpdateRequest(req), false)
  assert.equal(isTrustedUpdateRequest(request({ headers: { 'x-dsh-plugin-update': '1' } })), true)
})

test('remote same-origin requests are trusted for health and update', () => {
  const sameOrigin = request({
    remoteAddress: '192.0.2.10',
    headers: { 'sec-fetch-site': 'same-origin', 'x-dsh-plugin-update': '1' },
  })
  assert.equal(isTrustedUiRequest(sameOrigin), true)
  assert.equal(isTrustedUpdateRequest(sameOrigin), true)
})

test('remote requests with matching origin and host are trusted without sec-fetch-site', () => {
  const req = request({
    remoteAddress: '192.0.2.10',
    headers: { origin: 'https://dsh.example', host: 'dsh.example' },
  })
  assert.equal(isTrustedUiRequest(req), true)
  assert.equal(isTrustedUpdateRequest(request({
    remoteAddress: '192.0.2.10',
    headers: { origin: 'https://dsh.example', host: 'dsh.example', 'x-dsh-plugin-update': '1' },
  })), true)
})

test('cross-site, mismatched-origin, and header-less remote requests are rejected', () => {
  assert.equal(isTrustedUiRequest(request({
    remoteAddress: '192.0.2.10',
    headers: { 'sec-fetch-site': 'cross-site' },
  })), false)
  assert.equal(isTrustedUiRequest(request({
    remoteAddress: '192.0.2.10',
    headers: { origin: 'https://evil.example', host: 'dsh.example' },
  })), false)
  assert.equal(isTrustedUiRequest(request({ remoteAddress: '192.0.2.10' })), false)
  assert.equal(isTrustedUpdateRequest(request({
    remoteAddress: '192.0.2.10',
    headers: { 'sec-fetch-site': 'cross-site', 'x-dsh-plugin-update': '1' },
  })), false)
})
