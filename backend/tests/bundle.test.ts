import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { hash } from '../server/core'
import { localPostgres } from './local-postgres'
import { origin, A, B, synthetic, harness, space } from './helpers'
import { serve } from '../server/api'
import { privateStorage } from '../server/storage'

test('Next Node route bundles, loads and reports liveness without a service connection', async (t) => {
  const path = mkdtempSync(resolve('backend', '.smoke-'))
  t.after(() => rmSync(path, { force: true, recursive: true }))
  const outfile = join(path, 'planner.mjs')
  await build({
    entryPoints: ['app/api/planner/route.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    external: ['sharp', 'pg'],
  })
  const route = await import(pathToFileURL(outfile).href)
  assert.equal(route.runtime, 'nodejs')
  assert.equal(route.dynamic, 'force-dynamic')
  assert.equal(route.GET, route.POST)
  const res = await route.GET(new Request(origin + '/api/planner?action=ready'))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
})

test('Real isolated PostgreSQL and private media transfer using synthetic Supabase REST responses', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate('20261220000100_owner_log')
  await pg.migrate('20261220000200_private_media')
  const auth = synthetic()
  const operations: string[] = []
  let repairing = false
  const objects = new Map<string, ArrayBuffer>()
  const api = auth.url + '/storage/v1/object/'
  const bucket = 'planner-media'
  const path = new RegExp('^' + bucket + '/' + space + '/' + A + '/[a-f0-9]{64}/0$')
  t.mock.method(globalThis, 'fetch', async (input: string, opts: RequestInit) => {
    const headers = new Headers(opts.headers)
    assert.equal(headers.get('authorization'), 'Bearer ' + auth.token)
    assert.equal(headers.get('apikey'), auth.key)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.cache, 'no-store')
    assert.ok(input.startsWith(api))
    const file = input.slice(api.length)
    operations.push(opts.method!)
    if (opts.method === 'POST') {
      assert.equal(headers.get('x-upsert'), repairing ? 'false' : 'true')
      assert.equal(headers.get('Content-Type'), 'application/octet-stream')
      assert.match(file, path)
      assert.ok(opts.body instanceof ArrayBuffer)
      objects.set(file, opts.body)
      return Response.json({ Key: file })
    }
    if (opts.method === 'DELETE') {
      assert.equal(file, bucket)
      const { prefixes } = JSON.parse(String(opts.body))
      assert.equal(prefixes.length, 1)
      assert.ok(objects.delete(bucket + '/' + prefixes[0]))
      return Response.json([{ name: prefixes[0] }])
    }
    assert.equal(opts.method, 'GET')
    assert.ok(file.startsWith('authenticated/'))
    const key = file.slice('authenticated/'.length)
    assert.match(key, path)
    return objects.has(key) ? new Response(objects.get(key)) : new Response(null, { status: 404 })
  })
  const { services } = harness(pg.app)
  const post = (body: object, owner = A) =>
    serve(
      new Request(origin + '/api/planner', {
        method: 'POST',
        headers: { Origin: origin, 'X-Northstar': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { ...services, session: async () => synthetic(owner), storage: privateStorage },
    )
  const pull = await post({ action: 'pull', after: null })
  assert.equal(pull.status, 200)
  const cursor = (await pull.json()).next
  assert.equal(typeof cursor, 'string')
  const photo = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#ce7509' } })
    .webp()
    .toBuffer()
  const meta = {
    id: 'synthetic-image',
    ownerId: A,
    revision: 1,
    lastOpId: 'synthetic',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    deletedAt: null,
    widthPx: 4,
    heightPx: 3,
    mime: 'image/webp',
    sha256: hash(photo),
    byteLength: photo.length,
    privatePath: null,
  }
  async function stage(id: string) {
    const start = await post({ action: 'mediaStart', meta: { ...meta, id } })
    assert.equal(start.status, 200)
    const ref = { id, transfer: (await start.json()).transfer }
    const chunk = await post({
      action: 'mediaChunk',
      ...ref,
      index: 0,
      bytes: photo.toString('base64'),
      sha256: meta.sha256,
    })
    assert.equal(chunk.status, 200)
    return ref
  }
  const ref = await stage(meta.id)
  const finish = await post({ action: 'mediaFinish', ...ref })
  assert.equal(finish.status, 200)
  assert.equal((await finish.json()).ready, true)
  assert.deepEqual(operations, ['POST', 'GET'])
  assert.equal((await post({ action: 'mediaFinish', ...ref }, B)).status, 404)
  assert.deepEqual(operations, ['POST', 'GET'])
  assert.equal((await post({ action: 'pull', after: cursor }, B)).status, 410)
  objects.clear()
  repairing = true
  const resumed = await post({ action: 'mediaStart', meta })
  assert.equal((await resumed.json()).ready, false)
  const repair = await post({
    action: 'mediaChunk',
    ...ref,
    index: 0,
    bytes: photo.toString('base64'),
    sha256: meta.sha256,
  })
  assert.equal(repair.status, 200)
  assert.equal((await post({ action: 'mediaFinish', ...ref })).status, 200)
  assert.equal(objects.size, 1)
  repairing = false
  const incomplete = await stage('incomplete')
  assert.equal((await post({ action: 'mediaAbandon', ...incomplete })).status, 200)
  assert.deepEqual(operations, ['POST', 'GET', 'GET', 'POST', 'GET', 'POST', 'DELETE'])
  assert.equal(objects.size, 1)
})
