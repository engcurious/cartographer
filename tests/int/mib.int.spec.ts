// @vitest-environment node
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { readMIB } from '@/mib/reader'
import { validNumericOid } from '@/snmp/oids'

const bundled = (name: string) => resolve('node_modules/net-snmp/lib/mibs', name + '.mib')
const system = bundled('SNMPv2-MIB')
const interfaces = bundled('IF-MIB')
const iana = bundled('IANAifType-MIB')
let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mib-test-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function fixture(text: string, filename = 'test.mib') {
  const path = join(dir, filename)
  await writeFile(path, text)
  return path
}

const sample = (arc = 42) => `EXAMPLE-MIB DEFINITIONS ::= BEGIN
IMPORTS enterprises, OBJECT-TYPE FROM SNMPv2-SMI;
example OBJECT IDENTIFIER ::= { enterprises ${arc} }
state OBJECT-TYPE
  SYNTAX INTEGER { fail(-1), idle(0), ok(1) }
  MAX-ACCESS read-only
  STATUS current
  DESCRIPTION "END and DEFINITIONS inside a string"
  ::= { example 1 }
END`

it('allows large second arcs only for MIB definitions under root 2', () => {
  expect(validNumericOid('2.39.1', 'ber')).toBe(true)
  expect(validNumericOid('2.40.1', 'mib')).toBe(true)
  expect(validNumericOid('2.4294967295', 'mib')).toBe(true)
  for (const oid of ['0.40', '1.40', '2.040', '2.4294967296', '3.1']) {
    expect(validNumericOid(oid, 'mib')).toBe(false)
  }
})

