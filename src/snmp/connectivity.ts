import { BlockList, isIP } from 'node:net'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { snmpGet } from './client'
import { getDeviceSNMPCredentials } from './credentials'

const sysUpTime = '1.3.6.1.2.1.1.3.0'

// Use separate lists so IPv4-mapped IPv6 addresses cannot match IPv4 subnets.
const privateIPv4 = new BlockList()
privateIPv4.addSubnet('10.0.0.0', 8)
privateIPv4.addSubnet('172.16.0.0', 12)
privateIPv4.addSubnet('192.168.0.0', 16)
const privateIPv6 = new BlockList()
privateIPv6.addSubnet('fc00::', 7, 'ipv6')

function allowAddress(address: string) {
  return isIP(address) === 6 ? privateIPv6.check(address, 'ipv6') : privateIPv4.check(address)
}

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
      oids: [sysUpTime],
      allowAddress,
    })
    const elapsedMs = Math.round(performance.now() - start)
    if (
      reading?.oid !== sysUpTime ||
      reading.error ||
      reading.type !== 'TimeTicks' ||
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
