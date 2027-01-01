import { isUtf8 } from 'node:buffer'
import type { PayloadRequest } from 'payload'

import type { Device } from '../payload-types'
import { snmpGet, type SnmpResult, validOid } from './client'
import { getDeviceSNMPCredentials } from './credentials'
import { allowAddress } from './destination'
import { systemOids } from './oids'

export type DeviceSystemInfo = {
  sysDescr: string | null
  sysObjectID: string | null
  sysUpTime: number | null
  sysContact: string | null
  sysName: string | null
  sysLocation: string | null
}

export function snmpText(value: SnmpResult['value']): string | null {
  if (typeof value === 'string') return value
  return Buffer.isBuffer(value) && isUtf8(value) ? value.toString('utf8') : null
}

export async function getDeviceSystemInfo(
  req: PayloadRequest,
  deviceId: Device['id'],
): Promise<DeviceSystemInfo> {
  const { host, credentials } = await getDeviceSNMPCredentials(req, deviceId, { includeHost: true })
  const readings = await snmpGet({
    host,
    credentials,
    oids: Object.values(systemOids).map(({ oid }) => oid),
    allowAddress,
  })
  const byOid = new Map(readings.map((reading) => [reading.oid, reading]))

  function read(key: keyof typeof systemOids) {
    const { oid, type } = systemOids[key]
    const reading = byOid.get(oid)
    return reading?.type === type && !reading.error ? reading.value : null
  }

  const objectID = read('sysObjectID')
  const ticks = read('sysUpTime')
  const info: DeviceSystemInfo = {
    sysDescr: snmpText(read('sysDescr')),
    sysObjectID: typeof objectID === 'string' && validOid(objectID) ? objectID : null,
    sysUpTime:
      typeof ticks === 'number' && Number.isInteger(ticks) && ticks >= 0 && ticks <= 0xffffffff
        ? ticks
        : null,
    sysContact: snmpText(read('sysContact')),
    sysName: snmpText(read('sysName')),
    sysLocation: snmpText(read('sysLocation')),
  }
  if (Object.values(info).every((value) => value === null)) {
    throw new Error('No valid SNMP system information returned')
  }
  return info
}
