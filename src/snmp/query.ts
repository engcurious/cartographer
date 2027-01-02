import type { Endpoint, PayloadRequest } from 'payload'

import { readLibraryMIB } from '../mib/browse'
import {
  snmpGet,
  snmpWalk,
  validOid,
  type SnmpGetOptions,
  type SnmpResult,
  type SnmpWalkResult,
} from './client'
import { savedDocumentID, snmpFailure, snmpStatus } from './connectivity'
import { getDeviceSNMPCredentials } from './credentials'
import { allowAddress } from './destination'
import { queryOperation } from './oids'
import { snmpText } from './systemInfo'

type Operation = 'get' | 'walk'
const status = { ...snmpStatus, 'invalid-request': 400 }

export function validQuery(oid: string, operation: string) {
  return validOid(oid) && (operation === 'get' || operation === 'walk')
}

function jsonReading({ value, ...reading }: SnmpResult) {
  if (!Buffer.isBuffer(value)) return { ...reading, value }
  const text = snmpText(value)
  if (text !== null && !/(?![\t\r\n])\p{Cc}/u.test(text)) return { ...reading, value: text }
  return { ...reading, value: value.toString('base64'), encoding: 'base64' as const }
}

type Readings = {
  operation: Operation
  elapsedMs: number
  results: ReturnType<typeof jsonReading>[]
  truncated: boolean
}

type DeviceQueryResult =
  | ({ success: true } & Readings)
  | ({ success: false; error: 'oid' } & Readings)
  | { success: false; error: keyof typeof status }

export async function readOID(
  device: Pick<SnmpGetOptions, 'host' | 'credentials'>,
  oid: string,
  operation: Operation,
): Promise<Readings> {
  const options = { ...device, allowAddress }
  const start = performance.now()
  const response: SnmpWalkResult =
    operation === 'get'
      ? { results: await snmpGet({ ...options, oids: [oid] }), truncated: false }
      : await snmpWalk({ ...options, oid })
  const elapsedMs = Math.round(performance.now() - start)
  return {
    operation,
    elapsedMs,
    results: response.results.map(jsonReading),
    truncated: response.truncated,
  }
}

/** Supply the exact instance for GET or the subtree root for WALK. */
export async function queryDeviceOID(
  req: PayloadRequest,
  deviceId: string,
  oid: string,
  operation: Operation,
): Promise<DeviceQueryResult> {
  if (!validQuery(oid, operation)) {
    return { success: false, error: 'invalid-request' }
  }
  try {
    const device = await getDeviceSNMPCredentials(req, deviceId, { includeHost: true })
    const readings = await readOID(device, oid, operation)
    const { results } = readings
    if (results.length && results.every((result) => result.error)) {
      return { success: false, error: 'oid', ...readings }
    }
    return { success: true, ...readings }
  } catch (error) {
    return { success: false, error: snmpFailure(error) }
  }
}

export type QueryResult = DeviceQueryResult | { success: false; error: 'mib' }

export const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const headers = { 'Cache-Control': 'private, no-store' }

export const queryOIDEndpoint: Endpoint = {
  method: 'post',
  path: '/:id/query-oid',
  handler: async (req) => {
    const id = savedDocumentID(req, 'json')
    if (typeof id !== 'string') {
      id.headers.set('Cache-Control', headers['Cache-Control'])
      return id
    }
    const invalid = () =>
      Response.json({ success: false, error: 'invalid-request' }, { status: 400, headers })
    const body = await req.json?.().catch(() => null)
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 4) return invalid()
    const { mibId, objectName, oid, operation } = body
    if (
      !uuid.test(id) ||
      typeof mibId !== 'string' ||
      !uuid.test(mibId) ||
      typeof objectName !== 'string' ||
      !objectName.trim() ||
      !validQuery(oid, operation)
    ) {
      return invalid()
    }

    const mib = await readLibraryMIB(req, mibId)
    if (mib instanceof Response) {
      return Response.json({ success: false, error: 'mib' }, { status: mib.status, headers })
    }
    const definition = mib.module.definitions.find((d) => d.name === objectName && d.oid === oid)
    if (!definition || queryOperation(definition) !== operation) return invalid()

    const target = operation === 'get' ? oid + '.0' : oid
    const result = await queryDeviceOID(req, id, target, operation)
    return Response.json(result, { status: result.success ? 200 : status[result.error], headers })
  },
}
