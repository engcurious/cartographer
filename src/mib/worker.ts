// Executed once by Node with native TypeScript stripping. Keep runtime imports independent of Next.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import snmp from 'net-snmp'

import type { MIBDefinition, MIBDiagnostic, MIBModule } from './types'

// @types/net-snmp leaves the store untyped. Only describe fields consumed here.
type Raw = {
  ObjectName?: string
  MACRO?: string
  OID?: string
  'OBJECT IDENTIFIER'?: string
  DESCRIPTION?: string
  ORGANIZATION?: string
  'CONTACT-INFO'?: string
  'LAST-UPDATED'?: string
  'REVISIONS-DESCRIPTIONS'?: { type: string; value: string }[]
  SYNTAX?: string | Record<string, unknown>
  ACCESS?: string
  'MAX-ACCESS'?: string
  STATUS?: string
  UNITS?: string
  'DISPLAY-HINT'?: string
  INDEX?: string[]
  AUGMENTS?: string[]
  ENTERPRISE?: string
  VALUE?: number
  VARIABLES?: string[]
  OBJECTS?: string[]
}
type ModuleData = Record<string, Raw> & { IMPORTS?: MIBModule['imports'] }
type Store = {
  getModuleNames(includeBase: boolean): string[]
  getModule(name: string): ModuleData | undefined
  loadFromFile(path: string): void
}

function fail(code: MIBDiagnostic['code'], message: string): never {
  throw { diagnostic: { code, message } satisfies MIBDiagnostic }
}

const identifier = /^[A-Za-z][A-Za-z0-9-]{0,127}$/

// Check the envelope only. ModuleStore remains responsible for the SMI grammar.
let remaining = 8 * 1024 * 1024
function prepare(path: string, index: number) {
  const stat = statSync(path)
  if (!stat.isFile() || !stat.size) fail('invalid-file', 'Expected a nonempty MIB file.')
  remaining -= stat.size
  if (stat.size > 2 * 1024 * 1024 || remaining < 0)
    fail('limit', 'MIB input exceeds the size limit.')

  const source = readFileSync(path, 'utf8')
  const text = source.replace(/--[^\r\n]*|"[^"]*"/g, ' ').trim()
  const name = /^(\S+)\s+DEFINITIONS\s*::=\s*BEGIN\b/.exec(text)?.[1]
  if (!name || !identifier.test(name) || !/^[A-Z]/.test(name) || name.endsWith('-')) {
    fail('invalid-module', 'Missing or invalid MIB module header.')
  }
  if (/::=\s*\{[^}]*$/.test(text)) fail('invalid-oid', 'Incomplete OID assignment.')
  if (text.match(/\bDEFINITIONS\b/g)?.length !== 1) {
    fail('invalid-module', 'Expected one module per file.')
  }
  if (
    !/\bEND$/.test(text) ||
    text.includes('"') ||
    /::=\s*END$/.test(text) ||
    text.match(/\{/g)?.length !== text.match(/\}/g)?.length ||
    text.match(/\(/g)?.length !== text.match(/\)/g)?.length ||
    (/\bIMPORTS\b/.test(text) && !/\bIMPORTS\b[^;]*;/.test(text))
  ) {
    fail('invalid-module', 'Incomplete MIB module or missing END.')
  }

  // ModuleStore keys input buffers by basename. Give each checked snapshot its own name.
  const file = `input-${index}.mib`
  writeFileSync(file, source)
  return { name, file, text }
}

function validOid(oid: string) {
  const arcs = oid.split('.')
  return (
    arcs.length >= 2 &&
    arcs.length <= 128 &&
    Number(arcs[0]) <= 2 &&
    (arcs[0] === '2' || Number(arcs[1]) < 40) &&
    arcs.every((arc) => /^(0|[1-9]\d{0,9})$/.test(arc) && Number(arc) <= 0xffffffff)
  )
}

function namedDefinitions(data: ModuleData) {
  return Object.values<Raw>(data).filter(
    (raw): raw is Raw & { ObjectName: string } => typeof raw.ObjectName === 'string',
  )
}

