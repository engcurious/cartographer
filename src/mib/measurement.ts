import type { MonitoringProfile } from '../payload-types'
import { queryOperation } from '../snmp/oids'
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
