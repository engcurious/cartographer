// @vitest-environment node
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

import { measurementFromDefinition, metricTypeFromDefinition } from '@/mib/measurement'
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
