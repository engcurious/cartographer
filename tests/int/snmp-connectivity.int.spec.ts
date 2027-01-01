// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import snmp from 'net-snmp'
import { getPayload, handleEndpoints, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryOperation } from '@/snmp/oids'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('node:dns/promises', () => ({ lookup }))

const key = 'snmp-connectivity-test'
const community = 'private-test-community'
const oid = '1.3.6.1.2.1.1.3.0'
const get = vi.fn<(oids: string[], done: snmp.GetSetCallback) => void>()
const subtree =
  vi.fn<(oid: string, count: number, feed: snmp.FeedCallback, done: snmp.DoneCallback) => void>()
let directory: string
let payload: Payload
let admin: string
let regular: string
let profileId: string
let id: string

async function login(role: 'admin' | 'user') {
  const data = { email: `${role}@example.test`, password: randomUUID() }
  await payload.create({
    collection: 'users',
    overrideAccess: true,
    data: { ...data, fullName: role, role },
  })
  const { token } = await payload.login({ collection: 'users', data })
  if (!token) throw new Error('Test login failed')
  return token
}

async function device(host: string, snmpCredential: string | null = profileId) {
  return payload.create({
    collection: 'devices',
    overrideAccess: true,
    data: { name: randomUUID(), host, snmpCredential, monitoringEnabled: false },
  })
}

function post(
  deviceId: string,
  token = admin,
  init: RequestInit = {},
  query = '',
  endpoint = 'test-snmp',
) {
  const headers = new Headers(init.headers)
  if (token) headers.set('Cookie', `${payload.config.cookiePrefix}-token=${token}`)
  return handleEndpoints({
    config: payload.config,
    payloadInstanceCacheKey: key,
    request: new Request(`http://localhost/api/devices/${deviceId}/${endpoint}${query}`, {
      method: 'POST',
      ...init,
      headers,
    }),
  })
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  directory = await mkdtemp(join(tmpdir(), 'cartographer-query-'))
  const config = await (await import('@/payload.config')).default
  for (const collection of config.collections) {
    if (collection.upload) collection.upload.staticDir = join(directory, collection.slug)
  }
  payload = await getPayload({ config, key })
  admin = await login('admin')
  regular = await login('user')
  const profile = await payload.create({
    collection: 'snmp-credentials',
    overrideAccess: true,
    data: { name: randomUUID(), version: 'v2c', community },
  })
  profileId = profile.id
  id = (await device('10.1.2.3')).id
})

