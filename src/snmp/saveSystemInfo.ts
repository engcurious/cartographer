import { createPayloadRequest, type Endpoint, type PayloadRequest } from 'payload'
import { extractID } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'
import type { Device } from '../payload-types'
import { savedDocumentID, snmpFailure, snmpStatus } from './connectivity'
import { getDeviceSystemInfo, type DeviceSystemInfo } from './systemInfo'

const saveToken = Symbol('systemInfoSave')

export function isSystemInfoSave(req: PayloadRequest) {
  return req.context.systemInfoSave === saveToken
}

const status = { ...snmpStatus, unavailable: 409, retrieval: 502, persistence: 500 }

type Result =
  | { success: true; systemInfo: DeviceSystemInfo & { retrievedAt: string }; updatedAt: string }
  | { success: false; error: keyof typeof status }

export async function saveDeviceSystemInfo(
  req: PayloadRequest,
  deviceId: Device['id'],
): Promise<Result> {
  if (typeof window !== 'undefined' || !isAdminUser({ req })) {
    return { success: false, error: 'denied' }
  }

  try {
    // Keep the acting user, but isolate the write context and transaction from the original save.
    const { payload, user } = req
    const local = await createPayloadRequest({ payload, user })
    const device = await payload.findByID({
      collection: 'devices',
      id: deviceId,
      req: local,
      overrideAccess: false,
      disableErrors: true,
      depth: 0,
      select: { host: true, snmpCredential: true, updatedAt: true },
    })
    const assigned = device?.snmpCredential
    if (!device) return { success: false, error: 'unavailable' }
    if (!assigned) return { success: false, error: 'missing-credentials' }

    let info: DeviceSystemInfo
    try {
      info = await getDeviceSystemInfo(local, deviceId)
    } catch (error) {
      const reason = snmpFailure(error)
      return { success: false, error: reason === 'network' ? 'retrieval' : reason }
    }
    const systemInfo = { ...info, retrievedAt: new Date().toISOString() }

    // Only update the device revision that was current before the network request.
    const { docs, errors } = await payload.update({
      collection: 'devices',
      where: {
        id: { equals: deviceId },
        host: { equals: device.host },
        snmpCredential: { equals: extractID(assigned) },
        updatedAt: { equals: device.updatedAt },
      },
      data: { systemInfo },
      req: local,
      overrideAccess: false,
      context: { systemInfoSave: saveToken },
      depth: 0,
      select: { updatedAt: true },
    })
    if (errors.length) return { success: false, error: 'persistence' }
    if (!docs.length) return { success: false, error: 'unavailable' }
    return { success: true, systemInfo, updatedAt: docs[0].updatedAt }
  } catch {
    return { success: false, error: 'persistence' }
  }
}

export const refreshSystemInfoEndpoint: Endpoint = {
  method: 'post',
  path: '/:id/refresh-system-info',
  handler: async (req) => {
    const id = savedDocumentID(req)
    if (typeof id !== 'string') return id
    const result = await saveDeviceSystemInfo(req, id)
    return Response.json(result, { status: result.success ? 200 : status[result.error] })
  },
}
