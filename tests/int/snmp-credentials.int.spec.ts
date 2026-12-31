// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import snmp from 'net-snmp'
import { createPayloadRequest, getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { snmpGet, type SnmpCredentials } from '@/snmp/client'
import { getDeviceSNMPCredentials } from '@/snmp/credentials'

const community = { version: 'v2c', community: 'test-community' } as const
const v3 = { version: 'v3', username: 'test-reader', securityLevel: 'noAuthNoPriv' } as const
const authenticated = {
  ...v3,
  securityLevel: 'authNoPriv',
  authProtocol: 'SHA256',
  authPassword: 'test-auth-password',
} as const
const privateProfile = {
  ...authenticated,
  securityLevel: 'authPriv',
  privProtocol: 'AES256C',
  privPassword: 'test-privacy-password',
  contextName: 'test-context',
} as const

let payload: Payload
let admin: PayloadRequest
let regular: PayloadRequest

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config, key: 'snmp-credentials-test' })
  async function request(role: 'admin' | 'user') {
    const user = await payload.create({
      collection: 'users',
      overrideAccess: true,
      data: { email: `${role}@example.test`, fullName: role, password: randomUUID(), role },
    })
    return createPayloadRequest({ payload, user })
  }
  admin = await request('admin')
  regular = await request('user')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await payload?.destroy()
  vi.unstubAllEnvs()
})

function createProfile(credentials: SnmpCredentials) {
  return payload.create({
    collection: 'snmp-credentials',
    req: admin,
    overrideAccess: false,
    data: { name: randomUUID(), ...credentials },
  })
}

function createDevice(snmpCredential?: string) {
  return payload.create({
    collection: 'devices',
    req: admin,
    overrideAccess: false,
    data: { name: randomUUID(), host: '192.0.2.1', snmpCredential },
  })
}

