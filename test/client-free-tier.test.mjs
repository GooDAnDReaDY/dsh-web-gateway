import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('card defaults include every new free-tier field', async () => {
  const client = await readFile(resolve(root, 'lib/client.js'), 'utf8')
  for (const key of [
    'freeTierFirst',
    'firecrawlKeylessSearch',
    'firecrawlKeylessFetch',
    'keenableEnabled',
    'keenableApiKeyEnv',
    'dailyCapFirecrawlFree',
    'dailyCapKeenableFree',
    'dailyCapKeenable',
    'searchDeadlineMs',
    'extractDeadlineMs',
  ]) {
    assert.match(client, new RegExp(`${key}\\s*:`))
  }
})

test('card exposes the keyless fetch cloud warning', async () => {
  const client = await readFile(resolve(root, 'lib/client.js'), 'utf8')
  assert.match(client, /firecrawlKeylessFetchDesc/)
  assert.match(client, /cloud/i)
})

test('Chinese dictionary includes the free-tier labels', async () => {
  const client = await readFile(resolve(root, 'lib/client.js'), 'utf8')
  assert.match(client, /优先免费额度/)
  assert.match(client, /无密钥提取/)
})
