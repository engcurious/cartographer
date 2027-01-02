// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPayload, handleEndpoints, type Payload } from 'payload'
import { mergeListSearchAndWhere } from 'payload/shared'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { profileOptionsURL } from '@/components/DeviceSelector'
import { measurementFromDefinition } from '@/mib/measurement'
import type { User } from '@/payload-types'

const collection = 'monitoring-profiles'
const key = 'monitoring-profiles-test'
const password = randomUUID()
const options = { collection, overrideAccess: false, depth: 0 } as const
const uptime = {
  name: 'Uptime',
  metricName: 'system_uptime',
  oid: '1.3.6.1.2.1.1.3.0',
  operation: 'get',
  metricType: 'gauge',
} as const
const traffic = {
  name: 'Input traffic',
  metricName: '_ifInOctets2',
  oid: '1.3.6.1.2.1.2.2.1.10',
  operation: 'walk',
  metricType: 'counter',
  enabled: false,
} as const

let directory: string
let payload: Payload
let admin: User
let regular: User

beforeAll(async () => {
  // A transaction needs a file-backed database shared by SQLite connections.
  directory = await mkdtemp(join(tmpdir(), 'profiles-'))
  vi.stubEnv('DATABASE_URL', 'file:' + join(directory, 'profiles.db'))
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config, key })
  function createUser(role: 'admin' | 'user') {
    return payload.create({
      collection: 'users',
      overrideAccess: true,
      data: { email: role + '@example.test', fullName: role, password, role },
    })
  }
  admin = await createUser('admin')
  regular = await createUser('user')
})

