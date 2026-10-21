import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

function makeCtx(keys = {}) {
  const tools = {}
  return {
    tools: {
      register(tool) {
        tools[tool.name] = tool
        return () => {}
      },
    },
    credentials: {
      async resolve(ref) {
        const name = typeof ref === 'string' ? ref : ref?.name || ref?.ref || String(ref)
        if (keys[name]) return { value: keys[name] }
        for (const [key, value] of Object.entries(keys)) {
          if (String(ref).includes(key) || name === key) return { value }
        }
        return null
      },
    },
    on: () => {},
    inject: () => {},
    logger: { warn: () => {} },
    toolsMap: tools,
  }
}

async function withTempProfile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-free-extract-'))
  const previous = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = dir
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function baseConfig(extra = {}) {
  return {
    extractProviderOrder: 'firecrawl,readability',
    firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY',
    diskCacheEnabled: false,
    cacheTtlMs: 0,
    extractDeadlineMs: 5000,
    ...extra,
  }
}

async function runExtractWith(keys, extraConfig, mockFetch, args) {
  const original = globalThis.fetch
  globalThis.fetch = mockFetch
  try {
    return await withTempProfile(async () => {
      const ctx = makeCtx(keys)
      apply(ctx, baseConfig(extraConfig))
      return await ctx.toolsMap.web_gateway_extract.execute(args, { signal: undefined })
    })
  } finally {
    globalThis.fetch = original
  }
}

test('internal targets reach only the local readability extractor', async () => {
  const calls = []
  const html = `<html><body><p>${'secret '.repeat(30)}</p></body></html>`

  const result = await runExtractWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    { allowInternalUrls: true },
    async (url) => {
      calls.push(String(url))
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
    },
    { url: 'http://127.0.0.1/admin' },
  )

  assert.equal(result.provider, 'readability:free')
  assert.ok(calls.length > 0)
  assert.ok(calls.every((url) => !url.includes('api.firecrawl.dev')))
})

test('public extract uses keyless Firecrawl first', async () => {
  const calls = []
  const result = await runExtractWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    {},
    async (url, init) => {
      calls.push({ url: String(url), auth: init?.headers?.authorization })
      return new Response(JSON.stringify({ success: true, data: { markdown: '# hi' } }), { status: 200 })
    },
    { url: 'http://8.8.8.8/' },
  )

  assert.equal(result.provider, 'firecrawl:free')
  assert.equal(calls[0].url, 'https://api.firecrawl.dev/v2/scrape')
  assert.equal(calls[0].auth, undefined)
})

const PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('take_screenshot requests the screenshot format from free Firecrawl', async () => {
  let formats
  const result = await runExtractWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    {},
    async (_url, init) => {
      formats = JSON.parse(init.body).formats
      return new Response(JSON.stringify({
        success: true,
        data: { markdown: '# hi', screenshot: PNG_DATA_URI },
      }), { status: 200 })
    },
    { url: 'http://8.8.8.8/', take_screenshot: true },
  )

  assert.equal(result.provider, 'firecrawl:free')
  assert.deepEqual(formats, ['markdown', 'screenshot'])
  assert.ok(result.screenshot)
})

test('extract honors an already-spent deadline', async () => {
  let called = false
  await assert.rejects(
    () => runExtractWith(
      { FIRECRAWL_API_KEY: 'fc-key' },
      { extractDeadlineMs: -1 },
      async () => {
        called = true
        return new Response(JSON.stringify({ success: true, data: { markdown: '# hi' } }), { status: 200 })
      },
      { url: 'http://8.8.8.8/' },
    ),
    /all providers failed.*deadline/,
  )
  assert.equal(called, false)
})

test('a screenshot-less free extract falls through to the keyed attempt', async () => {
  let calls = 0
  const result = await runExtractWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    {},
    async (_url, init) => {
      calls += 1
      if (!init?.headers?.authorization) {
        return new Response(JSON.stringify({
          success: true,
          data: { markdown: '# free' },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        success: true,
        data: { markdown: '# keyed', screenshot: PNG_DATA_URI },
      }), { status: 200 })
    },
    { url: 'http://8.8.8.8/', take_screenshot: true },
  )

  assert.equal(calls, 2)
  assert.equal(result.provider, 'firecrawl:key')
  assert.ok(result.screenshot)
})
