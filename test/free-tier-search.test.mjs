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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-free-search-'))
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
    searchProviderOrder: 'firecrawl',
    firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY',
    diskCacheEnabled: false,
    cacheTtlMs: 0,
    freeTierFirst: true,
    searchDeadlineMs: 5000,
    ...extra,
  }
}

async function runSearchWith(keys, extraConfig, mockFetch, args = { query: 'q' }) {
  const original = globalThis.fetch
  globalThis.fetch = mockFetch
  try {
    return await withTempProfile(async () => {
      const ctx = makeCtx(keys)
      apply(ctx, baseConfig(extraConfig))
      return await ctx.toolsMap.web_gateway_search.execute(
        args,
        { signal: undefined },
      )
    })
  } finally {
    globalThis.fetch = original
  }
}

function webResponse(title, url) {
  return new Response(JSON.stringify({
    success: true,
    data: { web: [{ title, url, description: 'D' }] },
  }), { status: 200 })
}

test('free-first search uses the keyless Firecrawl call first', async () => {
  const calls = []
  const result = await runSearchWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    {},
    async (url, init) => {
      calls.push({ url: String(url), auth: init?.headers?.authorization })
      return webResponse('A', 'https://a.test')
    },
  )

  assert.equal(result.provider, 'firecrawl:free')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.firecrawl.dev/v2/search')
  assert.equal(calls[0].auth, undefined)
})

test('a free 429 falls through to the keyed Firecrawl attempt', async () => {
  let calls = 0
  const result = await runSearchWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    {},
    async (_url, init) => {
      calls += 1
      if (calls === 1) return new Response('rate', { status: 429 })
      assert.equal(init?.headers?.authorization, 'Bearer fc-key')
      return webResponse('B', 'https://b.test')
    },
  )

  assert.equal(result.provider, 'firecrawl:key')
  assert.ok(result.skipped.some((entry) => entry.provider === 'firecrawl:free'))
})

test('key rotation uses the next key after an auth failure', async () => {
  let calls = 0
  const result = await runSearchWith(
    { FIRECRAWL_API_KEY: 'fc1,fc2' },
    { firecrawlKeylessSearch: false },
    async (_url, init) => {
      calls += 1
      if (calls === 1) {
        assert.equal(init?.headers?.authorization, 'Bearer fc1')
        return new Response('bad key', { status: 401 })
      }
      assert.equal(init?.headers?.authorization, 'Bearer fc2')
      return webResponse('C', 'https://c.test')
    },
  )

  assert.equal(result.provider, 'firecrawl:key#2')
})

test('news plus freshness skips Firecrawl for a provider that honors both', async () => {
  const calls = []
  const result = await runSearchWith(
    { FIRECRAWL_API_KEY: 'fc-key', TAVILY_API_KEY: 'tv-key' },
    { searchProviderOrder: 'firecrawl,tavily', tavilyApiKeyEnv: 'TAVILY_API_KEY' },
    async (url) => {
      calls.push(String(url))
      if (String(url).includes('firecrawl')) return webResponse('F', 'https://f.test')
      return new Response(JSON.stringify({
        results: [{ title: 'T', url: 'https://t.test', content: 'S' }],
      }), { status: 200 })
    },
    { query: 'q', category: 'news', freshness: 'day' },
  )

  assert.equal(result.provider, 'tavily:key')
  assert.ok(calls.every((url) => !url.includes('api.firecrawl.dev')))
})

test('race never starts a keyed attempt before the free tier settles', async () => {
  let freeSettled = false
  const result = await runSearchWith(
    { FIRECRAWL_API_KEY: 'fc-key' },
    { searchStrategy: 'race' },
    async (_url, init) => {
      const keyed = Boolean(init?.headers?.authorization)
      if (!keyed) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        freeSettled = true
        return new Response('rate', { status: 429 })
      }
      assert.equal(freeSettled, true, 'keyed attempt raced an untried free attempt')
      return webResponse('D', 'https://d.test')
    },
  )

  assert.equal(result.provider, 'firecrawl:key')
})