afterAll(async () => {
  await payload?.destroy()
  if (directory) await rm(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

it('lets an administrator create a profile with just a name, edit it and delete it', async () => {
  const profile = await payload.create({ ...options, user: admin, data: { name: 'Core' } })
  expect(profile.measurements).toEqual([])
  expect(profile.createdBy).toEqual({ relationTo: 'users', value: admin.id })
  const document = { ...options, user: admin, id: profile.id }
  const data = { name: 'Core switches', description: 'Data center', notes: 'Review quarterly' }
  await payload.update({ ...document, data })
  expect(await payload.findByID(document)).toMatchObject(data)
  await payload.delete(document)
  await expect(payload.findByID(document)).rejects.toMatchObject({ status: 404 })
})

const assignedMessage =
  'This monitoring profile is assigned to one or more devices. Remove all device assignments before deleting it.'

it('protects a profile until the last device assignment is removed', async () => {
  const profiles = { ...options, user: admin }
  const { id } = await payload.create({
    ...profiles,
    data: { name: 'Shared uptime', measurements: [uptime] },
  })
  const profile = { ...profiles, id }
  const devices = { ...profiles, collection: 'devices' } as const
  const enabled = await payload.create({
    ...devices,
    data: { name: 'Router', host: '192.0.2.6', monitoringEnabled: true, monitoringProfiles: [id] },
  })
  const conflict = { status: 409, message: assignedMessage }
  await expect(payload.delete(profile)).rejects.toMatchObject(conflict)

  const disabled = await payload.create({
    ...devices,
    data: { name: 'Switch', host: '192.0.2.7', monitoringEnabled: false, monitoringProfiles: [id] },
  })
  const before = await payload.findByID(profile)
  await expect(payload.delete(profile)).rejects.toMatchObject(conflict)
  expect(await payload.findByID(profile)).toEqual(before)
  for (const device of [enabled, disabled]) {
    expect(await payload.findByID({ ...devices, id: device.id })).toEqual(device)
  }

  await payload.update({ ...devices, id: enabled.id, data: { monitoringProfiles: [] } })
  await expect(payload.delete(profile)).rejects.toMatchObject(conflict)
  await payload.update({ ...devices, id: disabled.id, data: { monitoringProfiles: [] } })
  await payload.delete(profile)
  await expect(payload.findByID(profile)).rejects.toMatchObject({ status: 404 })
})

it('deletes only unassigned profiles in a bulk request', async () => {
  const profiles = { ...options, user: admin }
  const assigned = await payload.create({ ...profiles, data: { name: 'In use' } })
  const unused = await payload.create({ ...profiles, data: { name: 'Unused' } })
  const device = await payload.create({
    ...profiles,
    collection: 'devices',
    data: { name: 'PDU', host: '192.0.2.8', monitoringProfiles: [assigned.id] },
  })
  const result = await payload.delete({
    ...profiles,
    where: { id: { in: [assigned.id, unused.id] } },
  })
  expect(result.errors).toMatchObject([{ id: assigned.id, message: assignedMessage }])
  expect(result.docs).toMatchObject([{ id: unused.id }])
  const saved = await payload.findByID({ ...profiles, id: assigned.id })
  expect(saved.assignedDevices?.docs).toEqual([device.id])
})

it('rejects empty, whitespace-only and duplicate names on create and update', async () => {
  const access = { ...options, user: admin }
  await payload.create({ ...access, data: { name: 'Routers' } })
  const { id } = await payload.create({ ...access, data: { name: 'Switches' } })
  const error = { name: 'ValidationError', data: { errors: [{ path: 'name' }] } }
  for (const name of ['', ' \t\n ', 'Routers']) {
    await expect(payload.create({ ...access, data: { name } })).rejects.toMatchObject(error)
    await expect(payload.update({ ...access, id, data: { name } })).rejects.toMatchObject(error)
  }
})

it('denies all profile operations to regular users and anonymous callers', async () => {
  const { id } = await payload.create({
    ...options,
    user: admin,
    data: { name: 'Private', measurements: [uptime] },
  })
  for (const user of [regular, null]) {
    const access = { ...options, user }
    const data = { name: 'Forbidden', measurements: [traffic] }
    const denied = { status: 403 }
    await expect(payload.create({ ...access, data })).rejects.toMatchObject(denied)
    await expect(payload.find(access)).rejects.toMatchObject(denied)
    await expect(payload.findByID({ ...access, id })).rejects.toMatchObject(denied)
    await expect(payload.update({ ...access, id, data })).rejects.toMatchObject(denied)
    await expect(payload.delete({ ...access, id })).rejects.toMatchObject(denied)
  }
})

it('shares profiles across devices independently of monitoring and credentials', async () => {
  const profiles = { ...options, user: admin }
  const power = await payload.create({
    ...profiles,
    data: { name: 'CyberPower PDU', measurements: [uptime] },
  })
  const health = await payload.create({ ...profiles, data: { name: 'System Health' } })
  const before = await payload.findByID({ ...profiles, id: power.id })
  const devices = { ...profiles, collection: 'devices' } as const
  const first = await payload.create({ ...devices, data: { name: 'PDU', host: '192.0.2.1' } })
  const device = { ...devices, id: first.id }
  expect((await payload.findByID(device)).monitoringProfiles).toEqual([])

  await payload.update({ ...device, data: { monitoringProfiles: [power.id] } })
  expect(await payload.findByID(device)).toMatchObject({
    monitoringProfiles: [power.id],
    monitoringEnabled: false,
    snmpCredential: null,
  })
  const both = [power.id, health.id]
  await payload.update({ ...device, data: { monitoringProfiles: both, monitoringEnabled: true } })
  expect(await payload.findByID(device)).toMatchObject({
    monitoringProfiles: both,
    monitoringEnabled: true,
  })
  await payload.update({ ...device, data: { monitoringEnabled: false } })
  expect((await payload.findByID(device)).monitoringProfiles).toEqual(both)

  const second = await payload.create({
    ...devices,
    data: { name: 'Switch', host: '192.0.2.2', monitoringProfiles: [health.id] },
  })
  await payload.update({ ...device, data: { monitoringProfiles: [health.id] } })
  expect((await payload.findByID(device)).monitoringProfiles).toEqual([health.id])
  await payload.update({ ...device, data: { monitoringProfiles: [], monitoringEnabled: true } })
  expect(await payload.findByID(device)).toMatchObject({
    monitoringProfiles: [],
    monitoringEnabled: true,
  })
  expect((await payload.findByID({ ...devices, id: second.id })).monitoringProfiles).toEqual([
    health.id,
  ])
  expect(await payload.findByID({ ...profiles, id: power.id })).toEqual(before)
})

it('lists assigned devices by name across monitoring states and follows device edits', async () => {
  const profiles = { ...options, user: admin }
  const shared = await payload.create({ ...profiles, data: { name: 'Network health' } })
  const other = await payload.create({ ...profiles, data: { name: 'Router health' } })
  const profile = { ...profiles, id: shared.id, depth: 2 }
  expect((await payload.findByID(profile)).assignedDevices?.docs).toEqual([])

  const devices = { ...profiles, collection: 'devices' } as const
  const router = await payload.create({
    ...devices,
    data: { name: 'Router', host: '192.0.2.4', monitoringProfiles: [shared.id, other.id] },
  })
  const bridge = await payload.create({
    ...devices,
    data: {
      name: 'Bridge',
      host: '192.0.2.5',
      monitoringEnabled: true,
      monitoringProfiles: [shared.id],
    },
  })
  expect((await payload.findByID(profile)).assignedDevices?.docs).toEqual([bridge.id, router.id])
  const page = await payload.findByID({
    ...profile,
    joins: { assignedDevices: { limit: 1 } },
  })
  expect(page.assignedDevices).toMatchObject({ docs: [bridge.id], hasNextPage: true })
  await expect(payload.findByID({ ...profile, user: regular })).rejects.toMatchObject({
    status: 403,
  })

  await payload.update({ ...devices, id: router.id, data: { monitoringProfiles: [other.id] } })
  expect((await payload.findByID(profile)).assignedDevices?.docs).toEqual([bridge.id])
  const remaining = await payload.findByID({ ...profiles, id: other.id })
  expect(remaining.assignedDevices?.docs).toEqual([router.id])
})

it('rejects duplicate assignments and hides assignments from non-administrators', async () => {
  const profile = await payload.create({ ...options, user: admin, data: { name: 'Restricted' } })
  const devices = { collection: 'devices', user: admin, overrideAccess: false } as const
  const data = { name: 'Router', host: '192.0.2.3', monitoringProfiles: [profile.id] }
  const { id } = await payload.create({ ...devices, data })
  const duplicate = { monitoringProfiles: [profile.id, profile.id] }
  await expect(payload.update({ ...devices, id, data: duplicate })).rejects.toMatchObject({
    name: 'ValidationError',
    data: { errors: [{ path: 'monitoringProfiles' }] },
  })
  for (const user of [regular, null]) {
    const access = { ...devices, user }
    await expect(payload.create({ ...access, data })).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.update({ ...access, id, data: { monitoringProfiles: [] } }),
    ).rejects.toMatchObject({ status: 403 })
  }
  for (const depth of [0, 2]) {
    const visible = await payload.findByID({ ...devices, id, user: regular, depth })
    expect(visible).not.toHaveProperty('monitoringProfiles')
  }
  expect((await payload.findByID({ ...devices, id })).monitoringProfiles).toEqual([profile.id])
})

it('searches names and descriptions with native filtering, sorting and pagination', async () => {
  const access = { ...options, user: admin }
  for (const data of [
    { name: 'Wireless', description: 'Branch offices' },
    { name: 'Branch switches' },
    { name: 'Servers', notes: 'Branch' },
    { name: 'Branch routers' },
  ]) {
    await payload.create({ ...access, data })
  }
  const where = mergeListSearchAndWhere({
    collectionConfig: payload.collections[collection].config,
    search: 'Branch',
    where: { name: { not_equals: 'Branch routers' } },
  })
  const query = { ...access, where, sort: 'name', limit: 1 }
  const first = await payload.find(query)
  expect(first.totalDocs).toBe(2)
  expect(first.docs[0].name).toBe('Branch switches')
  const second = await payload.find({ ...query, page: 2 })
  expect(second.docs[0].name).toBe('Wireless')
})

it('persists GET and WALK rows, edits, additions, order and removals', async () => {
  const profile = await payload.create({
    ...options,
    user: admin,
    data: { name: 'Interfaces', measurements: [uptime, traffic] },
  })
  expect(profile.measurements).toMatchObject([{ ...uptime, enabled: true }, traffic])
  const [first, second] = profile.measurements!
  const instance = { ...uptime, name: 'Port 7', metricName: 'port7', oid: traffic.oid + '.7' }
  const document = { ...options, user: admin, id: profile.id }
  const measurements = [
    { ...second, enabled: true },
    { ...first, description: 'Time since restart', enabled: false },
    instance,
  ]
  await payload.update({ ...document, data: { measurements } })
  const saved = await payload.findByID(document)
  expect(saved.measurements).toMatchObject(measurements)
  await payload.update({ ...document, data: { measurements: saved.measurements!.slice(1) } })
  expect((await payload.findByID(document)).measurements).toMatchObject(measurements.slice(1))
  await payload.update({ ...document, data: { measurements: [] } })
  expect((await payload.findByID(document)).measurements).toEqual([])
})

it('stores all four types in a dedicated column for either operation', async () => {
  const types = ['gauge', 'counter', 'DisplayString', 'OctetString'] as const
  const measurements = [uptime, traffic].flatMap((row) =>
    types.map((metricType) => ({
      ...row,
      metricType,
      metricName: row.metricName + '_' + metricType,
    })),
  )
  const access = { ...options, user: admin }
  const { id } = await payload.create({ ...access, data: { name: 'Metric types', measurements } })
  const saved = await payload.findByID({ ...access, id })
  expect(saved.measurements).toMatchObject(measurements)
  const { rows } = await payload.db.drizzle.$client.execute({
    sql: 'SELECT metric_type, mib_metadata FROM monitoring_profiles_measurements WHERE _parent_id = ? ORDER BY _order',
    args: [id],
  })
  expect(rows).toEqual(
    measurements.map(({ metricType }) => ({ metric_type: metricType, mib_metadata: null })),
  )
})

it('stores conversion settings in dedicated columns and resets hidden values on type changes', async () => {
  const access = { ...options, user: admin }
  const gauge = { ...uptime, multiplier: -0.125, offset: 2.5, unit: '°C' }
  const { id, measurements } = await payload.create({
    ...access,
    data: { name: 'Conversions', measurements: [gauge, traffic] },
  })
  const { rows } = await payload.db.drizzle.$client.execute({
    sql: 'SELECT multiplier, offset, unit FROM monitoring_profiles_measurements WHERE _parent_id = ? ORDER BY _order',
    args: [id],
  })
  expect(rows).toEqual([
    { multiplier: -0.125, offset: 2.5, unit: '°C' },
    { multiplier: 1, offset: 0, unit: null },
  ])
  const [first] = measurements!
  const document = { ...access, id }
  const counter = {
    ...first,
    offset: Infinity,
    metricType: 'counter' as const,
    multiplier: 0.001,
    unit: 'bytes',
  }
  await payload.update({ ...document, data: { measurements: [counter] } })
  expect((await payload.findByID(document)).measurements).toEqual([{ ...counter, offset: 0 }])
  for (const metricType of ['DisplayString', 'OctetString'] as const) {
    const row = { ...first, metricType, multiplier: 0, offset: Infinity }
    await payload.update({ ...document, data: { measurements: [row] } })
    expect((await payload.findByID(document)).measurements).toEqual([
      { ...row, multiplier: 1, offset: 0, unit: null },
    ])
  }
})

it('allows metric name reuse across profiles but rejects duplicates even on disabled rows', async () => {
  const access = { ...options, user: admin }
  const data = { name: 'Primary', measurements: [uptime] }
  const { id } = await payload.create({ ...access, data })
  await payload.create({ ...access, data: { ...data, name: 'Secondary' } })
  const measurements = [uptime, { ...traffic, metricName: uptime.metricName }]
  const error = { name: 'ValidationError', data: { errors: [{ path: 'measurements' }] } }
  await expect(
    payload.create({ ...access, data: { name: 'Duplicate', measurements } }),
  ).rejects.toMatchObject(error)
  await expect(payload.update({ ...access, id, data: { measurements } })).rejects.toMatchObject(
    error,
  )
})

it.each([
  ['name', ''],
  ['name', ' \t '],
  ['metricName', ''],
  ['metricName', '1volts'],
  ['metricName', 'input voltage'],
  ['metricName', 'input-volts'],
  ['metricName', 'input:volts'],
  ['metricName', 'vølts'],
  ['oid', ''],
  ['oid', 'sysUpTime.0'],
  ['oid', '1..3'],
  ['oid', '1.40.1'],
  ['oid', '1.3.4294967296'],
  ['operation', ''],
  ['operation', 'set'],
  ['metricType', ''],
  ['metricType', 'Counter'],
  ['metricType', 'string'],
  ['multiplier', 0],
  ['multiplier', '1e999'],
  ['multiplier', Infinity],
  ['multiplier', NaN],
  ['offset', 'invalid'],
  ['offset', -Infinity],
  ['offset', NaN],
])('rejects invalid measurement %s %s', async (field, value) => {
  const measurements = [{ ...uptime, [field]: value }]
  await expect(
    payload.create({ ...options, user: admin, data: { name: randomUUID(), measurements } }),
  ).rejects.toMatchObject({
    name: 'ValidationError',
    data: { errors: [{ path: 'measurements.0.' + field }] },
  })
})

it('defaults to enabled GET and gauge over REST and rejects incomplete rows', async () => {
  const { token } = await payload.login({
    collection: 'users',
    data: { email: admin.email, password },
  })
  const create = (measurement: object) =>
    handleEndpoints({
      config: payload.config,
      payloadInstanceCacheKey: key,
      request: new Request('http://localhost/api/monitoring-profiles', {
        method: 'POST',
        headers: { Authorization: 'JWT ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: randomUUID(), measurements: [measurement] }),
      }),
    })
  const { name, metricName, oid } = uptime
  const response = await create({ name, metricName, oid })
  expect(response.status).toBe(201)
  expect((await response.json()).doc.measurements).toMatchObject([
    { ...uptime, enabled: true, multiplier: 1, offset: 0, unit: null },
  ])
  const custom = await create({ name, metricName, oid, multiplier: -2, offset: 1.5, unit: '%' })
  expect((await custom.json()).doc.measurements).toMatchObject([
    { metricType: 'gauge', multiplier: -2, offset: 1.5, unit: '%' },
  ])
  const invalid = await create({})
  expect(invalid.status).toBe(400)
  expect((await invalid.json()).errors[0].data.errors).toEqual(
    expect.arrayContaining(
      ['name', 'metricName', 'oid'].map((field) =>
        expect.objectContaining({ path: 'measurements.0.' + field }),
      ),
    ),
  )
})

it('stores imported metadata alongside manual rows and checks names across both', async () => {
  const imported = measurementFromDefinition({
    module: 'EXAMPLE-MIB',
    name: 'portState',
    kind: 'column',
    access: 'read-only',
    oid: '1.3.6.1.4.1.42.1.1.3',
    enumeration: { '0': 'idle', '1': 'active' },
  })!
  const access = { ...options, user: admin }
  const { id } = await payload.create({
    ...access,
    data: { name: 'Mixed profile', measurements: [imported, uptime] },
  })
  const { measurements } = await payload.findByID({ ...access, id })
  expect(measurements).toMatchObject([imported, uptime])
  expect(measurements![0].mibMetadata).toStrictEqual(imported.mibMetadata)
  expect(measurements![1].mibMetadata ?? null).toBeNull()
  const duplicate = { ...uptime, metricName: imported.metricName }
  await expect(
    payload.update({ ...access, id, data: { measurements: [imported, duplicate] } }),
  ).rejects.toMatchObject({
    name: 'ValidationError',
    data: { errors: [{ path: 'measurements' }] },
  })

  const edited = {
    ...imported,
    metricName: 'port_state_backup',
    metricType: 'DisplayString' as const,
  }
  await payload.update({ ...access, id, data: { measurements: [...measurements!, edited] } })
  const reopened = await payload.findByID({ ...access, id })
  expect(reopened.measurements).toMatchObject([...measurements!, edited])
  const rows = reopened.measurements!.map((row) => ({ ...row, name: row.name + ' updated' }))
  await payload.update({ ...access, id, data: { measurements: rows } })
  expect((await payload.findByID({ ...access, id })).measurements).toEqual(rows)
})

async function login(user: User) {
  return (await payload.login({ collection: 'users', data: { email: user.email, password } })).token
}

function append(id: string, measurement: object, token?: string) {
  return handleEndpoints({
    config: payload.config,
    payloadInstanceCacheKey: key,
    request: new Request('http://localhost/api/monitoring-profiles/' + id + '/measurements', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'JWT ' + token }),
      },
      body: JSON.stringify(measurement),
    }),
  })
}

