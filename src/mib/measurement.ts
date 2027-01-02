import type { MonitoringProfile } from '../payload-types'
import type { SnmpResult } from '../snmp/client'
import { queryOperation } from '../snmp/oids'
import type { QueryResult } from '../snmp/query'
import type { MIBDefinition } from './types'

export const metricNamePattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/

export const operationOptions = [
  { label: 'GET', value: 'get' },
  { label: 'WALK', value: 'walk' },
]

type Measurement = NonNullable<MonitoringProfile['measurements']>[number]

export const metricTypeOptions = [
  { label: 'Gauge', value: 'gauge' },
  { label: 'Counter', value: 'counter' },
  { label: 'DisplayString', value: 'DisplayString' },
  { label: 'OctetString', value: 'OctetString' },
]

export function isNumericMetric(metricType: Measurement['metricType']) {
  return metricType === 'gauge' || metricType === 'counter'
}

type ConversionSettings = Pick<Measurement, 'metricType' | 'multiplier' | 'offset' | 'unit'>
type Reading = SnmpResult | Extract<QueryResult, { success: true }>['results'][number]

function scaleValue(
  { metricType, multiplier, offset }: ConversionSettings,
  { type, value }: Reading,
) {
  const scale = multiplier ?? 1
  const shift = metricType === 'gauge' ? (offset ?? 0) : 0
  if (!Number.isFinite(scale) || scale === 0 || !Number.isFinite(shift)) return null
  if (metricType === 'counter' && scale < 0) return null

  if (type === 'Counter64') {
    if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value)) return null
    const counter = BigInt(value)
    if (counter > 0xffff_ffff_ffff_ffffn) return null

    // Keep large integer results exact and JSON-safe. Never approximate a large input for scaling.
    if (Number.isSafeInteger(scale) && Number.isSafeInteger(shift)) {
      const exact = counter * BigInt(scale) + BigInt(shift)
      return Number.isSafeInteger(Number(exact)) ? Number(exact) : exact.toString()
    }
    value = Number(counter)
    if (!Number.isSafeInteger(value)) return null
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const result = value * scale + shift
  if (type === 'Counter64' && Math.abs(result) > Number.MAX_SAFE_INTEGER) return null
  return Number.isFinite(result) ? result : null
}

/** Convert a GET or one WALK instance. A null convertedValue leaves the original reading available. */
export function convertMeasurementValue(settings: ConversionSettings, reading: Reading) {
  const { value: rawValue, ...details } = reading
  const numeric = isNumericMetric(settings.metricType)
  const unit = numeric ? (settings.unit ?? null) : null
  let convertedValue: SnmpResult['value'] = null
  if (!reading.error && rawValue != null) {
    if (!numeric) convertedValue = rawValue
    else if (!('encoding' in reading)) convertedValue = scaleValue(settings, reading)
  }
  return { ...details, rawValue, convertedValue, unit }
}

const metricTypes = new Map<string, Measurement['metricType']>([
  ['INTEGER', 'gauge'],
  ['Integer', 'gauge'],
  ['Integer32', 'gauge'],
  ['Gauge', 'gauge'],
  ['Gauge32', 'gauge'],
  ['Unsigned32', 'gauge'],
  ['TimeTicks', 'gauge'],
  ['Counter', 'counter'],
  ['Counter32', 'counter'],
  ['Counter64', 'counter'],
  ['DisplayString', 'DisplayString'],
  ['OCTET STRING', 'OctetString'],
  ['OctetString', 'OctetString'],
])

export function metricTypeFromDefinition({
  syntax,
  baseType,
}: Pick<MIBDefinition, 'syntax' | 'baseType'>) {
  return metricTypes.get(syntax ?? '') ?? metricTypes.get(baseType ?? '') ?? 'gauge'
}

export function measurementFromDefinition(definition: MIBDefinition) {
  const { name, oid, kind, description } = definition
  const operation = queryOperation(definition)
  if (!operation || !oid || !name?.trim()) return

  const metricName = name
    // Keep a single leading letter with its acronym, as in ePDU.
    .replace(/^[a-z](?=[A-Z]{2})/, (letter) => letter.toUpperCase())
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .replace(/^\d/, '_$&')
    .toLowerCase()
  if (!metricNamePattern.test(metricName)) return

  const mibMetadata: MIBDefinition = { module: definition.module, name, oid, kind }
  for (const key of [
    'syntax',
    'baseType',
    'textualConvention',
    'units',
    'displayHint',
    'augments',
  ] as const) {
    if (definition[key] !== undefined) mibMetadata[key] = definition[key]
  }
  if (definition.enumeration) mibMetadata.enumeration = { ...definition.enumeration }
  if (definition.indexes) mibMetadata.indexes = definition.indexes.map((index) => ({ ...index }))

  return {
    name,
    metricName,
    oid: operation === 'get' ? oid + '.0' : oid,
    operation,
    metricType: metricTypeFromDefinition(definition),
    multiplier: 1,
    offset: 0,
    unit: definition.units ?? null,
    ...(description && { description }),
    enabled: true,
    mibMetadata,
  } satisfies Measurement
}