describe('getDeviceSNMPCredentials', () => {
  it.each([
    ['v1', { ...community, version: 'v1' }, 1],
    ['v2c', community, 1],
    ['noAuthNoPriv', v3, 0],
    ['authNoPriv', authenticated, 1],
    ['authPriv', privateProfile, 2],
  ] as const)('prepares only the required %s fields for snmpGet', async (_, credentials, count) => {
    const profile = await createProfile(credentials)
    const device = await createDevice(profile.id)
    const decrypt = vi.spyOn(payload, 'decrypt')
    const result: SnmpCredentials = await getDeviceSNMPCredentials(admin, device.id)
    expect(result).toStrictEqual(credentials)
    expect(decrypt).toHaveBeenCalledTimes(count)

    const oid = '1.3.6.1.2.1.1.3.0'
    const session = Object.assign(new EventEmitter(), {
      close: vi.fn(),
      get: (_oids: string[], done: snmp.GetSetCallback) =>
        done(null, [{ oid, type: snmp.ObjectType.TimeTicks, value: 123 }]),
    })
    const mock = session as unknown as snmp.Session
    vi.spyOn(snmp, 'createSession').mockReturnValue(mock)
    vi.spyOn(snmp, 'createV3Session').mockReturnValue(mock)
    await expect(snmpGet({ host: device.host, credentials: result, oids: [oid] })).resolves.toEqual(
      [{ oid, type: 'TimeTicks', value: 123 }],
    )
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('uses only the stored assignment and keeps hidden fields out of normal reads', async () => {
    const profile = await createProfile(community)
    const device = await createDevice(profile.id)
    const visible = await payload.findByID({
      collection: 'snmp-credentials',
      id: profile.id,
      req: admin,
      overrideAccess: false,
    })
    expect(visible.community).toMatch(/^•/)
    expect(visible).not.toHaveProperty('encryptedSecrets')
    const find = vi.spyOn(payload, 'findByID')
    await expect(getDeviceSNMPCredentials(admin, device.id)).resolves.toEqual(community)
    expect(find).toHaveBeenCalledTimes(2)
    expect(find).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        collection: 'devices',
        id: device.id,
        overrideAccess: false,
        depth: 0,
      }),
    )
    expect(find).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        collection: 'snmp-credentials',
        id: profile.id,
        overrideAccess: true,
        showHiddenFields: true,
      }),
    )
    await expect(getDeviceSNMPCredentials(admin, profile.id)).rejects.toThrow('Device not found')
  })

  it('reads shared profiles afresh after rotation, reassignment and removal', async () => {
    const profile = await createProfile(community)
    const first = await createDevice(profile.id)
    const second = await createDevice(profile.id)
    await expect(getDeviceSNMPCredentials(admin, first.id)).resolves.toEqual(community)
    const rotated = { ...community, community: 'rotated-community' }
    await payload.update({
      collection: 'snmp-credentials',
      id: profile.id,
      req: admin,
      overrideAccess: false,
      data: rotated,
    })
    for (const device of [first, second]) {
      await expect(getDeviceSNMPCredentials(admin, device.id)).resolves.toEqual(rotated)
    }
    const other = await createProfile(v3)
    const assign = (snmpCredential: string | null) =>
      payload.update({
        collection: 'devices',
        id: first.id,
        req: admin,
        overrideAccess: false,
        data: { snmpCredential },
      })
    await assign(other.id)
    await expect(getDeviceSNMPCredentials(admin, first.id)).resolves.toEqual(v3)
    await assign(null)
    await expect(getDeviceSNMPCredentials(admin, first.id)).rejects.toThrow(
      'No SNMP credentials assigned',
    )
    await expect(getDeviceSNMPCredentials(admin, second.id)).resolves.toEqual(rotated)
  })

  it('denies regular users, anonymous requests and browsers before any lookup', async () => {
    const anonymous = await createPayloadRequest({ payload, user: null })
    const find = vi.spyOn(payload, 'findByID')
    const decrypt = vi.spyOn(payload, 'decrypt')
    for (const req of [regular, anonymous]) {
      await expect(getDeviceSNMPCredentials(req, randomUUID())).rejects.toMatchObject({
        status: 403,
      })
    }
    vi.stubGlobal('window', {})
    await expect(getDeviceSNMPCredentials(admin, randomUUID())).rejects.toMatchObject({
      status: 403,
    })
    expect(find).not.toHaveBeenCalled()
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('respects the device relationship field restriction for GraphQL requests', async () => {
    const profile = await createProfile(community)
    const device = await createDevice(profile.id)
    const req = await createPayloadRequest({
      payload,
      user: admin.user,
      req: { payloadAPI: 'GraphQL' },
    })
    const find = vi.spyOn(payload, 'findByID')
    const decrypt = vi.spyOn(payload, 'decrypt')
    await expect(getDeviceSNMPCredentials(req, device.id)).rejects.toThrow(
      'No SNMP credentials assigned',
    )
    expect(find).toHaveBeenCalledOnce()
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('distinguishes an unassigned device from a dangling relationship', async () => {
    const device = await createDevice()
    await expect(getDeviceSNMPCredentials(admin, device.id)).rejects.toThrow(
      'No SNMP credentials assigned',
    )
    const dangling = { id: device.id, snmpCredential: randomUUID() }
    vi.spyOn(payload.db, 'findOne').mockResolvedValueOnce(dangling)
    await expect(getDeviceSNMPCredentials(admin, device.id)).rejects.toThrow(
      'Assigned SNMP credential profile not found',
    )
  })

  it('leaves protocol compatibility checks to the SNMP client', async () => {
    const credentials = { ...privateProfile, privProtocol: 'AES192C' } as const
    const profile = await createProfile(credentials)
    const device = await createDevice(profile.id)
    await expect(getDeviceSNMPCredentials(admin, device.id)).resolves.toStrictEqual(credentials)
  })

  it('ignores unused ciphertext and preserves an optional v3 context', async () => {
    const credentials = { ...v3, contextName: 'context-only' }
    const profile = await createProfile(credentials)
    const device = await createDevice(profile.id)
    await payload.db.updateOne({
      collection: 'snmp-credentials',
      id: profile.id,
      data: { encryptedSecrets: { authPassword: 'unused', privPassword: 'unused' } },
    })
    const decrypt = vi.spyOn(payload, 'decrypt')
    await expect(getDeviceSNMPCredentials(admin, device.id)).resolves.toStrictEqual(credentials)
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('rejects an encrypted display mask as an invalid secret', async () => {
    const profile = await createProfile(community)
    const device = await createDevice(profile.id)
    await payload.db.updateOne({
      collection: 'snmp-credentials',
      id: profile.id,
      data: { encryptedSecrets: { community: payload.encrypt('••••••••fake') } },
    })
    await expect(getDeviceSNMPCredentials(admin, device.id)).rejects.toThrow('Invalid SNMP secret')
  })

  it.each([
    [{ username: null }, 'Missing SNMPv3 username'],
    [{ securityLevel: null }, 'Missing SNMPv3 username or security level'],
    [{ securityLevel: 'invalid' }, 'Invalid SNMPv3 security level'],
    [{ version: 'invalid' }, 'Invalid SNMP credential version'],
    [{ authProtocol: null }, 'Missing SNMPv3 authentication protocol'],
    [{ privProtocol: null }, 'Missing SNMPv3 privacy protocol'],
    [{ encryptedSecrets: {} }, 'Missing encrypted SNMP secret'],
    [{ encryptedSecrets: { authPassword: 42 } }, 'Missing encrypted SNMP secret'],
  ] as const)('rejects incomplete or invalid stored data (#%#)', async (data, message) => {
    const profile = await createProfile(privateProfile)
    const device = await createDevice(profile.id)
    // Simulate corrupt records that the collection's normal write hooks would reject.
    await payload.db.updateOne({ collection: 'snmp-credentials', id: profile.id, data })
    const decrypt = vi.spyOn(payload, 'decrypt')
    await expect(getDeviceSNMPCredentials(admin, device.id)).rejects.toThrow(message)
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('does not forward internal database error details', async () => {
    vi.spyOn(payload.db, 'findOne').mockRejectedValueOnce(new Error(community.community))
    await expect(getDeviceSNMPCredentials(admin, randomUUID())).rejects.toMatchObject({
      message: 'Unable to retrieve device SNMP credentials',
      data: null,
      cause: null,
    })
  })

  it('keeps successful reads and native decryption failures out of logs', async () => {
    const profile = await createProfile(community)
    const device = await createDevice(profile.id)
    const logs = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(payload.logger, 'error'),
      vi.spyOn(payload.logger, 'warn'),
      vi.spyOn(payload.logger, 'info'),
      vi.spyOn(payload.logger, 'debug'),
    ]
    await expect(getDeviceSNMPCredentials(admin, device.id)).resolves.toEqual(community)
    const ciphertext = 'v1:private-key-id:invalid:invalid:invalid'
    await payload.db.updateOne({
      collection: 'snmp-credentials',
      id: profile.id,
      data: { encryptedSecrets: { community: ciphertext } },
    })
    const result = getDeviceSNMPCredentials(admin, device.id)
    await expect(result).rejects.toMatchObject({
      message: 'Unable to decrypt SNMP secret',
      data: null,
      cause: null,
    })
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })
})
