// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import {
  createPayloadRequest,
  getPayload,
  handleEndpoints,
  type Payload,
  type PayloadRequest,
} from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Device } from '@/payload-types'
import { snmpGet, type SnmpResult } from '@/snmp/client'
import { saveDeviceSystemInfo } from '@/snmp/saveSystemInfo'

vi.mock('@/snmp/client', async (original) => ({
  ...(await original<typeof import('@/snmp/client')>()),
  snmpGet: vi.fn(),
}))

const get = vi.mocked(snmpGet)
const community = 'private-test-community'
const manual = {
  host: '10.1.2.3',
  name: 'Switch',
  macAddress: '02:00:00:00:00:01',
  vendor: 'Vendor',
  model: 'Model',
  description: 'Manual description',
  notes: 'Manual notes',
}
const readings = {
  sysName: 'switch-01',
  sysDescr: 'Reported description',
  sysObjectID: '1.3.6.1.4.1.32473.1',
  sysUpTime: 123456,
  sysContact: 'Support',
  sysLocation: 'Rack A',
}
const bindings: SnmpResult[] = [
  { oid: '1.3.6.1.2.1.1.1.0', type: 'OctetString', value: readings.sysDescr },
  { oid: '1.3.6.1.2.1.1.2.0', type: 'OID', value: readings.sysObjectID },
  { oid: '1.3.6.1.2.1.1.3.0', type: 'TimeTicks', value: readings.sysUpTime },
  { oid: '1.3.6.1.2.1.1.4.0', type: 'OctetString', value: readings.sysContact },
  { oid: '1.3.6.1.2.1.1.5.0', type: 'OctetString', value: readings.sysName },
  { oid: '1.3.6.1.2.1.1.6.0', type: 'OctetString', value: readings.sysLocation },
]
const empty = Object.fromEntries(
  [...Object.keys(readings), 'retrievedAt'].map((key) => [key, null]),
)
let payload: Payload
let admin: PayloadRequest
let regular: PayloadRequest
let token: string
let regularToken: string
let first: string
let second: string

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config })
  const password = randomUUID()
  async function request(role: 'admin' | 'user') {
    const user = await payload.create({
      collection: 'users',
      overrideAccess: true,
      data: { email: `${role}@example.test`, fullName: role, password, role },
    })
    return createPayloadRequest({ payload, user })
  }
  admin = await request('admin')
  regular = await request('user')
  const login = await payload.login({
    collection: 'users',
    data: { email: 'admin@example.test', password },
  })
  token = login.token!
  const userLogin = await payload.login({
    collection: 'users',
    data: { email: 'user@example.test', password },
  })
  regularToken = userLogin.token!
  async function profile() {
    const doc = await payload.create({
      collection: 'snmp-credentials',
      req: admin,
      overrideAccess: false,
      data: { name: randomUUID(), version: 'v2c', community },
    })
    return doc.id
  }
  first = await profile()
  second = await profile()
})

beforeEach(() => {
  get.mockReset().mockResolvedValue(bindings)
})

afterAll(async () => {
  await payload?.destroy()
  vi.unstubAllEnvs()
})

function create(snmpCredential: string | null = first) {
  return payload.create({
    collection: 'devices',
    req: admin,
    overrideAccess: false,
    data: { ...manual, snmpCredential },
  })
}

function update(id: string, data: Partial<Device>, req = admin) {
  return payload.update({ collection: 'devices', id, req, overrideAccess: false, data })
}

function read(id: string, req = admin) {
  return payload.findByID({ collection: 'devices', id, req, overrideAccess: false, depth: 0 })
}

function versions(id: string) {
  return payload.findVersions({
    collection: 'devices',
    where: { parent: { equals: id } },
    req: admin,
    overrideAccess: false,
  })
}

