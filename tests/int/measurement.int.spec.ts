// @vitest-environment node
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  convertMeasurementValue,
  measurementFromDefinition,
  metricTypeFromDefinition,
} from '@/mib/measurement'
import { readMIB } from '@/mib/reader'
import type { MIBDefinition } from '@/mib/types'

const scalar: MIBDefinition = {
  module: 'CPS-MIB',
  name: 'ePDUStatusInputVoltage',
  kind: 'scalar',
  oid: '1.3.6.1.4.1.3808.1.1.3.5.7',
  access: 'read-only',
}

it('appends the scalar instance only to the measurement and omits missing metadata', () => {
  const description = 'The input voltage in 0.1 Volt.'
  const definition = { ...scalar, description, status: 'mandatory', syntax: 'INTEGER' }
  expect(measurementFromDefinition(definition)).toStrictEqual({
    name: scalar.name,
    metricName: 'epdu_status_input_voltage',
    oid: scalar.oid + '.0',
    operation: 'get',
    metricType: 'gauge',
    multiplier: 1,
    offset: 0,
    unit: null,
    description,
    enabled: true,
    mibMetadata: {
      module: scalar.module,
      name: scalar.name,
      oid: scalar.oid,
      kind: 'scalar',
      syntax: 'INTEGER',
    },
  })
})

it('keeps a column OID and copies normalized metadata independently of its source', () => {
  const metadata = {
    module: 'EXAMPLE-MIB',
    name: 'portState',
    oid: '1.3.6.1.4.1.42.1.1.3',
    kind: 'column' as const,
    syntax: 'State',
    baseType: 'INTEGER',
    textualConvention: 'State',
    units: 'states',
    displayHint: 'd',
    enumeration: { '0': 'idle', '1': 'active' },
    indexes: [{ name: 'portIndex', implied: false }],
    augments: 'portEntry',
  }
  const definition = structuredClone({
    ...metadata,
    access: 'read-write',
    parentOid: '1.3.6.1.4.1.42.1.1',
  })
  const original = structuredClone(definition)
  const measurement = measurementFromDefinition(definition)
  expect(definition).toStrictEqual(original)
  expect(measurement).toStrictEqual({
    name: 'portState',
    metricName: 'port_state',
    oid: metadata.oid,
    operation: 'walk',
    metricType: 'gauge',
    multiplier: 1,
    offset: 0,
    unit: 'states',
    enabled: true,
    mibMetadata: metadata,
  })
  expect(measurement?.mibMetadata.enumeration).not.toBe(definition.enumeration)
  expect(measurement?.mibMetadata.indexes?.[0]).not.toBe(definition.indexes[0])
})

it.each([
  ['upsBatteryStatus', 'ups_battery_status'],
  ['ifHCInOctets', 'if_hc_in_octets'],
  ['sysUpTime', 'sys_up_time'],
  ['ePDU2InputVoltage', 'epdu2_input_voltage'],
  ['12V--Input / Phase_3', '_12_v_input_phase_3'],
])('converts %s to a portable metric name', (name, expected) => {
  expect(measurementFromDefinition({ ...scalar, name })?.metricName).toBe(expected)
})

it.each([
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
])('uses %s as syntax first or as a fallback base type', (syntax, expected) => {
  const baseType = expected === 'counter' ? 'INTEGER' : 'Counter32'
  expect(metricTypeFromDefinition({ syntax, baseType })).toBe(expected)
  expect(metricTypeFromDefinition({ syntax: 'CustomType', baseType: syntax })).toBe(expected)
})

it('defaults to gauge without inferring types from names or descriptions', () => {
  const definition = {
    ...scalar,
    name: 'ifCounter64',
    description: 'DisplayString',
    syntax: 'Other',
    baseType: 'Unknown',
  }
  expect(measurementFromDefinition(definition)?.metricType).toBe('gauge')
  expect(metricTypeFromDefinition({})).toBe('gauge')
})

it('skips unsupported, unreadable and invalid definitions', () => {
  const invalid: Partial<MIBDefinition>[] = [
    { kind: 'table' },
    { kind: 'entry' },
    { kind: 'notification' },
    { access: 'not-accessible' },
    { access: 'write-only' },
    { access: undefined },
    { oid: undefined },
    { oid: '1..3' },
    { oid: '2.40.1' },
    { oid: Array(128).fill('1').join('.') },
    { name: '  ' },
    { name: '---' },
  ]
  for (const fields of invalid) {
    expect(measurementFromDefinition({ ...scalar, ...fields })).toBeUndefined()
  }
})

it('converts normalized scalar and column definitions from bundled MIBs', async () => {
  const bundled = (name: string) => resolve('node_modules/net-snmp/lib/mibs', name + '.mib')
  const system = await readMIB(bundled('SNMPv2-MIB'))
  const interfaces = await readMIB(bundled('IF-MIB'), { dependencies: [bundled('IANAifType-MIB')] })
  const uptime = system.definitions.find((def) => def.name === 'sysUpTime')!
  const octets = interfaces.definitions.find((def) => def.name === 'ifHCInOctets')!
  expect(measurementFromDefinition(uptime)).toMatchObject({
    operation: 'get',
    oid: '1.3.6.1.2.1.1.3.0',
    metricType: 'gauge',
    mibMetadata: { baseType: 'TimeTicks' },
  })
  expect(measurementFromDefinition(octets)).toMatchObject({
    operation: 'walk',
    oid: '1.3.6.1.2.1.31.1.1.1.6',
    metricType: 'counter',
    mibMetadata: { baseType: 'Counter64' },
  })
  const description = system.definitions.find((def) => def.name === 'sysDescr')!
  const address = interfaces.definitions.find((def) => def.name === 'ifPhysAddress')!
  expect(measurementFromDefinition(description)).toMatchObject({
    metricType: 'DisplayString',
    mibMetadata: { syntax: 'DisplayString', baseType: 'OCTET STRING' },
  })
  expect(measurementFromDefinition(address)).toMatchObject({
    metricType: 'OctetString',
    mibMetadata: { syntax: 'PhysAddress', baseType: 'OCTET STRING' },
  })
})