function load(store: Store, { name, file, text }: ReturnType<typeof prepare>) {
  // Missing imports can throw an opaque TypeError before getModule is available.
  const imports = /\bIMPORTS\b([^;]*);/.exec(text)?.[1] ?? ''
  const seen = new Set<string>()
  for (const [, dependency] of imports.matchAll(/\bFROM\s+([\w-]+)/g)) {
    if (!identifier.test(dependency) || !store.getModule(dependency)) {
      fail('missing-dependency', `Missing dependency for ${name}: ${dependency.slice(0, 128)}.`)
    }
    if (seen.has(dependency)) fail('conflict', `Repeated import clause in ${name}.`)
    seen.add(dependency)
  }
  if (imports.trim() && !seen.size) fail('invalid-module', `Invalid imports in ${name}.`)
  store.loadFromFile(file)
  const data = store.getModule(name)
  if (!data) fail('invalid-module', `Cannot read module ${name}.`)
  for (const [dependency, symbols] of Object.entries(data.IMPORTS ?? {})) {
    const imported = store.getModule(dependency)
    if (!imported || !seen.has(dependency))
      fail('missing-dependency', `Invalid imports in ${name}.`)
    for (const symbol of symbols) {
      if (!identifier.test(symbol)) fail('invalid-module', `Invalid import in ${name}.`)
      if (!Object.hasOwn(imported, symbol))
        fail('missing-symbol', `${dependency} does not define ${symbol}.`)
    }
  }
  if (seen.size !== Object.keys(data.IMPORTS ?? {}).length)
    fail('invalid-module', `Incomplete imports in ${name}.`)
  // An unfinished declaration before END may have no assignment for the parser to count.
  const declarations =
    /^\s*([a-z][\w-]*)\s+(?:OBJECT-TYPE|MODULE-IDENTITY|NOTIFICATION-TYPE|TRAP-TYPE)\b/gm
  for (const [, symbol] of text.matchAll(declarations)) {
    if (!Object.hasOwn(data, symbol)) fail('invalid-module', `Unfinished declaration in ${name}.`)
  }
  const entries = namedDefinitions(data)
  // Duplicate or dropped assignments can otherwise appear to load successfully.
  if (
    !entries.length ||
    (!/\bMACRO\s*::=/.test(text) && text.match(/::=/g)?.length !== entries.length + 1)
  ) {
    fail('invalid-module', `Incomplete or duplicate definitions in ${name}.`)
  }
  for (const raw of entries) {
    if (!identifier.test(raw.ObjectName)) fail('invalid-module', `Invalid symbol in ${name}.`)
    if (raw.OID !== undefined || raw['OBJECT IDENTIFIER'] || raw.MACRO === 'OBJECT-TYPE') {
      if (!raw.OID || !validOid(raw.OID))
        fail('invalid-oid', `Invalid or unresolved OID for ${raw.ObjectName}.`)
    }
    if (
      raw.MACRO === 'OBJECT-TYPE' &&
      (!raw.SYNTAX || !raw.STATUS || !(raw.ACCESS || raw['MAX-ACCESS']))
    ) {
      fail('invalid-module', `Incomplete OBJECT-TYPE for ${raw.ObjectName}.`)
    }
  }
  return data
}

function intervals(value: unknown): value is NonNullable<MIBDefinition['ranges']> {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        Number.isSafeInteger(item?.min) && Number.isSafeInteger(item?.max) && item.min <= item.max,
    )
  )
}

function syntaxName(value: Raw['SYNTAX']) {
  return typeof value === 'string' ? value : value && Object.keys(value)[0]
}

function describeSyntax(
  def: MIBDefinition,
  raw: Raw,
  lookup: (name: string) => Raw | undefined,
  warnings: MIBDiagnostic[],
) {
  // Simple SMIv1 aliases such as DisplayString store their type in MACRO.
  let syntax = raw.SYNTAX
  if (!syntax && raw.MACRO && Object.hasOwn(snmp.ObjectType, raw.MACRO)) syntax = raw.MACRO
  def.syntax = syntaxName(syntax)
  if (def.kind === 'table' || def.kind === 'entry' || !def.syntax) return
  let type = def.syntax
  const visited = new Set<string>()
  while (!visited.has(type)) {
    visited.add(type)
    if (typeof syntax === 'object') {
      const detail = syntax[type]
      if (detail && typeof detail === 'object') {
        if ('ranges' in detail && intervals(detail.ranges)) def.ranges ??= detail.ranges
        else if ('sizes' in detail && intervals(detail.sizes)) def.sizes ??= detail.sizes
        else if (
          Object.entries(detail).every(
            ([key, value]) => /^-?\d+$/.test(key) && typeof value === 'string',
          )
        ) {
          def.enumeration ??= Object.fromEntries(Object.entries(detail))
        } else
          warnings.push({
            code: 'incomplete-metadata',
            message: `Unsupported constraints for ${def.name}.`,
          })
      }
    }
    if (Object.hasOwn(snmp.ObjectType, type) || type === 'BITS') {
      def.baseType = type
      return
    }
    const alias = lookup(type)
    if (alias?.MACRO === 'TEXTUAL-CONVENTION') {
      def.textualConvention ??= type
      def.displayHint ??= alias['DISPLAY-HINT']
    }
    syntax = alias?.SYNTAX ?? alias?.MACRO
    const next = syntaxName(syntax)
    if (!next) break
    type = next
  }
  warnings.push({ code: 'incomplete-metadata', message: `Unresolved syntax for ${def.name}.` })
}

