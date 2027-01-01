// @vitest-environment node
import { copyFile, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { readMIB } from '@/mib/reader'
import { MAX_MIB_BYTES } from '@/mib/types'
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
  it.each(['RFC1155-SMI', 'SNMPv2-SMI'])('reads the supplied %s root definitions', async (name) => {
    const m = await readMIB(bundled(name))
    expect(m.name).toBe(name)
    expect(m.definitions.find((d) => d.name === 'enterprises')).toMatchObject({
      kind: 'branch',
      oid: '1.3.6.1.4.1',
    })
  })

  it('uses an explicit base instead of merging the bundled revision', async () => {
    const original = await readFile(bundled('SNMPv2-SMI'), 'utf8')
    const changed = await fixture(original.replace('{ private 1 }', '{ private 9 }'), 'renamed.mib')
    const m = await readMIB(Buffer.from(sample()), { dependencies: [changed] })
    expect(m.definitions[1].oid).toBe('1.3.6.1.4.9.42.1')
  })

  it('recognizes early SMI table rows without inventing indexes', async () => {
    const m = await readMIB(bundled('RFC1158-MIB'))
    const defs = Object.fromEntries(m.definitions.map((d) => [d.name, d]))
    expect(defs.ifTable.kind).toBe('table')
    expect(defs.ifEntry.kind).toBe('entry')
    expect(defs.ifEntry.indexes).toBeUndefined()
    expect(defs.ifIndex).toMatchObject({ kind: 'column', oid: '1.3.6.1.2.1.2.2.1.1' })
  })

  it('accepts type-only and macro-only modules and resolves their imports', async () => {
    const types = await readMIB(
      Buffer.from('TYPES-MIB DEFINITIONS ::= BEGIN\nLevel ::= INTEGER (0..9)\nEND'),
    )
    expect(types.definitions).toMatchObject([{ name: 'Level', baseType: 'INTEGER' }])
    const conformance = bundled('SNMPv2-CONF')
    expect(await readMIB(conformance)).toMatchObject({ name: 'SNMPv2-CONF', definitions: [] })
    const m = await readMIB(system, { dependencies: [bundled('SNMPv2-SMI'), conformance] })
    expect(m.imports['SNMPv2-CONF']).toContain('MODULE-COMPLIANCE')
    expect(m.definitions.find((d) => d.name === 'sysDescr')?.textualConvention).toBe(
      'DisplayString',
    )
  })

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
    const explicit = await readMIB(file, {
      dependencies: [bundled('RFC1155-SMI'), bundled('RFC1158-MIB')],
    })
    expect(explicit.definitions).toEqual(m.definitions)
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
    ['SNMPv2-CONF DEFINITIONS ::= BEGIN\nEND', 'invalid-module'],
    ['BAD-MIB DEFINITIONS ::= BEGIN\nBAD MACRO ::= BEGIN\nEND\nEND', 'invalid-module'],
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
    await expect(readMIB(await fixture(' '.repeat(MAX_MIB_BYTES + 1)))).rejects.toMatchObject({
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

describe('MIB Library dependencies', () => {
  const branch = (name: string, parent: string, arc = 1) => `${name}-MIB DEFINITIONS ::= BEGIN
IMPORTS ${parent.toLowerCase()} FROM ${parent}-MIB;
${name.toLowerCase()} OBJECT IDENTIFIER ::= { ${parent.toLowerCase()} ${arc} }
END`
  const root = sample().replace('EXAMPLE-MIB', 'ROOT-MIB').replaceAll('example', 'root')
  const target = Buffer.from(branch('TARGET', 'LEFT'))
  const library = () => mkdtemp(join(dir, 'library-'))

  it('skips discovery for standalone modules and bundled imports', async () => {
    const libraryDir = await library()
    await writeFile(join(libraryDir, 'wrong'), 'SNMPv2-SMI DEFINITIONS ::= BEGIN')
    const standalone = Buffer.from(
      'TEST-MIB DEFINITIONS ::= BEGIN\nitem OBJECT IDENTIFIER ::= { iso 3 }\nEND',
    )
    expect((await readMIB(standalone, { libraryDir })).definitions[0].oid).toBe('1.3')
    expect((await readMIB(system, { libraryDir })).name).toBe('SNMPv2-MIB')
  })

  it('resolves IF-MIB by declaration and discovers changes on each read', async () => {
    const libraryDir = await library()
    const path = join(libraryDir, 'renamed-v2.13.txt')
    await symlink(iana, join(libraryDir, 'outside'))
    await expect(readMIB(interfaces, { libraryDir })).rejects.toMatchObject({
      code: 'missing-dependency',
    })
    await copyFile(iana, path)
    const result = await readMIB(interfaces, { libraryDir })
    expect(result.definitions.find((d) => d.name === 'ifType')?.enumeration?.['6']).toBe(
      'ethernetCsmacd',
    )
    await copyFile(iana, join(libraryDir, 'second'))
    await expect(readMIB(interfaces, { libraryDir })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('IANAifType-MIB'),
    })
    expect((await readMIB(interfaces, { libraryDir, dependencies: [iana] })).name).toBe('IF-MIB')
  })

  it('loads nested imports in order, reusing a shared module and ignoring unrelated files', async () => {
    const libraryDir = await library()
    await writeFile(join(libraryDir, 'left'), branch('LEFT', 'ROOT'))
    await writeFile(join(libraryDir, 'right'), branch('RIGHT', 'ROOT', 2))
    await writeFile(join(libraryDir, 'base'), '-- ROOT header'.padEnd(9000) + '\n' + root)
    const diamond = Buffer.from(
      target.toString().replace('LEFT-MIB;', 'LEFT-MIB\nright FROM RIGHT-MIB;'),
    )
    const unrelated = sample().padEnd(512 * 1024)
    for (let i = 0; i < 17; i++) await writeFile(join(libraryDir, String(i)), unrelated)
    const result = await readMIB(diamond, { libraryDir })
    expect(result.definitions[0].oid).toBe('1.3.6.1.4.1.42.1.1')
    expect(result.imports['RIGHT-MIB']).toEqual(['right'])
  })

  it('distinguishes nested missing, circular and malformed dependencies', async () => {
    const libraryDir = await library()
    await writeFile(join(libraryDir, 'left'), branch('LEFT', 'ROOT'))
    await expect(readMIB(target, { libraryDir })).rejects.toMatchObject({
      code: 'missing-dependency',
      message: expect.stringContaining('LEFT-MIB: ROOT-MIB'),
    })
    const path = join(libraryDir, 'unrelated-name')
    await writeFile(path, branch('ROOT', 'TARGET'))
    await expect(readMIB(target, { libraryDir })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('TARGET-MIB -> LEFT-MIB -> ROOT-MIB -> TARGET-MIB'),
    })
    await writeFile(path, root.slice(0, -3))
    await expect(readMIB(target, { libraryDir })).rejects.toMatchObject({
      code: 'invalid-module',
      message: expect.stringContaining('ROOT-MIB'),
    })
    await expect(readMIB(target, { libraryDir: '../untrusted' })).rejects.toMatchObject({
      code: 'invalid-file',
    })
  })

  it('enforces per-file and dependency count limits on the selected modules', async () => {
    const libraryDir = await library()
    const input = Buffer.from(branch('TARGET', 'MOD1'))
    const mod = (i: number) => branch('MOD' + i, 'MOD' + (i + 1))
    const path = (i: number) => join(libraryDir, String(i))
    for (let i = 1; i <= 17; i++) await writeFile(path(i), mod(i))
    await expect(readMIB(input, { libraryDir })).rejects.toMatchObject({
      code: 'limit',
      message: expect.stringContaining('MOD17-MIB'),
    })
    await writeFile(path(1), mod(1).padEnd(MAX_MIB_BYTES + 1))
    await expect(readMIB(input, { libraryDir })).rejects.toMatchObject({
      code: 'limit',
      message: expect.stringContaining('size'),
    })
  })

  it('accepts 32 MiB across the target and resolved dependencies and rejects one byte more', async () => {
    const libraryDir = await library()
    const size = 8 * 1024 * 1024
    await writeFile(join(libraryDir, 'base'), root.padEnd(size))
    await writeFile(join(libraryDir, 'left'), branch('LEFT', 'ROOT').padEnd(size))
    await writeFile(join(libraryDir, 'middle'), branch('MIDDLE', 'LEFT').padEnd(size))
    const input = Buffer.from(branch('TARGET', 'MIDDLE').padEnd(size + 1))
    const result = await readMIB(input.subarray(0, size), { libraryDir })
    expect(result.definitions[0].oid).toBe('1.3.6.1.4.1.42.1.1.1')
    await expect(readMIB(input, { libraryDir })).rejects.toMatchObject({
      code: 'limit',
      message: expect.stringContaining('size'),
    })
  })
})