describe('automatic SNMP system information', () => {
  it('defines the seven optional read-only fields in display order', () => {
    const group = payload.collections.devices.config.fields.find(
      (field) => 'name' in field && field.name === 'systemInfo',
    )
    if (group?.type !== 'group') throw new Error('Missing systemInfo group')
    expect(group.label).toBe('SNMP System Information')
    expect(group.admin?.readOnly).toBe(true)
    expect(
      group.fields.map((field) => {
        if (!('name' in field)) throw new Error('Missing field name')
        expect(field.admin).toMatchObject({ readOnly: true })
        expect(field).not.toHaveProperty('required', true)
        return [field.name, field.type]
      }),
    ).toEqual([
      ['sysName', 'text'],
      ['sysDescr', 'textarea'],
      ['sysObjectID', 'text'],
      ['sysUpTime', 'number'],
      ['sysContact', 'text'],
      ['sysLocation', 'text'],
      ['retrievedAt', 'date'],
    ])
  })

  it('returns and stores one snapshot with the acting author and one extra version', async () => {
    const start = Date.now()
    const doc = await create()
    expect(get).toHaveBeenCalledOnce()
    expect(doc).toMatchObject({ ...manual, monitoringEnabled: false, systemInfo: readings })
    const timestamp = doc.systemInfo!.retrievedAt!
    expect(timestamp).toMatch(/Z$/)
    expect(Date.parse(timestamp)).toBeGreaterThanOrEqual(start)
    expect(Date.parse(timestamp)).toBeLessThanOrEqual(Date.now())
    const stored = await read(doc.id)
    expect(stored).toMatchObject({
      ...manual,
      systemInfo: doc.systemInfo,
      updatedAt: doc.updatedAt,
    })
    expect(stored.createdBy).toEqual(stored.updatedBy)
    expect(stored.updatedBy).toMatchObject({ relationTo: 'users', value: admin.user!.id })
    expect(JSON.stringify(stored)).not.toContain(community)
    const history = await versions(doc.id)
    expect(history.totalDocs).toBe(2)
    expect(history.docs.map(({ version }) => version.systemInfo)).toContainEqual(doc.systemInfo)
  })

  it('only retrieves on assignment, replacement or host changes with credentials', async () => {
    const { id } = await create(null)
    await update(id, { host: '10.1.2.4' })
    expect(get).not.toHaveBeenCalled()
    const assigned = await update(id, { snmpCredential: first })
    expect(assigned.systemInfo).toMatchObject(readings)
    expect(get).toHaveBeenCalledOnce()
    await update(id, {
      name: 'new',
      notes: 'edited',
      description: 'edited',
      monitoringEnabled: true,
    })
    await update(id, { snmpCredential: first, monitoringEnabled: false })
    await payload.update({
      collection: 'snmp-credentials',
      id: first,
      req: admin,
      overrideAccess: false,
      data: { community: 'changed-community' },
    })
    expect(get).toHaveBeenCalledOnce()
    await update(id, { snmpCredential: second })
    expect(get).toHaveBeenCalledTimes(2)
    await update(id, { host: '10.1.2.5' })
    expect(get).toHaveBeenCalledTimes(3)
    const combined = await update(id, { host: '10.1.2.6', snmpCredential: first })
    expect(get).toHaveBeenCalledTimes(4)
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ host: '10.1.2.6' }))
    const removed = await update(id, { snmpCredential: null })
    expect(removed.systemInfo).toEqual(combined.systemInfo)
    expect(get).toHaveBeenCalledTimes(4)
    await update(id, { snmpCredential: second })
    expect(get).toHaveBeenCalledTimes(5)
  })

  it('keeps the saved snapshot without querying SNMP when profile assignments change', async () => {
    const profile = await payload.create({
      collection: 'monitoring-profiles',
      req: admin,
      overrideAccess: false,
      data: { name: 'System Health' },
    })
    const doc = await create()
    get.mockClear()
    for (const monitoringProfiles of [[profile.id], []]) {
      await update(doc.id, { monitoringProfiles })
      expect(await read(doc.id)).toMatchObject({
        ...manual,
        snmpCredential: first,
        systemInfo: doc.systemInfo,
        monitoringProfiles,
      })
    }
    expect(get).not.toHaveBeenCalled()
  })

  it('leaves devices untouched when reading and saving an assigned profile', async () => {
    const profiles = {
      collection: 'monitoring-profiles',
      req: admin,
      overrideAccess: false,
    } as const
    const { id } = await payload.create({ ...profiles, data: { name: 'Switch health' } })
    const device = await create()
    await update(device.id, { monitoringProfiles: [id] })
    const before = await read(device.id)
    get.mockClear()

    const profile = await payload.findByID({ ...profiles, id })
    expect(profile.assignedDevices?.docs).toEqual([device.id])
    await payload.update({ ...profiles, id, data: { notes: 'Updated' } })
    expect(await read(device.id)).toEqual(before)
    expect(get).not.toHaveBeenCalled()
  })

  it('replaces stale values with null while preserving empty strings and zero ticks', async () => {
    const doc = await create()
    get.mockResolvedValueOnce([
      { ...bindings[2], value: 0 },
      { ...bindings[4], value: '' },
    ])
    const result = await saveDeviceSystemInfo(admin, doc.id)
    expect(result.success).toBe(true)
    const stored = await read(doc.id)
    expect(stored.systemInfo).toEqual({
      ...empty,
      sysName: '',
      sysUpTime: 0,
      retrievedAt: expect.any(String),
    })
    expect(stored.systemInfo?.retrievedAt).not.toEqual(doc.systemInfo?.retrievedAt)
    expect(result).toEqual({
      success: true,
      systemInfo: stored.systemInfo,
      updatedAt: stored.updatedAt,
    })
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('respects partial save responses and treats a populated profile as the same assignment', async () => {
    const doc = await payload.create({
      collection: 'devices',
      req: admin,
      overrideAccess: false,
      data: { ...manual, snmpCredential: first },
      select: { systemInfo: { sysName: true } },
    })
    expect(doc).toEqual({ id: expect.any(String), systemInfo: { sysName: readings.sysName } })
    const profile = await payload.findByID({
      collection: 'snmp-credentials',
      id: first,
      req: admin,
      overrideAccess: false,
    })
    await update(doc.id, { snmpCredential: profile })
    expect(get).toHaveBeenCalledOnce()
    expect((await read(doc.id)).systemInfo).toMatchObject(readings)
  })

  it('keeps valid saves on failure and clears the snapshot only when the host changes', async () => {
    const error = new Error('network failure ' + community)
    get.mockRejectedValueOnce(error)
    const failed = await create()
    expect((await read(failed.id)).systemInfo).toEqual(empty)
    expect((await versions(failed.id)).totalDocs).toBe(1)
    const doc = await create()
    get.mockRejectedValue(error)
    await update(doc.id, { snmpCredential: second })
    expect((await read(doc.id)).systemInfo).toEqual(doc.systemInfo)
    await update(doc.id, { host: '10.1.2.7' })
    expect(await read(doc.id)).toMatchObject({ host: '10.1.2.7', systemInfo: empty })
    expect((await versions(doc.id)).totalDocs).toBe(4)
    get.mockResolvedValue(bindings)
    const other = await create()
    await update(other.id, { snmpCredential: null, host: '10.1.2.8' })
    expect((await read(other.id)).systemInfo).toEqual(empty)
    expect(get).toHaveBeenCalledTimes(5)
  })

  it('contains persistence errors without logging secrets or rolling back creation', async () => {
    const log = vi.spyOn(payload.logger, 'error')
    const write = vi.spyOn(payload, 'update').mockRejectedValueOnce(new Error(community))
    try {
      const doc = await create()
      expect(write).toHaveBeenCalledOnce()
      expect((await read(doc.id)).systemInfo).toEqual(empty)
      expect(JSON.stringify(doc)).not.toContain(community)
      get.mockRejectedValueOnce(new Error('raw error ' + community))
      expect(await saveDeviceSystemInfo(admin, doc.id)).toEqual({
        success: false,
        error: 'retrieval',
      })
      expect(log).not.toHaveBeenCalled()
    } finally {
      write.mockRestore()
      log.mockRestore()
    }
  })

  it.each(['host change', 'credential change', 'deletion'])(
    'discards a late response after a %s',
    async (change) => {
      const { id } = await create()
      get.mockImplementationOnce(async () => {
        if (change === 'deletion') {
          await payload.delete({ collection: 'devices', id, req: admin, overrideAccess: false })
        } else {
          await update(
            id,
            change === 'host change' ? { host: '10.1.2.9' } : { snmpCredential: second },
          )
        }
        return [{ ...bindings[4], value: 'late response' }]
      })
      const result = await saveDeviceSystemInfo(admin, id)
      expect(result).toEqual({ success: false, error: 'unavailable' })
      if (change === 'deletion') {
        expect(await saveDeviceSystemInfo(admin, id)).toEqual(result)
        expect(get).toHaveBeenCalledTimes(2)
      } else {
        expect((await read(id)).systemInfo).toMatchObject(readings)
        expect((await versions(id)).totalDocs).toBe(4)
      }
    },
  )

  it('allows regular users to read the group but not update or refresh it', async () => {
    const doc = await create()
    const visible = await read(doc.id, regular)
    expect(visible.systemInfo).toEqual(doc.systemInfo)
    expect(visible).not.toHaveProperty('snmpCredential')
    await expect(update(doc.id, { notes: 'blocked' }, regular)).rejects.toMatchObject({
      status: 403,
    })
    expect(await saveDeviceSystemInfo(regular, doc.id)).toEqual({ success: false, error: 'denied' })
    expect(get).toHaveBeenCalledOnce()
  })
})

