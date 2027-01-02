// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { getPayload, handleEndpoints, type Payload } from 'payload'
import { mergeListSearchAndWhere } from 'payload/shared'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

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
} as const
const traffic = {
  name: 'Input traffic',
  metricName: '_ifInOctets2',
  oid: '1.3.6.1.2.1.2.2.1.10',
  operation: 'walk',
  enabled: false,
} as const

let payload: Payload
let admin: User
let regular: User

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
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
])('rejects invalid measurement %s %j', async (field, value) => {
  const measurements = [{ ...uptime, [field]: value }]
  await expect(
    payload.create({ ...options, user: admin, data: { name: randomUUID(), measurements } }),
  ).rejects.toMatchObject({
    name: 'ValidationError',
    data: { errors: [{ path: 'measurements.0.' + field }] },
  })
})

it('defaults to enabled GET over REST and rejects incomplete rows', async () => {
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
  expect((await response.json()).doc.measurements).toMatchObject([{ ...uptime, enabled: true }])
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

  const edited = { ...imported, metricName: 'port_state_backup' }
  await payload.update({ ...access, id, data: { measurements: [...measurements!, edited] } })
  const reopened = await payload.findByID({ ...access, id })
  expect(reopened.measurements).toMatchObject([...measurements!, edited])
})
