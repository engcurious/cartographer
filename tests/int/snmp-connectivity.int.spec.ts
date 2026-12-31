// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import snmp from 'net-snmp'
import { getPayload, handleEndpoints, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('node:dns/promises', () => ({ lookup }))

const key = 'snmp-connectivity-test'
const community = 'private-test-community'
const oid = '1.3.6.1.2.1.1.3.0'
const get = vi.fn<(oids: string[], done: snmp.GetSetCallback) => void>()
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

function post(deviceId: string, token = admin, init: RequestInit = {}, query = '') {
  const headers = new Headers(init.headers)
  if (token) headers.set('Cookie', `${payload.config.cookiePrefix}-token=${token}`)
  return handleEndpoints({
    config: payload.config,
    payloadInstanceCacheKey: key,
    request: new Request(`http://localhost/api/devices/${deviceId}/test-snmp${query}`, {
      method: 'POST',
      ...init,
      headers,
    }),
  })
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  const { default: config } = await import('@/payload.config')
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
  const session = Object.assign(new EventEmitter(), { get, close: vi.fn() })
  const mock = session as unknown as snmp.Session
  vi.spyOn(snmp, 'createSession').mockReturnValue(mock)
  vi.spyOn(snmp, 'createV3Session').mockReturnValue(mock)
  get.mockImplementation((_, done) =>
    done(null, [{ oid, type: snmp.ObjectType.TimeTicks, value: 0 }]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  get.mockReset()
  lookup.mockReset()
})

afterAll(async () => {
  await payload?.destroy()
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
