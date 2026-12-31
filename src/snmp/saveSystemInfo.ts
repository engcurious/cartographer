import { createPayloadRequest, type PayloadRequest } from 'payload'
import { extractID } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'
import type { Device } from '../payload-types'
import { getDeviceSystemInfo, type DeviceSystemInfo } from './systemInfo'

const saveToken = Symbol('systemInfoSave')

export function isSystemInfoSave(req: PayloadRequest) {
  return req.context.systemInfoSave === saveToken
}

type Result =
  | { success: true; systemInfo: DeviceSystemInfo & { retrievedAt: string }; updatedAt: string }
  | { success: false; error: 'denied' | 'unavailable' | 'retrieval' | 'persistence' }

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
    if (!device || !assigned) return { success: false, error: 'unavailable' }

    const info = await getDeviceSystemInfo(local, deviceId).catch(() => null)
    if (!info) return { success: false, error: 'retrieval' }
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