function normalize(name: string, data: ModuleData, store: Store): MIBModule {
  const imports = data.IMPORTS ?? {}
  const warnings: MIBDiagnostic[] = []
  const lookup = (key: string) => {
    if (Object.hasOwn(data, key)) return data[key]
    const owner = Object.keys(imports).find((dep) => imports[dep].includes(key))
    return owner ? store.getModule(owner)?.[key] : undefined
  }
  const entries = namedDefinitions(data)
  const id = entries.find((raw) => raw.MACRO === 'MODULE-IDENTITY')
  const revisions: MIBModule['revisions'] = []
  for (const item of id?.['REVISIONS-DESCRIPTIONS'] ?? []) {
    if (item.type === 'REVISION') revisions.push({ date: item.value })
    else if (item.type === 'DESCRIPTION' && revisions.length)
      revisions[revisions.length - 1].description = item.value
  }
  const tables = new Set(
    entries
      .filter((raw) => syntaxName(raw.SYNTAX)?.startsWith('SEQUENCE OF '))
      .map((raw) => raw.OID),
  )
  const rows = new Set(entries.filter((raw) => raw.INDEX || raw.AUGMENTS).map((raw) => raw.OID))
  for (const raw of entries) {
    if (raw.OID && tables.has(raw.OID.slice(0, raw.OID.lastIndexOf('.'))) && !rows.has(raw.OID)) {
      fail('invalid-module', `Missing INDEX or AUGMENTS on ${raw.ObjectName}.`)
    }
  }
  const definitions: MIBDefinition[] = []
  for (const raw of entries) {
    const oid = raw.OID
    const parentOid = oid?.slice(0, oid.lastIndexOf('.'))
    let kind: MIBDefinition['kind'] = 'other'
    switch (raw.MACRO) {
      case undefined:
        if (oid) kind = 'branch'
        break
      case 'MODULE-IDENTITY':
        kind = 'moduleIdentity'
        break
      case 'TEXTUAL-CONVENTION':
        kind = 'textualConvention'
        break
      case 'TRAP-TYPE':
      case 'NOTIFICATION-TYPE':
        kind = 'notification'
        break
      case 'OBJECT-TYPE':
        if (tables.has(oid)) kind = 'table'
        else if (tables.has(parentOid) || rows.has(oid)) kind = 'entry'
        else if (rows.has(parentOid)) kind = 'column'
        else kind = 'scalar'
    }
    const def: MIBDefinition = {
      module: name,
      name: raw.ObjectName,
      kind,
      oid,
      parentOid,
      description: raw.DESCRIPTION,
      access: raw['MAX-ACCESS'] ?? raw.ACCESS,
      status: raw.STATUS,
      units: raw.UNITS,
      displayHint: raw['DISPLAY-HINT'],
      indexes: raw.INDEX?.map((index) => ({
        implied: /^IMPLIED\s+/.test(index),
        name: index.replace(/^IMPLIED\s+/, ''),
      })),
      augments: raw.AUGMENTS?.[0],
      enterprise: raw.ENTERPRISE,
      trapNumber: raw.VALUE,
      objects: raw.OBJECTS ?? raw.VARIABLES,
    }
    describeSyntax(def, raw, lookup, warnings)
    if (
      (kind === 'textualConvention' && !def.syntax) ||
      (raw.MACRO === 'OBJECT-TYPE' && !def.description)
    ) {
      warnings.push({
        code: 'incomplete-metadata',
        message: `Incomplete metadata for ${def.name}.`,
      })
    }
    definitions.push(def)
  }
  return {
    name,
    identity: id?.ObjectName,
    organization: id?.ORGANIZATION,
    contactInfo: id?.['CONTACT-INFO'],
    description: id?.DESCRIPTION,
    lastUpdated: id?.['LAST-UPDATED'],
    revisions,
    imports,
    definitions,
    warnings,
  }
}

function read(): MIBModule {
  const inputs = process.argv.slice(2).map(prepare)
  const names = new Set(inputs.map((input) => input.name))
  if (names.size !== inputs.length) fail('conflict', 'Supply only one file per MIB module.')
  let store: Store = snmp.createModuleStore()
  const bases = store.getModuleNames(true)
  // Reusing a preloaded module name merges revisions and leaves stale translations.
  if (bases.some((base) => names.has(base))) {
    store = snmp.createModuleStore({ baseModules: bases.filter((base) => !names.has(base)) })
  }
  const target = inputs.pop()
  if (!target) fail('invalid-file', 'Missing MIB file.')
  for (const dependency of inputs) load(store, dependency)
  const result = normalize(target.name, load(store, target), store)
  // ModuleStore can silently discard textual convention metadata.
  if (/\bDISPLAY-HINT\b/.test(target.text) && !result.definitions.some((def) => def.displayHint)) {
    result.warnings.push({
      code: 'incomplete-metadata',
      message: 'Display hints were not retained by the parser.',
    })
  }
  if (/\bSYNTAX\s+(?:Unsigned32|Gauge32|Gauge)\s*\(/.test(target.text)) {
    result.warnings.push({
      code: 'incomplete-metadata',
      message: 'Unsigned or gauge constraints may be missing.',
    })
  }
  // Bound the amount of JSON that the parent must deserialize on its event loop.
  if (Buffer.byteLength(JSON.stringify(result)) > 8 * 1024 * 1024)
    fail('limit', 'MIB output exceeds the size limit.')
  return result
}

try {
  process.send?.({ module: read() })
} catch (error) {
  const fallback: MIBDiagnostic = {
    code: 'invalid-file',
    message: 'Unable to read or parse the MIB files.',
  }
  process.send?.({
    error:
      error && typeof error === 'object' && 'diagnostic' in error ? error.diagnostic : fallback,
  })
}