function request(path: string, body: unknown, method = 'POST') {
  return new Request('http://localhost/api/' + path, {
    method,
    headers: {
      Cookie: `${payload.config.cookiePrefix}-token=${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

describe('system information API protection', () => {
  const forged = { ...readings, sysName: 'forged', retrievedAt: '2020-01-01T00:00:00.000Z' }

  it('ignores administrator REST input on create and update, including fake context', async () => {
    const post = await handleEndpoints({
      config: payload.config,
      request: request('devices', { ...manual, systemInfo: forged }),
    })
    expect(post.status).toBe(201)
    const { doc } = await post.json()
    expect(doc.systemInfo).toEqual(empty)
    const saved = await update(doc.id, { snmpCredential: first })
    const patch = await handleEndpoints({
      config: payload.config,
      request: request(
        'devices/' + doc.id,
        {
          notes: 'allowed',
          context: { systemInfoSave: true },
          systemInfo: forged,
        },
        'PATCH',
      ),
    })
    expect(patch.status).toBe(200)
    expect(await read(doc.id)).toMatchObject({ notes: 'allowed', systemInfo: saved.systemInfo })
    expect(get).toHaveBeenCalledOnce()
  })

  it('ignores administrator GraphQL input and retrieves with the saved, hidden relationship', async () => {
    const post = GRAPHQL_POST(payload.config)
    async function mutate(query: string) {
      const response = await post(request('graphql', { query }))
      const result = await response.json()
      expect(result.errors).toBeUndefined()
      return result.data.device
    }
    const doc = await mutate(`mutation {
      device: createDevice(data: {name: "GraphQL", host: "10.1.2.3", systemInfo: {sysName: "forged"}}) {
        id systemInfo { sysName }
      }
    }`)
    expect(doc.systemInfo.sysName).toBeNull()
    const assigned = await mutate(`mutation {
      device: updateDevice(id: "${doc.id}", data: {snmpCredential: "${first}"}) {
        systemInfo { sysName }
      }
    }`)
    expect(assigned.systemInfo.sysName).toBe(readings.sysName)
    const edited = await mutate(`mutation {
      device: updateDevice(id: "${doc.id}", data: {notes: "allowed", systemInfo: {sysName: "forged"}}) {
        notes systemInfo { sysName }
      }
    }`)
    expect(edited).toEqual({ notes: 'allowed', systemInfo: { sysName: readings.sysName } })
    expect((await read(doc.id)).systemInfo).toMatchObject(readings)
    expect(get).toHaveBeenCalledOnce()
  })
})

describe('POST /api/devices/:id/refresh-system-info', () => {
  function refresh(id: string, auth = token, init: RequestInit = {}, query = '') {
    const headers = new Headers(init.headers)
    if (auth) headers.set('Cookie', `${payload.config.cookiePrefix}-token=${auth}`)
    return handleEndpoints({
      config: payload.config,
      request: new Request(`http://localhost/api/devices/${id}/refresh-system-info${query}`, {
        method: 'POST',
        ...init,
        headers,
      }),
    })
  }

  it('rejects anonymous, regular and cross-site requests and device overrides', async () => {
    const { id } = await create()
    get.mockClear()
    for (const response of [
      await refresh(id, ''),
      await refresh(id, regularToken),
      await refresh(id, token, { headers: { 'Sec-Fetch-Site': 'cross-site' } }),
    ]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ success: false, error: 'denied' })
    }
    const body = JSON.stringify({
      host: '10.0.0.1',
      credentials: community,
      oids: [],
      systemInfo: readings,
    })
    expect((await refresh(id, token, { body })).status).toBe(400)
    expect((await refresh(id, token, {}, '?host=10.0.0.1')).status).toBe(400)
    expect((await refresh(id, token, { method: 'GET' })).ok).toBe(false)
    expect(get).not.toHaveBeenCalled()
  })

  it('refreshes a saved device once with monitoring off and returns only the snapshot and revision', async () => {
    const doc = await create()
    const before = await versions(doc.id)
    get.mockClear().mockResolvedValueOnce([
      { ...bindings[2], value: 0 },
      { ...bindings[4], value: 'refreshed' },
    ])
    const response = await refresh(doc.id)
    expect(response.status).toBe(200)
    const stored = await read(doc.id)
    expect(stored).toMatchObject({ ...manual, monitoringEnabled: false, snmpCredential: first })
    expect(stored.systemInfo).toEqual({
      ...empty,
      sysUpTime: 0,
      sysName: 'refreshed',
      retrievedAt: expect.any(String),
    })
    expect(Date.parse(stored.systemInfo!.retrievedAt!)).toBeGreaterThan(
      Date.parse(doc.systemInfo!.retrievedAt!),
    )
    expect(await response.json()).toEqual({
      success: true,
      systemInfo: stored.systemInfo,
      updatedAt: stored.updatedAt,
    })
    expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: manual.host }))
    expect((await versions(doc.id)).totalDocs).toBe(before.totalDocs + 1)
  })

  it('requires saved credentials and preserves data and versions on retrieval failure', async () => {
    const unassigned = await create(null)
    const missing = await refresh(unassigned.id)
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ success: false, error: 'missing-credentials' })
    expect(get).not.toHaveBeenCalled()
    const { id } = await create()
    const before = await read(id)
    const history = await versions(id)
    get.mockClear().mockRejectedValueOnce(new Error('SNMP request timed out'))
    const timeout = await refresh(id)
    expect(timeout.status).toBe(504)
    expect(await timeout.json()).toEqual({ success: false, error: 'timeout' })
    get.mockRejectedValueOnce(new Error('network failure ' + community))
    const failed = await refresh(id)
    expect(await failed.json()).toEqual({ success: false, error: 'retrieval' })
    expect(get).toHaveBeenCalledTimes(2)
    expect(await read(id)).toEqual(before)
    expect(await versions(id)).toEqual(history)
  })

  it('keeps the previous revision and hides internal details if persistence fails', async () => {
    const { id } = await create()
    const before = await read(id)
    const history = await versions(id)
    get.mockClear()
    const write = vi.spyOn(payload, 'update').mockRejectedValueOnce(new Error(community))
    try {
      const response = await refresh(id)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ success: false, error: 'persistence' })
      expect(get).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledOnce()
      expect(await read(id)).toEqual(before)
      expect(await versions(id)).toEqual(history)
    } finally {
      write.mockRestore()
    }
  })
})
