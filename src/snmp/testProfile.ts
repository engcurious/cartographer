import type { Endpoint } from 'payload'

import { convertMeasurementValue } from '../mib/measurement'
import { savedDocumentID, snmpFailure, snmpStatus } from './connectivity'
import { getDeviceSNMPCredentials } from './credentials'
import { readOID, uuid, validQuery } from './query'

const headers = { 'Cache-Control': 'private, no-store' }
const status = { ...snmpStatus, 'invalid-request': 400, 'missing-profile': 404 }

function failure(error: keyof typeof status) {
  return Response.json({ success: false, error }, { status: status[error], headers })
}

const messages = {
  timeout: 'The SNMP request timed out.',
  authentication: 'SNMP authentication or privacy check failed.',
  denied: 'SNMP access denied.',
  oid: 'The OID is unsupported or unavailable.',
  network: 'SNMP network or session failure.',
  destination: 'The destination is outside the allowed SNMP networks.',
  'empty-walk': 'The WALK returned no instances.',
  limit: 'The response exceeded the WALK size limit.',
}

export const testProfileEndpoint: Endpoint = {
  method: 'post',
  path: '/:id/test',
  handler: async (req) => {
    const id = savedDocumentID(req, 'json')
    if (typeof id !== 'string') {
      id.headers.set('Cache-Control', headers['Cache-Control'])
      return id
    }
    const body = await req.json?.().catch(() => null)
    if (
      !uuid.test(id) ||
      typeof body?.deviceId !== 'string' ||
      !uuid.test(body.deviceId) ||
      Object.keys(body).length !== 1
    ) {
      return failure('invalid-request')
    }

    const start = performance.now()
    const profile = await req.payload.findByID({
      collection: 'monitoring-profiles',
      id,
      req,
      overrideAccess: false,
      disableErrors: true,
      depth: 0,
      select: { measurements: true },
    })
    if (!profile) return failure('missing-profile')

    let device
    try {
      device = await getDeviceSNMPCredentials(req, body.deviceId, { includeHost: true })
    } catch (error) {
      return failure(snmpFailure(error))
    }

    const rows = profile.measurements ?? []
    const summary = { total: rows.length, successful: 0, failed: 0, disabled: 0, elapsedMs: 0 }
    const measurements = []
    for (const row of rows) {
      const { id, name, metricName, oid, operation, metricType } = row
      const measurement = { id, name, metricName, oid, operation, metricType }
      if (row.enabled === false) {
        summary.disabled++
        measurements.push({ ...measurement, status: 'disabled', elapsedMs: 0, results: [] })
        continue
      }

      const started = performance.now()
      let error: keyof typeof messages | undefined
      let results: ReturnType<typeof convertMeasurementValue>[] = []
      let truncated = false
      try {
        if (!validQuery(oid, operation)) {
          error = 'oid'
        } else {
          const response = await readOID(device, oid, operation)
          truncated = response.truncated
          results = response.results.map((reading) => {
            const result = convertMeasurementValue(row, reading)
            if (!result.error && result.rawValue != null && result.convertedValue === null) {
              return { ...result, conversionError: 'The value could not be converted safely.' }
            }
            return result
          })
          if (!results.length) error = truncated ? 'limit' : 'empty-walk'
          else if (results.every((r) => r.error || r.rawValue == null)) error = 'oid'
        }
      } catch (cause) {
        const code = snmpFailure(cause)
        // DNS is checked per session. A later blocked answer must not discard earlier readings.
        if (code === 'destination' && !summary.successful && !summary.failed) return failure(code)
        if (
          code === 'configuration' ||
          code === 'host' ||
          code === 'missing-device' ||
          code === 'missing-credentials'
        ) {
          return failure(code)
        }
        error = code
      }

      if (error) summary.failed++
      else summary.successful++
      measurements.push({
        ...measurement,
        status: error ? 'failed' : 'success',
        elapsedMs: Math.round(performance.now() - started),
        results,
        truncated,
        ...(error && { error, message: messages[error] }),
      })
    }
    summary.elapsedMs = Math.round(performance.now() - start)
    return Response.json({ success: true, summary, measurements }, { headers })
  },
}
