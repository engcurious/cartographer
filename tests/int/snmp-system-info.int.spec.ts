// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import snmp from 'net-snmp'
import { createPayloadRequest, getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/snmp/client'
import { getDeviceSystemInfo, type DeviceSystemInfo } from '@/snmp/systemInfo'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('node:dns/promises', () => ({ lookup }))

const community = 'private-test-community'
const oids = [1, 2, 3, 4, 5, 6].map((n) => `1.3.6.1.2.1.1.${n}.0`)
const objectID = '1.3.6.1.4.1.32473.1'
const { OctetString, OID, TimeTicks, NoSuchObject, NoSuchInstance } = snmp.ObjectType
const bindings: snmp.Varbind[] = [
  { oid: oids[0], type: OctetString, value: Buffer.from('Test switch') },
  { oid: oids[1], type: OID, value: objectID },
  { oid: oids[2], type: TimeTicks, value: 123456 },
  { oid: oids[3], type: OctetString, value: Buffer.alloc(0) },
  { oid: oids[4], type: OctetString, value: Buffer.from('switch-01') },
  { oid: oids[5], type: OctetString, value: Buffer.from('Montréal') },
]
const get = vi.fn<(oids: string[], done: snmp.GetSetCallback) => void>()
let payload: Payload
let admin: PayloadRequest
let profileId: string
let deviceId: string

async function createDevice(host: string, snmpCredential: string | null = profileId) {
  const device = await payload.create({
    collection: 'devices',
    // Seed without an acting admin so only the explicit retrieval under test runs.
    overrideAccess: true,
    data: { name: randomUUID(), host, snmpCredential },
  })
  return device.id
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config, key: 'snmp-system-info-test' })
  const user = await payload.create({
    collection: 'users',
    overrideAccess: true,
    data: { email: 'admin@example.test', fullName: 'Admin', password: randomUUID(), role: 'admin' },
  })
  admin = await createPayloadRequest({ payload, user })
  const profile = await payload.create({
    collection: 'snmp-credentials',
    req: admin,
    overrideAccess: false,
    data: { name: randomUUID(), version: 'v2c', community },
  })
  profileId = profile.id
  deviceId = await createDevice('10.1.2.3')
})

