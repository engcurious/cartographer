// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import snmp from 'net-snmp'
import { getPayload, handleEndpoints, type Payload, ValidationError } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { deviceOptionsURL, mibOptionsURL } from '@/components/DeviceSelector'
import * as reader from '@/mib/reader'

const key = 'mibs-test'
const bundled = (name: string) => readFile(`node_modules/net-snmp/lib/mibs/${name}.mib`)
const contents = await bundled('SNMPv2-MIB')
const revision = Buffer.from(contents.toString().replaceAll('200210160000Z', '202701010000Z'))
const standalone = Buffer.from(
  'EXAMPLE-MIB DEFINITIONS ::= BEGIN\nbranch OBJECT IDENTIFIER ::= { iso 3 }\nEND',
)
let directory: string
let snapshots: string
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
  snapshots = await mkdtemp(join(directory, 'snapshots-'))
  vi.stubEnv('TMPDIR', snapshots)
})

afterEach(async () => {
  await payload.delete({ collection: 'mibs', user: admin.user, overrideAccess: false, where: {} })
  expect(await readdir(snapshots)).toEqual([])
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

function duplicate(name: string) {
  const message = expect.stringContaining(`The ${name} module already exists`)
  return { name: 'ValidationError', message, data: { errors: [{ path: 'file', message }] } }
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

it('lists only eligible devices for the administrator without loading credentials or contacting devices', async () => {
  const unexpected = (): never => {
    throw new Error('Unexpected SNMP request')
  }
  using session = vi.spyOn(snmp, 'createSession').mockImplementation(unexpected)
  using v3 = vi.spyOn(snmp, 'createV3Session').mockImplementation(unexpected)
  const profile = await payload.create({
    collection: 'snmp-credentials',
    user: admin.user,
    overrideAccess: false,
    data: { name: 'Test', version: 'v2c', community: 'fixture-only' },
  })
  // Seed without an acting administrator so the device save hook doesn't poll the hosts.
  for (let i = 34; i > 0; i--) {
    await payload.create({
      collection: 'devices',
      overrideAccess: true,
      data: {
        name: 'Switch-' + String(i === 11 ? 10 : i).padStart(2, '0'),
        host: i === 1 ? 'edge.Example.test' : '192.0.2.' + i,
        monitoringEnabled: i % 2 === 0,
        snmpCredential: i <= 31 ? profile.id : null,
      },
    })
  }
  using decrypt = vi.spyOn(payload, 'decrypt')
  const query = async (term = '', page = 1) => {
    const response = await download(deviceOptionsURL(term, page), admin.token)
    expect(response.status).toBe(200)
    return response.json()
  }
  const first = await query()
  expect(first).toMatchObject({ totalDocs: 31, limit: 10, nextPage: 2 })
  expect(first.docs).toHaveLength(10)
  expect(first.docs[0]).toEqual({
    id: expect.any(String),
    name: 'Switch-01',
    host: 'edge.Example.test',
  })
  // Equal names straddle the page boundary and must be ordered by ID.
  const second = await query('', 2)
  expect(second.docs[0].name).toBe('Switch-10')
  expect(first.docs[9].id < second.docs[0].id).toBe(true)
  expect(await query('', 4)).toMatchObject({ nextPage: null, docs: [{ name: 'Switch-31' }] })
  expect((await query('ITCH-3')).totalDocs).toBe(2)
  expect((await query('eXAMple')).docs).toEqual([first.docs[0]])
  expect((await query('192.0.2.25')).docs[0].name).toBe('Switch-25')
  expect((await query('192.0.2.33')).totalDocs).toBe(0)
  expect((await download(deviceOptionsURL('', 1), regular.token)).status).toBe(400)
  expect((await download(deviceOptionsURL('', 1))).status).toBe(403)
  expect(decrypt).not.toHaveBeenCalled()
  expect(session).not.toHaveBeenCalled()
  expect(v3).not.toHaveBeenCalled()
})

describe('MIB Library', () => {
  it('searches filenames server-side and returns only IDs and filenames without parsing', async () => {
    const { id, filename } = await upload('router.mib')
    using parse = vi.spyOn(reader, 'readMIB')
    const query = async (term: string) =>
      (await download(mibOptionsURL(term, 1), admin.token)).json()
    expect(await query('OUTER')).toMatchObject({ limit: 10, totalDocs: 1 })
    expect((await query('router')).docs).toEqual([{ id, filename }])
    expect((await query('switch')).docs).toEqual([])
    expect(parse).not.toHaveBeenCalled()
  })

  it('browses the stored file on demand without changing the document or bytes', async () => {
    const doc = await upload('renamed.my')
    using parse = vi.spyOn(reader, 'readMIB')
    const options = {
      collection: 'mibs',
      user: admin.user,
      overrideAccess: false,
      depth: 0,
    } as const
    await payload.find(options)
    const url = `/api/mibs/${doc.id}/browse`
    for (const token of [undefined, regular.token]) {
      expect((await download(url, token)).status).toBe(403)
    }
    expect((await download(url + '?filename=other.mib', admin.token)).status).toBe(400)
    expect((await download(`/api/mibs/${randomUUID()}/browse`, admin.token)).status).toBe(404)
    expect(parse).not.toHaveBeenCalled()

    const response = await download(url, admin.token)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const result = await response.json()
    expect(result.filename).toBe(doc.filename)
    expect(result.module.name).toBe('SNMPv2-MIB')
    expect(result.module.definitions).toContainEqual(expect.objectContaining({ name: 'sysDescr' }))
    expect(result.module.warnings).toBeInstanceOf(Array)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(await payload.findByID({ ...options, id: doc.id })).toEqual(doc)
    expect(await readFile(join(directory, 'mibs', doc.filename!))).toEqual(contents)
  })

  it('browses modules with zero normalized definitions', async () => {
    const doc = await upload('conformance.mib', await bundled('SNMPv2-CONF'))
    const response = await download(`/api/mibs/${doc.id}/browse`, admin.token)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      module: { name: 'SNMPv2-CONF', definitions: [] },
    })
  })

  it('reports missing dependencies and resolves them on the next browse', async () => {
    const doc = await upload('interfaces.mib', await bundled('IF-MIB'))
    const url = `/api/mibs/${doc.id}/browse`
    const incomplete = await download(url, admin.token)
    expect(incomplete.status).toBe(422)
    expect(await incomplete.json()).toEqual({ error: expect.stringContaining('missing') })
    await upload('types.my', await bundled('IANAifType-MIB'))
    const response = await download(url, admin.token)
    expect(response.status).toBe(200)
    expect((await response.json()).module.name).toBe('IF-MIB')
  })

  it('sanitizes reader failures and refuses missing or linked files', async () => {
    const doc = await upload('device.mib')
    const url = `/api/mibs/${doc.id}/browse`
    const path = join(directory, 'mibs', doc.filename!)
    using parse = vi.spyOn(reader, 'readMIB')
    parse.mockRejectedValueOnce({ code: 'timeout', message: path })
    const timeout = await download(url, admin.token)
    expect(timeout.status).toBe(504)
    expect(await timeout.json()).toEqual({ error: 'MIB parsing timed out.' })
    parse.mockRejectedValueOnce(new Error(path))
    const failure = await download(url, admin.token)
    expect(await failure.json()).toEqual({ error: 'Unable to read or parse this MIB file.' })
    await writeFile(path, 'broken')
    const malformed = await download(url, admin.token)
    expect(malformed.status).toBe(422)
    expect(await malformed.json()).toEqual({ error: 'This MIB file could not be parsed.' })
    await rm(path)
    const missing = await download(url, admin.token)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'MIB file not found.' })
    const outside = join(directory, 'outside.mib')
    await writeFile(outside, contents)
    await symlink(outside, path)
    expect((await download(url, admin.token)).status).toBe(404)
    expect(parse).toHaveBeenCalledTimes(3)
  })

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

  it('rejects duplicate declarations across filenames and revisions until deleted', async () => {
    const doc = await upload('standard.mib')
    const conflict = duplicate('SNMPv2-MIB')
    await expect(upload('standard.mib')).rejects.toMatchObject(conflict)
    await expect(upload('different.txt')).rejects.toMatchObject(conflict)
    await expect(upload('new.my', revision)).rejects.toMatchObject(conflict)
    const record = {
      collection: 'mibs',
      id: doc.id,
      user: admin.user,
      overrideAccess: false,
    } as const
    await expect(payload.duplicate(record)).rejects.toMatchObject({ status: 400 })
    expect(await readdir(join(directory, 'mibs'))).toEqual([doc.filename])
    await payload.delete(record)
    expect((await upload('new.my', revision)).id).not.toBe(doc.id)
  })

  it('stores one copy of a standalone module during simultaneous uploads', async () => {
    const results = await Promise.allSettled(
      ['one.mib', 'two.txt', 'three.my'].map((name) => upload(name, standalone)),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    for (const result of results) {
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject(duplicate('EXAMPLE-MIB'))
    }
    expect(await readdir(join(directory, 'mibs'))).toHaveLength(1)
  })

  it('rejects just the duplicate in the sequence of multipart requests used by bulk upload', async () => {
    const statuses = []
    for (const [name, bytes] of [
      ['one.mib', standalone],
      ['two.my', standalone],
      ['three.txt', contents],
    ] as const) {
      const body = new FormData()
      body.set('_payload', '{}')
      body.set('file', new Blob([new Uint8Array(bytes)], { type: 'text/plain' }), name)
      const response = await handleEndpoints({
        config: payload.config,
        payloadInstanceCacheKey: key,
        request: new Request('http://localhost/api/mibs', {
          method: 'POST',
          headers: { Authorization: 'JWT ' + admin.token },
          body,
        }),
      })
      statuses.push(response.status)
      if (response.status === 400)
        expect((await response.json()).errors[0]).toMatchObject(duplicate('EXAMPLE-MIB'))
    }
    expect(statuses).toEqual([201, 400, 201])
    expect((await readdir(join(directory, 'mibs'))).sort()).toEqual(['one.mib', 'three.txt'])
  })

  it('validates standard uploads and replacements against the actual file contents', async () => {
    using warn = vi.spyOn(payload.logger, 'warn')
    const doc = await upload('root', await bundled('RFC1155-SMI'))
    const record = {
      collection: 'mibs',
      id: doc.id,
      user: admin.user,
      overrideAccess: false,
    } as const
    for (const name of ['RFC1158-MIB', 'SNMPv2-SMI', 'SNMPv2-CONF']) {
      const bytes = await bundled(name)
      const updated = await payload.update({
        ...record,
        data: {},
        file: file('renamed.mib', bytes),
      })
      expect(await readFile(join(directory, 'mibs', updated.filename!))).toEqual(bytes)
    }
    expect(warn).not.toHaveBeenCalled()
    const invalid = Buffer.from('SNMPv2-CONF DEFINITIONS ::= BEGIN\nEND')
    await expect(
      payload.update({ ...record, data: {}, file: file('bad.mib', invalid) }),
    ).rejects.toThrow(ValidationError)
    const saved = await payload.findByID(record)
    expect(await readFile(join(directory, 'mibs', saved.filename!))).toEqual(
      await bundled('SNMPv2-CONF'),
    )
  })

  it('accepts metadata warnings and distinguishes them from incomplete validation', async () => {
    using warn = vi.spyOn(payload.logger, 'warn')
    const conventions = await upload('SNMPv2-TC', await bundled('SNMPv2-TC'))
    expect(conventions.filename).toBe('SNMPv2-TC')
    expect(warn).not.toHaveBeenCalled()

    const interfaces = await bundled('IF-MIB')
    const doc = await upload('IF-MIB', interfaces)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('validation incomplete'))
    expect(await readFile(join(directory, 'mibs', doc.filename!))).toEqual(interfaces)
  })

  it('uses later uploads on the next read and excludes the old file during replacement', async () => {
    using warn = vi.spyOn(payload.logger, 'warn')
    const interfaces = await bundled('IF-MIB')
    const first = await upload('dependent.my', interfaces)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('IANAifType-MIB'))
    warn.mockClear()
    await expect(upload('duplicate.txt', interfaces)).rejects.toMatchObject(duplicate('IF-MIB'))
    const dependency = await upload('renamed.txt', await bundled('IANAifType-MIB'))
    const options = {
      collection: 'mibs',
      user: admin.user,
      overrideAccess: false,
      depth: 0,
    } as const
    expect(await payload.findByID({ ...options, id: first.id })).toEqual(first)
    const resolved = await reader.readMIB(join(directory, 'mibs', first.filename!), {
      libraryDir: join(directory, 'mibs'),
    })
    expect(resolved.name).toBe('IF-MIB')
    await payload.update({
      ...options,
      id: first.id,
      data: {},
      file: file('resolved.my', interfaces),
    })
    await payload.delete({ ...options, id: first.id })
    expect(warn).not.toHaveBeenCalled()

    await payload.update({
      ...options,
      id: dependency.id,
      data: {},
      file: file('replacement.mib', interfaces),
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('IANAifType-MIB'))
  })

  it('rejects timeouts and unexpected failures without leaking details or leaving files', async () => {
    const original = reader.readMIB
    using parse = vi.spyOn(reader, 'readMIB')
    parse.mockImplementationOnce((input) => original(input, { timeoutMs: 1 }))
    await expect(upload('timeout.mib')).rejects.toMatchObject({
      data: { errors: [{ path: 'file', message: 'MIB validation timed out.' }] },
    })
    parse.mockRejectedValueOnce(new Error('/private/details'))
    await expect(upload('failure.mib')).rejects.toMatchObject({
      data: { errors: [{ path: 'file', message: 'MIB validation failed. Please try again.' }] },
    })
  })

  it('uploads, browses and replaces files up to 10 MiB and rejects one byte more', async () => {
    const limit = 10 * 1024 * 1024
    const data = Buffer.alloc(limit + 1, ' ')
    contents.copy(data)
    const exact = data.subarray(0, limit)
    const doc = await upload('limit.MIB', exact)
    expect(doc.filesize).toBe(limit)
    await expect(upload('duplicate.mib', exact)).rejects.toMatchObject(duplicate('SNMPv2-MIB'))
    await expect(upload('large.mib', data)).rejects.toThrow('MIB files must be at most 10 MiB.')

    const response = await download(`/api/mibs/${doc.id}/browse`, admin.token)
    expect((await response.json()).module.name).toBe('SNMPv2-MIB')
    const replace = (size: number) =>
      payload.update({
        collection: 'mibs',
        user: admin.user,
        overrideAccess: false,
        id: doc.id,
        data: {},
        file: file('replacement.mib', data.subarray(0, size)),
      })
    await expect(replace(limit + 1)).rejects.toThrow(ValidationError)
    expect((await readFile(join(directory, 'mibs', doc.filename!))).equals(exact)).toBe(true)
    await expect(replace(3 * 1024 * 1024)).resolves.toMatchObject({
      id: doc.id,
      filesize: 3 * 1024 * 1024,
    })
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
    ['malformed.mib', Buffer.from('TEST-MIB DEFINITIONS ::= BEGIN\nbroken OBJECT-TYPE\nEND')],
    ['truncated.mib', contents.subarray(0, contents.length / 2)],
    ['bad-import.mib', Buffer.from('BAD-MIB DEFINITIONS ::= BEGIN IMPORTS x FROM 123; END')],
    [
      'missing-symbol.mib',
      Buffer.from(
        contents.toString().replace('FROM SNMPv2-SMI', ', unknownSymbol FROM SNMPv2-SMI'),
      ),
    ],
  ] as const)('rejects %s', async (name, data) => {
    await expect(upload(name, data)).rejects.toThrow(ValidationError)
  })

  it('denies all operations and the known file URL to non-admins', async () => {
    const doc = await upload('private.my')
    using parse = vi.spyOn(reader, 'readMIB')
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
    expect(parse).not.toHaveBeenCalled()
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
    const first = await upload(name, standalone)
    const second = await upload(name)
    expect(first.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    expect(first.createdBy?.value).toBe(admin.user.id)
    expect(second.filename).not.toBe(first.filename)
    const record = { ...options, collection: 'mibs', id: second.id } as const
    const data = { description: 'Device', notes: 'Local' }
    using parse = vi.spyOn(reader, 'readMIB')
    const edited = await payload.update({ ...record, data })
    expect(edited).toMatchObject({
      ...data,
      filename: second.filename,
      createdAt: second.createdAt,
    })
    expect(edited.updatedBy?.value).toBe(admin.user.id)
    expect(Date.parse(edited.updatedAt)).toBeGreaterThanOrEqual(Date.parse(edited.createdAt))

    await payload.find({ ...options, collection: 'mibs' })
    expect((await download(edited.url!, admin.token)).status).toBe(200)
    expect(parse).not.toHaveBeenCalled()

    const stored = (filename: string) => readFile(join(directory, 'mibs', filename))
    await expect(
      payload.update({
        ...record,
        data: { notes: 'discard' },
        file: file(name, contents.subarray(0, 500)),
      }),
    ).rejects.toThrow(ValidationError)
    expect(await stored(second.filename!)).toEqual(contents)
    expect(await payload.findByID(record)).toEqual(edited)
    await expect(
      payload.update({
        ...record,
        data: { notes: 'discard' },
        file: file('other.txt', standalone),
      }),
    ).rejects.toMatchObject(duplicate('EXAMPLE-MIB'))
    expect(await stored(second.filename!)).toEqual(contents)
    expect(await payload.findByID(record)).toEqual(edited)
    const replacement = Buffer.concat([Buffer.from('-- café\r\n'), revision])
    const updated = await payload.update({
      ...record,
      data: {},
      file: file(name, replacement),
      overwriteExistingFiles: true,
    })
    expect(updated).toMatchObject({
      ...data,
      id: second.id,
      createdAt: second.createdAt,
      createdBy: second.createdBy,
      updatedBy: { value: admin.user.id },
    })
    expect(await stored(updated.filename!)).toEqual(replacement)
    await expect(stored(second.filename!)).rejects.toMatchObject({ code: 'ENOENT' })
    await payload.delete(record)
    await expect(stored(updated.filename!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await stored(first.filename!)).toEqual(standalone)
    expect(await payload.findByID({ ...record, id: first.id })).toMatchObject({
      filename: first.filename,
    })
    expect(await (await download(media.url!)).text()).toBe('media')
    expect(parse).toHaveBeenCalledTimes(3)
  })
})