beforeEach(() => {
  const session = Object.assign(new EventEmitter(), { get, subtree, close: vi.fn() })
  const mock = session as unknown as snmp.Session
  vi.spyOn(snmp, 'createSession').mockReturnValue(mock)
  vi.spyOn(snmp, 'createV3Session').mockReturnValue(mock)
  get.mockImplementation((_, done) =>
    done(null, [{ oid, type: snmp.ObjectType.TimeTicks, value: 0 }]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  subtree.mockReset()
  get.mockReset()
  lookup.mockReset()
})

afterAll(async () => {
  await payload?.destroy()
  if (directory) await rm(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('POST /api/devices/:id/test-snmp', () => {
  it('reads only sysUpTime with the saved settings and leaves device and history unchanged', async () => {
    const read = () => payload.findByID({ collection: 'devices', id, overrideAccess: true })
    const history = () =>
      payload.findVersions({
        collection: 'devices',
        where: { parent: { equals: id } },
        overrideAccess: true,
      })
    const before = await read()
    const versions = await history()
    expect(before.monitoringEnabled).toBe(false)
    const find = vi.spyOn(payload, 'findByID')
    const response = await post(id)
    expect(response.status).toBe(200)
    const reads = find.mock.calls.filter(([args]) => args.collection === 'devices')
    expect(reads).toHaveLength(1)
    expect(reads[0][0]).toMatchObject({
      id,
      overrideAccess: false,
      select: { host: true, snmpCredential: true },
    })
    const result = await response.json()
    expect(result).toEqual({ success: true, elapsedMs: expect.any(Number) })
    expect(Number.isSafeInteger(result.elapsedMs)).toBe(true)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(snmp.createSession).toHaveBeenCalledExactlyOnceWith(
      '10.1.2.3',
      community,
      expect.objectContaining({ version: snmp.Version2c, port: 161, retries: 1, timeout: 3000 }),
    )
    expect(get).toHaveBeenCalledExactlyOnceWith([oid], expect.any(Function))
    expect(await read()).toEqual(before)
    expect(await history()).toEqual(versions)
  })

  it('denies anonymous, regular and cross-site requests', async () => {
    const decrypt = vi.spyOn(payload, 'decrypt')
    for (const response of [
      await post(id, ''),
      await post(id, regular),
      await post(id, admin, { headers: { 'Sec-Fetch-Site': 'cross-site' } }),
    ]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ success: false, error: 'denied' })
    }
    expect(decrypt).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
  })

  it('rejects request overrides and a non-POST method', async () => {
    const input = { host: '192.168.1.1', credentials: 'other', port: '111', oids: '1.3.6' }
    const body = JSON.stringify(input)
    expect(
      (await post(id, admin, { body, headers: { 'Content-Type': 'application/json' } })).status,
    ).toBe(400)
    expect((await post(id, admin, {}, '?' + new URLSearchParams(input))).status).toBe(400)
    expect((await post(id, admin, { method: 'GET' })).ok).toBe(false)
    expect(get).not.toHaveBeenCalled()
  })

  it('handles missing devices and unassigned profiles', async () => {
    expect((await post(randomUUID())).status).toBe(404)
    const unassigned = await device('10.1.2.3', null)
    expect(await (await post(unassigned.id)).json()).toEqual({
      success: false,
      error: 'missing-credentials',
    })
    expect(get).not.toHaveBeenCalled()
  })

  it.each(['172.16.1.1', '192.168.1.1', 'fd12::1', 'fc00::123'])(
    'uses the exact authorized DNS result %s once',
    async (address) => {
      const saved = await device('router.example')
      lookup.mockResolvedValueOnce({ address })
      expect((await post(saved.id)).ok).toBe(true)
      expect(lookup).toHaveBeenCalledExactlyOnceWith('router.example')
      expect(snmp.createSession).toHaveBeenCalledWith(address, community, expect.any(Object))
    },
  )

  it.each([
    '127.0.0.1',
    '169.254.169.254',
    '172.32.0.1',
    '203.0.113.1',
    '224.0.0.1',
    '0.0.0.0',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.1.2.3',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
  ])('blocks %s before opening a session', async (address) => {
    const saved = await device(address)
    expect(await (await post(saved.id)).json()).toEqual({ success: false, error: 'destination' })
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it('blocks invalid hosts and DNS answers outside private networks', async () => {
    const bad = await device('udp://invalid')
    expect(await (await post(bad.id)).json()).toEqual({ success: false, error: 'host' })
    const saved = await device('router.example')
    lookup.mockResolvedValueOnce({ address: '169.254.169.254' })
    expect((await post(saved.id)).status).toBe(403)
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each([
    [snmp.ObjectType.NoSuchInstance, null],
    [snmp.ObjectType.NoSuchObject, null],
    [snmp.ObjectType.OctetString, 'unexpected'],
    [snmp.ObjectType.TimeTicks, -1],
    [snmp.ObjectType.TimeTicks, 2 ** 32],
  ] as const)('requires a valid TimeTicks reading (#%#)', async (type, value) => {
    get.mockImplementationOnce((_, done) => done(null, [{ oid, type, value }]))
    expect(await (await post(id)).json()).toEqual({ success: false, error: 'oid' })
    expect(get).toHaveBeenCalledOnce()
  })

  it.each([
    [Object.assign(new Error(community), { name: 'RequestTimedOutError' }), 'timeout', 504],
    [
      new snmp.ResponseInvalidError(community, snmp.ResponseInvalidCode.EAuthFailure),
      'authentication',
      502,
    ],
    [
      new snmp.ResponseInvalidError(community, snmp.ResponseInvalidCode.ECouldNotDecrypt),
      'authentication',
      502,
    ],
    [new snmp.RequestFailedError(community, snmp.ErrorStatus.NoSuchName), 'oid', 502],
    [new snmp.RequestFailedError(community, snmp.ErrorStatus.NoAccess), 'denied', 403],
    [new Error(community), 'network', 502],
  ] as const)('sanitizes errors (#%#)', async (error, code, status) => {
    get.mockImplementationOnce((_, done) => done(error as snmp.ResponseInvalidError))
    const response = await post(id)
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ success: false, error: code })
    expect(get).toHaveBeenCalledOnce()
  })

  it('reports an unsupported protocol without opening a session', async () => {
    const profile = await payload.create({
      collection: 'snmp-credentials',
      overrideAccess: true,
      data: {
        name: randomUUID(),
        version: 'v3',
        username: 'test-user',
        securityLevel: 'authPriv',
        authProtocol: 'SHA256',
        authPassword: randomUUID(),
        privProtocol: 'AES192',
        privPassword: randomUUID(),
      },
    })
    const saved = await device('10.1.2.3', profile.id)
    expect(await (await post(saved.id)).json()).toEqual({ success: false, error: 'configuration' })
    expect(snmp.createV3Session).not.toHaveBeenCalled()
  })
})

describe('POST /api/devices/:id/query-oid', () => {
  let mibId: string
  const scalar = { objectName: 'sysUpTime', oid: oid.slice(0, -2), operation: 'get' }
  const column = { objectName: 'sysORDescr', oid: '1.3.6.1.2.1.1.9.1.3', operation: 'walk' }
  const json = { 'Content-Type': 'application/json' }
  const data = () => ({ mibId, ...scalar })

  beforeAll(async () => {
    const file = await readFile('node_modules/net-snmp/lib/mibs/SNMPv2-MIB.mib')
    const mib = await payload.create({
      collection: 'mibs',
      overrideAccess: true,
      data: {},
      file: { name: 'fixture.mib', data: file, size: file.length, mimetype: 'text/plain' },
    })
    mibId = mib.id
  })

  function query(
    body: unknown = data(),
    deviceId = id,
    token = admin,
    init: RequestInit = {},
    search = '',
  ) {
    return post(
      deviceId,
      token,
      { headers: json, body: JSON.stringify(body), ...init },
      search,
      'query-oid',
    )
  }

  it('authorizes before reading the MIB or decrypting a credential', async () => {
    const decrypt = vi.spyOn(payload, 'decrypt')
    for (const response of [
      await query(data(), id, ''),
      await query(data(), id, regular),
      await query(data(), id, admin, { headers: { ...json, 'Sec-Fetch-Site': 'cross-site' } }),
    ]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ success: false, error: 'denied' })
      expect(response.headers.get('cache-control')).toContain('no-store')
    }
    expect(decrypt).not.toHaveBeenCalled()
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it('rejects malformed bodies, overrides and mismatched or ineligible objects before SNMP', async () => {
    const decrypt = vi.spyOn(payload, 'decrypt')
    for (const response of [
      await query(null),
      await query([]),
      await query(data(), id, admin, { body: '{' }),
      await query(data(), id, admin, { headers: { 'Content-Type': 'text/plain' } }),
      await query(data(), id, admin, {}, '?port=161'),
    ])
      expect(response.status).toBe(400)
    for (const change of [
      { host: '10.0.0.1' },
      { credentials: {} },
      { port: 161 },
      { timeout: 1000 },
      { retries: 1 },
      { limit: 100 },
      { path: 'fixture.mib' },
      { access: 'read-only' },
      { kind: 'scalar' },
      { mibId: '../fixture.mib' },
      { oid: 'sysUpTime' },
      { operation: 'set' },
      { oid },
      { objectName: 'sysName' },
      { operation: 'walk' },
      { ...column, operation: 'get' },
      { objectName: 'system', oid: '1.3.6.1.2.1.1', operation: 'walk' },
      { objectName: 'sysORTable', oid: '1.3.6.1.2.1.1.9', operation: 'walk' },
      { objectName: 'sysOREntry', oid: '1.3.6.1.2.1.1.9.1', operation: 'walk' },
      { objectName: 'sysORIndex', oid: '1.3.6.1.2.1.1.9.1.1', operation: 'walk' },
      { objectName: 'snmpMIB', oid: '1.3.6.1.6.3.1' },
      { objectName: 'coldStart', oid: '1.3.6.1.6.3.1.1.5.1' },
      { objectName: 'snmpTrapOID', oid: '1.3.6.1.6.3.1.1.4.1' },
    ])
      expect((await query({ ...data(), ...change })).status).toBe(400)
    expect((await query({ ...data(), mibId: randomUUID() })).status).toBe(404)
    expect(decrypt).not.toHaveBeenCalled()
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it('revalidates the current file and hides reader errors', async () => {
    const path = join(directory, 'mibs', 'fixture.mib')
    const original = await readFile(path)
    try {
      await writeFile(
        path,
        'EXAMPLE-MIB DEFINITIONS ::= BEGIN\nbranch OBJECT IDENTIFIER ::= { iso 3 }\nEND',
      )
      expect((await query()).status).toBe(400)
      await writeFile(path, 'malformed')
      const response = await query()
      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({ success: false, error: 'mib' })
      expect(snmp.createSession).not.toHaveBeenCalled()
    } finally {
      await writeFile(path, original)
    }
  })

  it('requires known read access and a BER-compatible instance', () => {
    const definition = { module: 'TEST', name: 'value', kind: 'scalar', oid: scalar.oid } as const
    for (const access of [
      undefined,
      'write-only',
      'not-accessible',
      'accessible-for-notify',
      'other',
    ]) {
      expect(queryOperation({ ...definition, access })).toBeUndefined()
    }
    for (const access of ['read-only', 'read-write', 'read-create']) {
      expect(queryOperation({ ...definition, access })).toBe('get')
      expect(queryOperation({ ...definition, access, kind: 'column' })).toBe('walk')
      expect(queryOperation({ ...definition, access, oid: '2.40.1' })).toBeUndefined()
      expect(queryOperation({ ...definition, access, oid: undefined })).toBeUndefined()
    }
  })

  it('gets one scalar instance without changing saved data or exposing credentials', async () => {
    const snapshot = () =>
      Promise.all([
        payload.findByID({ collection: 'devices', id, overrideAccess: true }),
        payload.findVersions({
          collection: 'devices',
          where: { parent: { equals: id } },
          overrideAccess: true,
        }),
        payload.findByID({
          collection: 'snmp-credentials',
          id: profileId,
          overrideAccess: true,
          showHiddenFields: true,
        }),
        payload.findByID({ collection: 'mibs', id: mibId, overrideAccess: true }),
        readFile(join(directory, 'mibs', 'fixture.mib')),
      ])
    const before = await snapshot()
    const response = await query()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(await response.json()).toEqual({
      success: true,
      operation: 'get',
      elapsedMs: expect.any(Number),
      truncated: false,
      results: [{ oid, type: 'TimeTicks', value: 0 }],
    })
    expect(get).toHaveBeenCalledExactlyOnceWith([oid], expect.any(Function))
    expect(subtree).not.toHaveBeenCalled()
    expect(await snapshot()).toEqual(before)
  })

  it('keeps individual OID errors distinct from successful GET readings', async () => {
    get.mockImplementationOnce((_, done) =>
      done(null, [{ oid, type: snmp.ObjectType.NoSuchInstance }]),
    )
    const response = await query()
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'oid',
      results: [{ oid, error: 'NoSuchInstance', value: null }],
    })
  })

  it('walks only the verified column and preserves text, binary, counters and instance errors', async () => {
    const { OctetString, Counter64, NoSuchObject } = snmp.ObjectType
    subtree.mockImplementationOnce((root, _, feed, done) => {
      feed([
        { oid: root + '.1', type: OctetString, value: Buffer.alloc(0) },
        { oid: root + '.2', type: OctetString, value: Buffer.from('Montréal') },
        { oid: root + '.3', type: OctetString, value: Buffer.from([0, 255]) },
        { oid: root + '.4', type: Counter64, value: Buffer.from('ffffffffffffffff', 'hex') },
        { oid: root + '.5', type: NoSuchObject },
        { oid: root + '0.1', type: OctetString, value: 'outside' },
      ])
      done(null)
    })
    const response = await query({ mibId, ...column })
    expect(await response.json()).toEqual({
      success: true,
      operation: 'walk',
      elapsedMs: expect.any(Number),
      truncated: false,
      results: [
        { oid: column.oid + '.1', type: 'OctetString', value: '' },
        { oid: column.oid + '.2', type: 'OctetString', value: 'Montréal' },
        { oid: column.oid + '.3', type: 'OctetString', value: 'AP8=', encoding: 'base64' },
        { oid: column.oid + '.4', type: 'Counter64', value: '18446744073709551615' },
        { oid: column.oid + '.5', type: 'NoSuchObject', error: 'NoSuchObject', value: null },
      ],
    })
    expect(subtree).toHaveBeenCalledExactlyOnceWith(
      column.oid,
      10,
      expect.any(Function),
      expect.any(Function),
    )
    expect(get).not.toHaveBeenCalled()
  })

  it.each([0, 101])('preserves empty and bounded WALK results (%i)', async (count) => {
    subtree.mockImplementationOnce((root, _, feed, done) => {
      if (count) {
        feed(
          Array.from({ length: count }, (_, index) => ({
            oid: root + '.' + index,
            type: snmp.ObjectType.Integer,
            value: index,
          })),
        )
      }
      done(null)
    })
    const result = await (await query({ mibId, ...column })).json()
    expect(result).toMatchObject({ success: true, truncated: count > 100 })
    expect(result.results).toHaveLength(Math.min(count, 100))
  })

  it('requires saved credentials and an authorized destination', async () => {
    expect((await query(data(), randomUUID())).status).toBe(404)
    lookup.mockResolvedValueOnce({ address: '127.0.0.1' })
    for (const [saved, error] of [
      [await device('10.1.1.1', null), 'missing-credentials'],
      [await device('udp://bad'), 'host'],
      [await device('router.example'), 'destination'],
    ] as const) {
      expect(await (await query(data(), saved.id)).json()).toEqual({ success: false, error })
    }
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each([
    [Object.assign(new Error(community), { name: 'RequestTimedOutError' }), 'timeout', 504],
    [
      new snmp.ResponseInvalidError(community, snmp.ResponseInvalidCode.EAuthFailure),
      'authentication',
      502,
    ],
  ] as const)('sanitizes WALK failures (#%#)', async (error, code, status) => {
    subtree.mockImplementationOnce((_, _count, _feed, done) => done(error))
    const response = await query({ mibId, ...column })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ success: false, error: code })
  })
})