beforeEach(() => {
  const session = Object.assign(new EventEmitter(), { get, close: vi.fn() })
  const mock = session as unknown as snmp.Session
  vi.spyOn(snmp, 'createSession').mockReturnValue(mock)
  vi.spyOn(snmp, 'createV3Session').mockReturnValue(mock)
  get.mockImplementation((_, done) => done(null, bindings))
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

describe('getDeviceSystemInfo', () => {
  it('uses the assigned profile for one six-OID GET and returns only system values', async () => {
    const info: DeviceSystemInfo = await getDeviceSystemInfo(admin, deviceId)
    expect(info).toStrictEqual({
      sysDescr: 'Test switch',
      sysObjectID: objectID,
      sysUpTime: 123456,
      sysContact: '',
      sysName: 'switch-01',
      sysLocation: 'Montréal',
    })
    expect(snmp.createSession).toHaveBeenCalledExactlyOnceWith(
      '10.1.2.3',
      community,
      expect.objectContaining({ port: 161, retries: 1, timeout: 3000 }),
    )
    expect(get).toHaveBeenCalledExactlyOnceWith(oids, expect.any(Function))
  })

  it('keeps valid values alongside unavailable OIDs and unexpected types', async () => {
    get.mockImplementationOnce((_, done) =>
      done(null, [
        { oid: oids[0], type: NoSuchObject },
        { oid: oids[1], type: OctetString, value: Buffer.from(objectID) },
        { oid: oids[2], type: TimeTicks, value: 0 },
        { oid: oids[3], type: NoSuchInstance },
        bindings[4],
        { oid: oids[5], type: OctetString, value: Buffer.from([0xff]) },
      ]),
    )
    await expect(getDeviceSystemInfo(admin, deviceId)).resolves.toStrictEqual({
      sysDescr: null,
      sysObjectID: null,
      sysUpTime: 0,
      sysContact: null,
      sysName: 'switch-01',
      sysLocation: null,
    })
    expect(get).toHaveBeenCalledOnce()
  })

  it('matches sparse client results by OID and treats an empty string as a valid reading', async () => {
    vi.spyOn(client, 'snmpGet').mockResolvedValueOnce([
      { oid: oids[5], type: 'OctetString', value: '' },
      { oid: oids[2], type: 'Integer', value: 123 },
      { oid: oids[1], type: 'OID', value: 'not.numeric' },
      { oid: oids[0], type: 'OctetString', value: 'ignore', error: 'unavailable' },
    ])
    await expect(getDeviceSystemInfo(admin, deviceId)).resolves.toStrictEqual({
      sysDescr: null,
      sysObjectID: null,
      sysUpTime: null,
      sysContact: null,
      sysName: null,
      sysLocation: '',
    })
  })

  it.each([0, 0xffffffff, -1, 1.5, 2 ** 32, '1'])(
    'validates the original TimeTicks value %s',
    async (value) => {
      get.mockImplementationOnce((_, done) =>
        done(
          null,
          bindings.map((item, index) => (index === 2 ? { ...item, value } : item)),
        ),
      )
      const info = await getDeviceSystemInfo(admin, deviceId)
      expect(info.sysUpTime).toBe(value === 0 || value === 0xffffffff ? value : null)
      expect(info.sysObjectID).toBe(objectID)
    },
  )

  it('rejects a response with no valid readings', async () => {
    get.mockImplementationOnce((_, done) =>
      done(
        null,
        oids.map((oid) => ({ oid, type: NoSuchInstance })),
      ),
    )
    await expect(getDeviceSystemInfo(admin, deviceId)).rejects.toThrow(
      'No valid SNMP system information',
    )
    expect(get).toHaveBeenCalledOnce()
  })

  it('does not retry individual OIDs after an SNMPv1 request failure', async () => {
    const profile = await payload.create({
      collection: 'snmp-credentials',
      req: admin,
      overrideAccess: false,
      data: { name: randomUUID(), version: 'v1', community },
    })
    const id = await createDevice('172.16.1.2', profile.id)
    const error = new snmp.RequestFailedError(community, snmp.ErrorStatus.NoSuchName)
    get.mockImplementationOnce((_, done) => done(error as unknown as snmp.ResponseInvalidError))
    await expect(getDeviceSystemInfo(admin, id)).rejects.toThrow(new Error('SNMP OID not found'))
    expect(get).toHaveBeenCalledExactlyOnceWith(oids, expect.any(Function))
  })

  it('rejects unsupported v3 privacy without a session, fallback or credential logging', async () => {
    const profile = await payload.create({
      collection: 'snmp-credentials',
      req: admin,
      overrideAccess: false,
      data: {
        name: randomUUID(),
        version: 'v3',
        username: 'test-reader',
        securityLevel: 'authPriv',
        authProtocol: 'SHA256',
        authPassword: randomUUID(),
        privProtocol: 'AES192',
        privPassword: randomUUID(),
      },
    })
    const id = await createDevice('192.168.1.2', profile.id)
    const logs = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(payload.logger, 'info'),
      vi.spyOn(payload.logger, 'warn'),
      vi.spyOn(payload.logger, 'error'),
    ]
    await expect(getDeviceSystemInfo(admin, id)).rejects.toThrow(
      new Error('Unsupported SNMPv3 privacy protocol'),
    )
    expect(snmp.createV3Session).not.toHaveBeenCalled()
    expect(snmp.createSession).not.toHaveBeenCalled()
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })

  it.each([
    [
      new snmp.ResponseInvalidError(community, snmp.ResponseInvalidCode.EAuthFailure, {
        community,
      }),
      'SNMP authentication or privacy check failed',
    ],
    [
      Object.assign(new Error(community), { name: 'RequestTimedOutError' }),
      'SNMP request timed out',
    ],
    [new Error(community), 'SNMP network or session error'],
  ] as const)('sanitizes request failures (#%#)', async (error, message) => {
    get.mockImplementationOnce((_, done) => done(error as snmp.ResponseInvalidError))
    const result = getDeviceSystemInfo(admin, deviceId)
    await expect(result).rejects.toThrow(new Error(message))
    await expect(result).rejects.not.toHaveProperty('info')
    await expect(result).rejects.not.toHaveProperty('cause')
    expect(get).toHaveBeenCalledOnce()
  })

  it('requires an administrator before looking up the device', async () => {
    const regular = await createPayloadRequest({ payload, user: { ...admin.user!, role: 'user' } })
    const anonymous = await createPayloadRequest({ payload, user: null })
    const find = vi.spyOn(payload, 'findByID')
    for (const req of [regular, anonymous]) {
      await expect(getDeviceSystemInfo(req, deviceId)).rejects.toMatchObject({ status: 403 })
    }
    expect(find).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
  })

  it('rejects missing devices, missing credentials and invalid saved hosts', async () => {
    const unassigned = await createDevice('10.1.2.4', null)
    const invalid = await createDevice('udp://invalid')
    await expect(getDeviceSystemInfo(admin, randomUUID())).rejects.toThrow('Device not found')
    await expect(getDeviceSystemInfo(admin, unassigned)).rejects.toThrow(
      'No SNMP credentials assigned',
    )
    await expect(getDeviceSystemInfo(admin, invalid)).rejects.toThrow('Invalid SNMP host')
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each(['127.0.0.1', '169.254.169.254', '203.0.113.1', '::1', '2001:db8::1', '::ffff:10.1.2.3'])(
    'rejects a disallowed resolved destination %s',
    async (address) => {
      const id = await createDevice('device.example')
      lookup.mockResolvedValueOnce({ address })
      await expect(getDeviceSystemInfo(admin, id)).rejects.toThrow('SNMP destination not allowed')
      expect(snmp.createSession).not.toHaveBeenCalled()
    },
  )

  it('uses the validated private IPv6 address without resolving again', async () => {
    const id = await createDevice('device.example')
    lookup.mockResolvedValueOnce({ address: 'fd12::7' })
    await getDeviceSystemInfo(admin, id)
    expect(lookup).toHaveBeenCalledExactlyOnceWith('device.example')
    expect(snmp.createSession).toHaveBeenCalledWith(
      'fd12::7',
      community,
      expect.objectContaining({ transport: 'udp6' }),
    )
  })
})
