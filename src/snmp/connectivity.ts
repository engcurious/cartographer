import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { snmpGet } from './client'
import { getDeviceSNMPCredentials } from './credentials'
import { allowAddress } from './destination'
import { systemOids } from './oids'

const status = {
  denied: 403,
  'missing-device': 404,
  'missing-credentials': 400,
  host: 400,
  destination: 403,
  configuration: 422,
  timeout: 504,
  authentication: 502,
  oid: 502,
  network: 502,
}

type Result = { success: true; elapsedMs: number } | { success: false; error: keyof typeof status }

function failure(error: unknown): keyof typeof status {
  if (error instanceof APIError) {
    if (error.status === 403) return 'denied'
    if (error.status === 404 && error.message === 'Device not found') return 'missing-device'
    if (error.status === 400 || error.status === 404) return 'missing-credentials'
    return 'configuration'
  }
  if (!(error instanceof Error)) return 'network'
  switch (error.message) {
    case 'Invalid SNMP host':
      return 'host'
    case 'SNMP destination not allowed':
      return 'destination'
    case 'SNMP request timed out':
      return 'timeout'
    case 'SNMP authentication or privacy check failed':
      return 'authentication'
    case 'SNMP access denied':
      return 'denied'
    case 'SNMP OID not found':
      return 'oid'
    default:
      return /^(Invalid SNMPv3|Unsupported SNMP|SNMPv3 |Invalid SNMP community)/.test(error.message)
        ? 'configuration'
        : 'network'
  }
}

export async function testSNMPConnection(req: PayloadRequest, deviceId: string): Promise<Result> {
  try {
    const { host, credentials } = await getDeviceSNMPCredentials(req, deviceId, {
      includeHost: true,
    })
    const start = performance.now()
    const [reading] = await snmpGet({
      host,
      credentials,
      oids: [systemOids.sysUpTime.oid],
      allowAddress,
    })
    const elapsedMs = Math.round(performance.now() - start)
    if (
      reading?.oid !== systemOids.sysUpTime.oid ||
      reading.error ||
      reading.type !== systemOids.sysUpTime.type ||
      typeof reading.value !== 'number' ||
      !Number.isInteger(reading.value) ||
      reading.value < 0 ||
      reading.value > 0xffffffff
    ) {
      return { success: false, error: 'oid' }
    }
    return { success: true, elapsedMs }
  } catch (error) {
    return { success: false, error: failure(error) }
  }
}

export const testSNMPEndpoint: Endpoint = {
  method: 'post',
  path: '/:id/test-snmp',
  handler: async (req) => {
    if (!isAdminUser({ req }) || req.headers.get('sec-fetch-site') === 'cross-site') {
      return Response.json({ success: false, error: 'denied' }, { status: 403 })
    }
    const id = req.routeParams?.id
    if (
      typeof id !== 'string' ||
      !id ||
      req.searchParams.size ||
      req.headers.has('content-type') ||
      Number(req.headers.get('content-length')) > 0 ||
      req.headers.has('transfer-encoding')
    ) {
      return Response.json({ success: false, error: 'invalid-request' }, { status: 400 })
    }
    const result = await testSNMPConnection(req, id)
    return Response.json(result, { status: result.success ? 200 : status[result.error] })
  },
}