it('appends one reviewed row to the latest profile and keeps all other fields and row IDs', async () => {
  const token = await login(admin)
  const data = { name: 'Power', notes: 'Private', description: 'Rack' }
  const { id } = await payload.create({ ...options, user: admin, data })
  const document = { ...options, user: admin, id }
  const first = {
    ...uptime,
    multiplier: 0.01,
    offset: -0.5,
    unit: 's',
    mibMetadata: { module: 'SYSTEM', name: 'sysUpTime' },
  }
  const response = await append(id, first, token)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ name: data.name })
  const saved = await payload.findByID(document)
  expect(saved.measurements).toMatchObject([first])
  const concurrent = await payload.update({
    ...document,
    data: { notes: 'New notes', measurements: [traffic, ...saved.measurements!] },
  })
  const reviewed = {
    ...traffic,
    name: 'Phase voltage',
    metricType: 'OctetString',
    metricName: 'phase_voltage',
    description: 'Phase A',
    mibMetadata: { kind: 'column', enumeration: { '0': 'off' } },
  }
  expect(
    (await append(id, { ...reviewed, id: saved.measurements![0].id, notes: 'Ignored' }, token))
      .status,
  ).toBe(200)
  const after = await payload.findByID(document)
  expect(after).toMatchObject({
    ...data,
    notes: 'New notes',
    createdBy: saved.createdBy,
    measurements: [...concurrent.measurements!, reviewed],
  })
  expect(after.measurements![2].id).not.toBe(saved.measurements![0].id)
  const invalid = await append(id, { ...reviewed, metricName: 'other', metricType: 'wrong' }, token)
  expect(invalid.status).toBe(400)
  const negative = await append(id, { ...traffic, metricName: 'extra', multiplier: -0.1 }, token)
  expect(negative.status).toBe(400)
  expect((await negative.json()).errors[0].data.errors[0].message).toContain('positive')
  const duplicate = await append(id, reviewed, token)
  expect(duplicate.status).toBe(400)
  expect((await duplicate.json()).errors[0].data.errors[0].message).toContain('already used')
  expect((await append(id, { ...traffic, metricName: 'another', oid: 'bad' }, token)).status).toBe(
    400,
  )
  expect(await payload.findByID(document)).toEqual(after)
})

