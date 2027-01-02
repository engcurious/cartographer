import { beginTransaction } from '@payloadcms/drizzle'
import { APIError, commitTransaction, type Endpoint, killTransaction } from 'payload'

import { isAdminUser } from '../access/isAdminUser'

const busy = 'The profile is being updated. Please try again.'
const pending = new Set<string>()

export const appendMeasurement: Endpoint = {
  path: '/:id/measurements',
  method: 'post',
  handler: async (req) => {
    if (!isAdminUser({ req })) throw new APIError('Access denied.', 403)
    const id = req.routeParams?.id
    const row = await req.json?.().catch(() => null)
    if (typeof id !== 'string' || !row || typeof row !== 'object' || Array.isArray(row)) {
      throw new APIError('Expected a monitoring profile ID and one measurement.', 400)
    }
    const measurement = {
      name: row.name,
      metricName: row.metricName,
      oid: row.oid,
      operation: row.operation,
      metricType: row.metricType,
      multiplier: row.multiplier,
      offset: row.offset,
      unit: row.unit,
      description: row.description,
      enabled: row.enabled,
      mibMetadata: row.mibMetadata,
    }
    const options = {
      collection: 'monitoring-profiles',
      id,
      req,
      overrideAccess: false,
      depth: 0,
    } as const

    // Avoid competing for the same SQLite writer on a second submission.
    if (pending.has(id)) throw new APIError(busy, 409)
    pending.add(id)
    // SQLite transactions are off by default. Reserve the writer for this read/append only.
    try {
      const transaction = await beginTransaction.call(req.payload.db)
      if (!transaction) throw new APIError('Could not start a measurement update.')
      req.transactionID = transaction
      const { measurements } = await req.payload.findByID({
        ...options,
        select: { measurements: true },
      })
      const profile = await req.payload.update({
        ...options,
        overrideLock: false,
        data: { measurements: [...(measurements ?? []), measurement] },
        select: { name: true },
      })
      await commitTransaction(req)
      return Response.json({ name: profile.name })
    } catch (error) {
      await killTransaction(req)
      if (error instanceof Error && /SQLITE_BUSY|database is locked/.test(error.message)) {
        throw new APIError(busy, 409)
      }
      throw error
    } finally {
      pending.delete(id)
    }
  },
}
