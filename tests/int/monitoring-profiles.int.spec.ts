// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { mergeListSearchAndWhere } from 'payload/shared'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const collection = 'monitoring-profiles'
const options = { collection, overrideAccess: false, depth: 0 } as const
let payload: Payload
let admin: User
let regular: User

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', ':memory:')
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config, key: 'monitoring-profiles-test' })
  function createUser(role: 'admin' | 'user') {
    return payload.create({
      collection: 'users',
      overrideAccess: true,
      data: { email: role + '@example.test', fullName: role, password: randomUUID(), role },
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
  const { id } = await payload.create({ ...options, user: admin, data: { name: 'Private' } })
  for (const user of [regular, null]) {
    const access = { ...options, user }
    const data = { name: 'Forbidden' }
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