it('denies anonymous and non-admin appends and refuses missing profiles', async () => {
  const original = await payload.create({ ...options, user: admin, data: { name: 'Protected' } })
  expect((await append(original.id, uptime)).status).toBe(403)
  expect((await append(original.id, uptime, await login(regular))).status).toBe(403)
  expect((await append(randomUUID(), uptime, await login(admin))).status).toBe(404)
  expect(
    (await payload.findByID({ ...options, user: admin, id: original.id })).measurements,
  ).toEqual([])
})

it('prevents overlapping requests from silently replacing a measurement', async () => {
  const token = await login(admin)
  const { id } = await payload.create({ ...options, user: admin, data: { name: 'Concurrent' } })

  // Start the competing append after the read but before the first update writes.
  const hooks = payload.collections[collection].config.hooks.beforeChange
  let competing: Response | undefined
  hooks.push(async ({ data }) => {
    hooks.pop()
    competing = await append(id, traffic, token)
    return data
  })
  expect((await append(id, uptime, token)).status).toBe(200)
  expect(competing?.status).toBe(409)
  expect((await append(id, traffic, token)).status).toBe(200)
  const saved = await payload.findByID({ ...options, id, user: admin })
  expect(saved.measurements).toMatchObject([uptime, traffic])
})

it('searches existing profiles by name and pages only IDs and names', async () => {
  const token = await login(admin)
  for (let i = 0; i < 11; i++) {
    await payload.create({
      ...options,
      user: admin,
      data: { name: 'Site ' + String(i).padStart(2, '0'), measurements: [uptime] },
    })
  }
  await payload.create({ ...options, user: admin, data: { name: 'Other', description: 'Site' } })
  async function page(number: number) {
    const response = await handleEndpoints({
      config: payload.config,
      payloadInstanceCacheKey: key,
      request: new Request('http://localhost' + profileOptionsURL('site', number), {
        headers: { Authorization: 'JWT ' + token },
      }),
    })
    return response.json()
  }
  const first = await page(1)
  expect(first.docs).toHaveLength(10)
  expect(first.nextPage).toBe(2)
  expect(first.docs[0]).toEqual({ name: 'Site 00', id: expect.any(String) })
  expect((await page(2)).docs).toEqual([{ name: 'Site 10', id: expect.any(String) }])
})

it('respects active Payload document locks', async () => {
  const profile = await payload.create({ ...options, user: admin, data: { name: 'Being edited' } })
  await payload.create({
    collection: 'payload-locked-documents',
    user: admin,
    data: {
      document: { relationTo: collection, value: profile.id },
      user: { relationTo: 'users', value: regular.id },
    },
  })
  expect((await append(profile.id, uptime, await login(admin))).status).toBe(423)
  expect(
    (await payload.findByID({ ...options, user: admin, id: profile.id })).measurements,
  ).toEqual([])
})