describe('convertMeasurementValue', () => {
  const gauge = { metricType: 'gauge' } as const
  const counter = { metricType: 'counter' } as const
  const scalar = { oid: '1.3.6.1.4.1.42.1.0', type: 'Integer' }
  const instance = { oid: '1.3.6.1.2.1.31.1.1.1.6.7', type: 'Counter64' }

  it('preserves zero and defaults missing or null settings to the identity conversion', () => {
    for (const settings of [gauge, { ...counter, multiplier: null, offset: null }]) {
      for (const value of [0, 42]) {
        expect(convertMeasurementValue(settings, { ...scalar, value })).toEqual({
          ...scalar,
          rawValue: value,
          convertedValue: value,
          unit: null,
        })
      }
    }
  })

  it.each([
    [1205, 0.1, 0, 'V', 120.5],
    [109, 0.1, 0, 'A', 10.9],
    [654, 0.1, -40, '°C', 25.4],
    [10, -0.25, 4, '%', 1.5],
    [0, 2, -40, '°C', -40],
  ] as const)(
    'scales Gauge %s by %s before adding %s',
    (value, multiplier, offset, unit, expected) => {
      const settings = Object.freeze({ ...gauge, multiplier, offset, unit })
      const reading = Object.freeze({ ...scalar, value })
      const result = convertMeasurementValue(settings, reading)
      expect(result).toMatchObject({ ...scalar, rawValue: value, unit })
      expect(result.convertedValue).toBeCloseTo(expected)
      expect(result.convertedValue).toBe(value * multiplier + offset)
    },
  )

  it('scales each WALK Counter independently and ignores offset', () => {
    const settings = { ...counter, multiplier: 0.001, offset: -40, unit: 'kB' }
    const rows = [
      { ...instance, value: '1000' },
      { ...instance, oid: instance.oid + '.1', value: '0' },
    ]
    expect(rows.map((row) => convertMeasurementValue(settings, row))).toEqual([
      { ...instance, rawValue: '1000', convertedValue: 1, unit: 'kB' },
      { ...instance, oid: rows[1].oid, rawValue: '0', convertedValue: 0, unit: 'kB' },
    ])
  })

  it('keeps large Counter64 integers exact and declines unsafe fractional conversion', () => {
    const reading = { ...instance, value: '18446744073709551615' }
    expect(convertMeasurementValue(counter, reading)).toMatchObject({
      rawValue: reading.value,
      convertedValue: reading.value,
    })
    expect(convertMeasurementValue({ ...counter, multiplier: 2 }, reading).convertedValue).toBe(
      '36893488147419103230',
    )
    expect(convertMeasurementValue({ ...counter, multiplier: 0.001 }, reading)).toMatchObject({
      rawValue: reading.value,
      convertedValue: null,
    })
    expect(
      convertMeasurementValue({ ...gauge, offset: -1 }, { ...instance, value: '9007199254740992' })
        .convertedValue,
    ).toBe(Number.MAX_SAFE_INTEGER)
  })

  it.each(['', ' ', '-1', '1.5', '1e3', '0x10', '18446744073709551616'])(
    'rejects invalid Counter64 %j',
    (value) => {
      expect(convertMeasurementValue(counter, { ...instance, value }).convertedValue).toBeNull()
    },
  )

  it('preserves unavailable values and per-instance errors without applying an offset', () => {
    const settings = { ...gauge, offset: 5 }
    const error = { oid: instance.oid, type: 'NoSuchInstance', error: 'NoSuchInstance' }
    expect(convertMeasurementValue(settings, { ...error, value: null })).toEqual({
      ...error,
      rawValue: null,
      convertedValue: null,
      unit: null,
    })
    expect(convertMeasurementValue(settings, { ...error, value: 1 }).convertedValue).toBeNull()
    expect(convertMeasurementValue(settings, { ...scalar, value: null }).convertedValue).toBeNull()
  })

  it('does not coerce invalid values or return non-finite results', () => {
    for (const value of [false, '', ' ', '123', 'invalid', NaN, Infinity, -Infinity]) {
      expect(convertMeasurementValue(gauge, { ...scalar, value })).toMatchObject({
        rawValue: value,
        convertedValue: null,
      })
    }
    for (const settings of [
      { ...gauge, multiplier: 0 },
      { ...gauge, multiplier: NaN },
      { ...gauge, offset: Infinity },
      { ...counter, multiplier: -1 },
      { ...gauge, multiplier: Number.MAX_VALUE },
    ]) {
      expect(convertMeasurementValue(settings, { ...scalar, value: 2 }).convertedValue).toBeNull()
    }
  })

  it.each(['DisplayString', 'OctetString'] as const)(
    'preserves %s text and binary data',
    (metricType) => {
      const settings = { metricType, multiplier: 2, offset: 5, unit: 'hidden' }
      const reading = { ...scalar, type: 'OctetString' }
      for (const value of ['', '001.20', Buffer.from([0, 255])]) {
        expect(convertMeasurementValue(settings, { ...reading, value })).toEqual({
          ...reading,
          rawValue: value,
          convertedValue: value,
          unit: null,
        })
      }
      const encoded = { ...reading, encoding: 'base64' as const }
      expect(convertMeasurementValue(settings, { ...encoded, value: 'AP8=' })).toEqual({
        ...encoded,
        rawValue: 'AP8=',
        convertedValue: 'AP8=',
        unit: null,
      })
    },
  )
})