describe('readMIB', () => {
  it('returns the requested system module and definition OIDs without instances', async () => {
    const m = await readMIB(system)
    expect(m).toMatchObject({
      name: 'SNMPv2-MIB',
      identity: 'snmpMIB',
      organization: 'IETF SNMPv3 Working Group',
      contactInfo: expect.stringContaining('snmpv3'),
      description: expect.stringContaining('SNMP entities'),
      lastUpdated: '200210160000Z',
      warnings: [],
    })
    expect(m.revisions).toHaveLength(3)
    expect(m.revisions[0]).toMatchObject({
      date: m.lastUpdated,
      description: expect.stringContaining('3418'),
    })
    expect(m.imports['SNMPv2-TC']).toContain('DisplayString')
    expect(m.definitions.every((d) => d.module === m.name)).toBe(true)
    const byName = Object.fromEntries(m.definitions.map((d) => [d.name, d]))
    expect(byName.snmpMIB.kind).toBe('moduleIdentity')
    expect(byName.system.kind).toBe('branch')
    expect(byName.coldStart.kind).toBe('notification')
    for (const [name, arc, baseType] of [
      ['sysDescr', 1, 'OCTET STRING'],
      ['sysObjectID', 2, 'OBJECT IDENTIFIER'],
      ['sysUpTime', 3, 'TimeTicks'],
      ['sysName', 5, 'OCTET STRING'],
    ]) {
      expect(byName[name]).toMatchObject({
        kind: 'scalar',
        oid: `1.3.6.1.2.1.1.${arc}`,
        parentOid: '1.3.6.1.2.1.1',
        baseType,
        description: expect.any(String),
      })
    }
    expect(byName.sysDescr).toMatchObject({
      textualConvention: 'DisplayString',
      sizes: [{ min: 0, max: 255 }],
      access: 'read-only',
    })
    expect(byName.sysName.access).toBe('read-write')
    expect(JSON.parse(JSON.stringify(m))).toStrictEqual(m)
  })

  it('loads explicit dependencies and preserves tables, indexes, types and notifications', async () => {
    const m = await readMIB(interfaces, { dependencies: [iana] })
    const defs = Object.fromEntries(m.definitions.map((d) => [d.name, d]))
    expect(m.imports['IANAifType-MIB']).toEqual(['IANAifType'])
    expect(defs.IANAifType).toBeUndefined()
    expect(defs.ifType.enumeration?.['6']).toBe('ethernetCsmacd')
    expect(defs.InterfaceIndex.kind).toBe('textualConvention')
    expect(defs.InterfaceIndex.displayHint).toBeUndefined()
    expect(m.warnings).toContainEqual(expect.objectContaining({ code: 'incomplete-metadata' }))
    expect(defs.ifTable.kind).toBe('table')
    expect(defs.ifEntry).toMatchObject({
      kind: 'entry',
      indexes: [{ name: 'ifIndex', implied: false }],
    })
    expect(defs.ifIndex).toMatchObject({
      kind: 'column',
      ranges: [{ min: 1, max: 2147483647 }],
      baseType: 'Integer32',
    })
    expect(defs.ifXEntry.augments).toBe('ifEntry')
    expect(defs.ifStackEntry.indexes?.map((x) => x.name)).toEqual([
      'ifStackHigherLayer',
      'ifStackLowerLayer',
    ])
    expect(defs.ifOperStatus).toMatchObject({
      oid: '1.3.6.1.2.1.2.2.1.8',
      enumeration: { '1': 'up', '2': 'down', '7': 'lowerLayerDown' },
    })
    expect(defs.linkUp.objects).toContain('ifOperStatus')
    const parentOid = '1.3.6.1.2.1.31.1.1.1'
    for (const [name, arc, baseType] of [
      ['ifName', 1, 'OCTET STRING'],
      ['ifHCInOctets', 6, 'Counter64'],
      ['ifHCOutOctets', 10, 'Counter64'],
    ]) {
      expect(defs[name]).toMatchObject({
        kind: 'column',
        oid: `${parentOid}.${arc}`,
        parentOid,
        baseType,
      })
    }
  })

  it('isolates revisions and preserves signed and zero enum values', async () => {
    const a = await fixture(sample(), 'a.mib')
    const b = await fixture(sample(43), 'b.mib')
    const [first, second] = await Promise.all([readMIB(a), readMIB(b)])
    expect(first.definitions[1]).toMatchObject({
      oid: '1.3.6.1.4.1.42.1',
      enumeration: { '-1': 'fail', '0': 'idle', '1': 'ok' },
    })
    expect(second.definitions[1].oid).toBe('1.3.6.1.4.1.43.1')
    await expect(readMIB(a, { dependencies: [b] })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('preserves explicit units and reports unresolved types without guessing', async () => {
    const file = await fixture(sample().replace(/INTEGER \{.*\}/, 'SomeType\n  UNITS "seconds"'))
    const m = await readMIB(file)
    expect(m.definitions[1]).toMatchObject({ syntax: 'SomeType', units: 'seconds' })
    expect(m.definitions[1].baseType).toBeUndefined()
    expect(m.warnings[0].code).toBe('incomplete-metadata')
  })

  it('warns if a numeric constraint may have been lost', async () => {
    const file = await fixture(sample().replace(/INTEGER \{.*\}/, 'Unsigned32 (1..99)'))
    const m = await readMIB(file)
    expect(m.definitions[1].syntax).toBe('Unsigned32')
    expect(m.warnings[0].code).toBe('incomplete-metadata')
  })

  it('preserves IMPLIED on an entry index', async () => {
    const labels = `LABEL-MIB DEFINITIONS ::= BEGIN
IMPORTS enterprises, OBJECT-TYPE FROM SNMPv2-SMI;
labelTable OBJECT-TYPE
  SYNTAX SEQUENCE OF LabelEntry
  MAX-ACCESS not-accessible
  STATUS current
  DESCRIPTION "Labels"
  ::= { enterprises 42 }
labelEntry OBJECT-TYPE
  SYNTAX LabelEntry
  MAX-ACCESS not-accessible
  STATUS current
  DESCRIPTION "One label"
  INDEX { IMPLIED labelName }
  ::= { labelTable 1 }
LabelEntry ::= SEQUENCE { labelName OCTET STRING }
labelName OBJECT-TYPE
  SYNTAX OCTET STRING
  MAX-ACCESS read-only
  STATUS current
  DESCRIPTION "Name"
  ::= { labelEntry 1 }
END`
    const m = await readMIB(await fixture(labels))
    expect(m.definitions.find((d) => d.name === 'labelEntry')?.indexes).toEqual([
      { name: 'labelName', implied: true },
    ])
    const withoutIndex = await fixture(labels.replace('INDEX { IMPLIED labelName }', ''))
    await expect(readMIB(withoutIndex)).rejects.toMatchObject({ code: 'invalid-module' })
  })

  it('keeps SMIv1 permissions and trap numbers', async () => {
    const file = await fixture(`LEGACY-MIB DEFINITIONS ::= BEGIN
IMPORTS enterprises FROM RFC1155-SMI
  OBJECT-TYPE FROM RFC-1212
  TRAP-TYPE FROM RFC-1215;
legacy OBJECT IDENTIFIER ::= { enterprises 42 }
reading OBJECT-TYPE
  SYNTAX INTEGER (-10..10)
  ACCESS read-only
  STATUS mandatory
  DESCRIPTION "Value in tenths of volts"
  ::= { legacy 1 }
alarm TRAP-TYPE
  ENTERPRISE legacy
  VARIABLES { reading }
  DESCRIPTION "Alarm"
  ::= 4
END`)
    const m = await readMIB(file)
    expect(m.definitions[1]).toMatchObject({
      access: 'read-only',
      status: 'mandatory',
      ranges: [{ min: -10, max: 10 }],
    })
    expect(m.definitions[1].units).toBeUndefined()
    expect(m.definitions[2]).toMatchObject({
      kind: 'notification',
      enterprise: 'legacy',
      trapNumber: 4,
      objects: ['reading'],
    })
  })

  it.each([
    ['', 'invalid-file'],
    ['garbage', 'invalid-module'],
    [sample().replace('EXAMPLE-MIB', '123'), 'invalid-module'],
    [sample().slice(0, -3) + '-- END', 'invalid-module'],
    [sample().slice(0, -3) + 'broken OBJECT-TYPE\nEND', 'invalid-module'],
    [sample().replace('  STATUS current', ''), 'invalid-module'],
    [sample().replace('{ example 1 }', '{ example'), 'invalid-oid'],
    [sample().replace('{ example 1 }', '{ unknown 1 }'), 'invalid-oid'],
    [sample().replace('{ example 1 }', '{ example 4294967296 }'), 'invalid-oid'],
    [sample().replace('enterprises,', 'missing, enterprises,'), 'missing-symbol'],
    [sample() + '\n' + sample(), 'invalid-module'],
  ])('rejects malformed input %#', async (text, code) => {
    await expect(readMIB(await fixture(text))).rejects.toMatchObject({ code })
  })

  it('rejects unresolved imports and missing paths with sanitized diagnostics', async () => {
    await expect(readMIB(interfaces)).rejects.toMatchObject({
      code: 'missing-dependency',
      message: expect.stringContaining('IANAifType-MIB'),
    })
    await expect(readMIB(join(dir, 'private.mib'))).rejects.toEqual({
      code: 'invalid-file',
      message: 'Unable to read or parse the MIB files.',
    })
    await expect(readMIB('../client-input')).rejects.toMatchObject({ code: 'invalid-file' })
    await expect(readMIB(await fixture(' '.repeat(2097153)))).rejects.toMatchObject({
      code: 'limit',
    })
  })

  it('cleans up after success, failure and forced timeout', async () => {
    const temp = await mkdtemp(join(dir, 'snapshots-'))
    vi.stubEnv('TMPDIR', temp)
    try {
      await readMIB(system)
      await expect(readMIB(interfaces)).rejects.toMatchObject({ code: 'missing-dependency' })
      await expect(readMIB(system, { timeoutMs: 1 })).rejects.toMatchObject({ code: 'timeout' })
      expect(await readdir(temp)).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
