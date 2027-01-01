// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPayload, handleEndpoints, type Payload, ValidationError } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const key = 'mibs-test'
const contents = Buffer.from('-- café\r\nTEST-MIB DEFINITIONS ::= BEGIN\r\nEND\r\n')
const limit = 2 * 1024 * 1024
let directory: string
let payload: Payload
let admin: Awaited<ReturnType<typeof login>>
let regular: typeof admin

async function login(role: 'admin' | 'user') {
  const data = { email: role + '@example.test', password: randomUUID() }
  await payload.create({
    collection: 'users',
    overrideAccess: true,
    data: { ...data, fullName: role, role },
  })
  const { user, token } = await payload.login({ collection: 'users', data })
  if (!user || !token) throw new Error('Test login failed')
  return { user, token }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  directory = await mkdtemp(join(tmpdir(), 'cartographer-mibs-'))
  const { default: configPromise } = await import('@/payload.config')
  const config = await configPromise
  for (const collection of config.collections) {
    if (collection.upload) collection.upload.staticDir = join(directory, collection.slug)
  }
  payload = await getPayload({ config, key })
  admin = await login('admin')
  regular = await login('user')
})

afterAll(async () => {
  await payload?.destroy()
  if (directory) await rm(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function file(name: string, data = contents) {
  return { name, data, size: data.length, mimetype: 'application/octet-stream' }
}

function upload(name: string, data = contents) {
  return payload.create({
    collection: 'mibs',
    user: admin.user,
    overrideAccess: false,
    depth: 0,
    data: {},
    file: file(name, data),
  })
}

function download(url: string, token?: string) {
  return handleEndpoints({
    config: payload.config,
    payloadInstanceCacheKey: key,
    request: new Request(new URL(url, 'http://localhost'), {
      headers: token ? { Authorization: 'JWT ' + token } : {},
    }),
  })
}

describe('MIB Library', () => {
  it.each(['TEST.mib', 'TEST.txt', 'TEST.my', 'TEST.asn1', 'TEST'])(
    'preserves %s',
    async (name) => {
      const doc = await upload(name)
      expect(doc).toMatchObject({
        filename: name,
        filesize: contents.length,
        mimeType: 'text/plain',
      })
      const response = await download(doc.url!, admin.token)
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(contents)
    },
  )

  it('accepts 2 MiB and rejects larger files', async () => {
    const data = Buffer.alloc(limit + 1, ' ')
    contents.copy(data)
    expect((await upload('limit.MIB', data.subarray(0, limit))).filesize).toBe(limit)
    await expect(upload('large.mib', data)).rejects.toThrow(ValidationError)
  })

  it.each([
    ['other.json', contents],
    ['empty', Buffer.alloc(0)],
    ['binary.mib', Buffer.concat([contents, Buffer.from([0])])],
    ['invalid.my', Buffer.concat([contents, Buffer.from([255])])],
    ['archive.txt', Buffer.from('PK\x03\x04')],
    ['program.exe', contents],
    ['program.mib', Buffer.from('MZ\x90\x00')],
    ['script', Buffer.from('#!/bin/sh\necho hello')],
    ['other.txt', Buffer.from('unrelated text')],
  ] as const)('rejects %s', async (name, data) => {
    await expect(upload(name, data)).rejects.toThrow(ValidationError)
  })

  it('denies all operations and the known file URL to non-admins', async () => {
    const doc = await upload('private.my')
    for (const session of [regular, null]) {
      const options = { collection: 'mibs', user: session?.user, overrideAccess: false } as const
      const forbidden = { status: 403 }
      await expect(payload.find(options)).rejects.toMatchObject(forbidden)
      await expect(
        payload.create({ ...options, data: {}, file: file('new.my') }),
      ).rejects.toMatchObject(forbidden)
      await expect(
        payload.update({ ...options, id: doc.id, data: { notes: 'changed' } }),
      ).rejects.toMatchObject(forbidden)
      await expect(payload.delete({ ...options, id: doc.id })).rejects.toMatchObject(forbidden)
      expect((await download(doc.url!, session?.token)).status).toBe(403)
    }
  })

  it('edits, replaces and deletes without overwriting another upload or Media', async () => {
    const options = { user: admin.user, overrideAccess: false, depth: 0 } as const
    const name = 'device.txt'
    const media = await payload.create({
      ...options,
      collection: 'media',
      data: { alt: 'Separate' },
      file: file(name, Buffer.from('media')),
    })
    const first = await upload(name)
    const second = await upload(name)
    expect(first.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    expect(first.createdBy?.value).toBe(admin.user.id)
    expect(second.filename).not.toBe(first.filename)
    const record = { ...options, collection: 'mibs', id: second.id } as const
    const data = { description: 'Device', notes: 'Local' }
    const edited = await payload.update({ ...record, data })
    expect(edited).toMatchObject({
      ...data,
      filename: second.filename,
      createdAt: second.createdAt,
    })
    expect(edited.updatedBy?.value).toBe(admin.user.id)
    expect(Date.parse(edited.updatedAt)).toBeGreaterThanOrEqual(Date.parse(edited.createdAt))

    const stored = (filename: string) => readFile(join(directory, 'mibs', filename))
    await expect(
      payload.update({ ...record, data: {}, file: file(name, Buffer.from('invalid')) }),
    ).rejects.toThrow(ValidationError)
    expect(await stored(second.filename!)).toEqual(contents)
    const replacement = Buffer.concat([contents, Buffer.from('-- revised')])
    const updated = await payload.update({
      ...record,
      data: {},
      file: file(name, replacement),
      overwriteExistingFiles: true,
    })
    expect(updated).toMatchObject(data)
    expect(await stored(updated.filename!)).toEqual(replacement)
    await expect(stored(second.filename!)).rejects.toMatchObject({ code: 'ENOENT' })
    await payload.delete(record)
    await expect(stored(updated.filename!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await stored(first.filename!)).toEqual(contents)
    expect(await payload.findByID({ ...record, id: first.id })).toMatchObject({
      filename: first.filename,
    })
    expect(await (await download(media.url!)).text()).toBe('media')
  })
})
