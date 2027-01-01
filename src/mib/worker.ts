// Executed once by Node with native TypeScript stripping. Keep runtime imports independent of Next.
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  opendirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import snmp from 'net-snmp'

import { validNumericOid } from '../snmp/oids.ts'
import {
  MAX_MIB_BYTES,
  MAX_MIB_DEPENDENCIES,
  type MIBDefinition,
  type MIBDiagnostic,
  type MIBModule,
} from './types.ts'

// @types/net-snmp leaves the store untyped. Only describe fields consumed here.
type Raw = {
  ObjectName?: string
  MACRO?: string
  'TYPE NOTATION'?: Record<string, unknown>
  'VALUE NOTATION'?: Record<string, unknown>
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

function declaration(source: string) {
  const text = source.replace(/--[^\r\n]*|"[^"]*"/g, ' ').trim()
  const name = /^(\S+)\s+DEFINITIONS\s*::=\s*BEGIN\b/.exec(text)?.[1]
  return { name, text }
}

// Scan once for uploads or on the first unresolved import for ordinary reads.
function discover(directory: string) {
  const files = new Map<string, string | null>()
  if (!existsSync(directory)) return files
  using entries = opendirSync(directory)
  const buffer = Buffer.alloc(MAX_MIB_BYTES)
  let remaining = 128 * 1024 * 1024
  let count = 0
  for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
    if (++count > 1024) fail('limit', 'Too many MIB Library entries.')
    if (!entry.isFile() || entry.name === process.env.MIB_EXCLUDE_FILENAME) continue
    const path = join(directory, entry.name)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      // Most declarations fit in the first block. Allow long vendor comment headers.
      let size = 0
      for (const end of [8192, MAX_MIB_BYTES]) {
        const bytes = readSync(fd, buffer, size, end - size, null)
        remaining -= bytes
        if (remaining < 0) fail('limit', 'MIB Library discovery exceeds the size limit.')
        size += bytes
        const { name } = declaration(buffer.toString('utf8', 0, size))
        if (name && identifier.test(name)) files.set(name, files.has(name) ? null : path)
        if (name || size < end) break
      }
    } finally {
      closeSync(fd)
    }
  }
  return files
}

// Check the envelope only. ModuleStore remains responsible for the SMI grammar.
let remaining = 32 * 1024 * 1024
function prepare(path: string, index?: number) {
  const stat = statSync(path)
  if (!stat.isFile() || !stat.size) fail('invalid-file', 'Expected a nonempty MIB file.')
  // Bundled modules already have unique, trusted paths and are outside the user input budget.
  if (index !== undefined) remaining -= stat.size
  if (stat.size > MAX_MIB_BYTES || remaining < 0) fail('limit', 'MIB input exceeds the size limit.')

  const source = readFileSync(path, 'utf8')
  const { name, text } = declaration(source)
  if (!name || !identifier.test(name) || !/^[A-Z]/.test(name) || name.endsWith('-')) {
    fail('invalid-module', 'Missing or invalid MIB module header.')
  }
  if (/::=\s*\{[^}]*$/.test(text)) fail('invalid-oid', `Incomplete OID assignment in ${name}.`)
  if (text.match(/\bDEFINITIONS\b/g)?.length !== 1) {
    fail('invalid-module', `Expected one module in ${name}.`)
  }
  const importText = /\bIMPORTS\b([^;]*);/.exec(text)?.[1]
  if (
    !/\bEND$/.test(text) ||
    text.includes('"') ||
    /::=\s*END$/.test(text) ||
    text.match(/\{/g)?.length !== text.match(/\}/g)?.length ||
    text.match(/\(/g)?.length !== text.match(/\)/g)?.length ||
    (importText === undefined && /\bIMPORTS\b/.test(text))
  ) {
    fail('invalid-module', `Incomplete MIB module or missing END in ${name}.`)
  }

  // ModuleStore keys input buffers by basename. Give each checked snapshot its own name.
  const file = index !== undefined && isAbsolute(path) ? `input-${index}.mib` : path
  if (file !== path) writeFileSync(file, source)
  return { name, file, text, importText: importText ?? '' }
}

function load(
  store: Store,
  { name, file, text, importText }: ReturnType<typeof prepare>,
  resolve: (name: string) => ModuleData | undefined,
) {
  // Missing imports can throw an opaque TypeError before getModule is available.
  const dependencies = new Map<string, ModuleData>()
  for (const [, dependency] of importText.matchAll(/\bFROM\s+([\w-]+)/g)) {
    if (!identifier.test(dependency)) fail('invalid-module', `Invalid import in ${name}.`)
    const imported = resolve(dependency)
    if (!imported) {
      fail('missing-dependency', `Missing dependency for ${name}: ${dependency.slice(0, 128)}.`)
    }
    if (dependencies.has(dependency)) fail('conflict', `Repeated import clause in ${name}.`)
    dependencies.set(dependency, imported)
  }
  if (importText.trim() && !dependencies.size) fail('invalid-module', `Invalid imports in ${name}.`)
  try {
    store.loadFromFile(file)
  } catch {
    fail('invalid-file', `Unable to parse ${name}.`)
  }
  const data = store.getModule(name)
  if (!data) fail('invalid-module', `Cannot read module ${name}.`)
  const imports = data.IMPORTS ?? {}
  const importedSymbols = new Map<string, Raw>()
  for (const [dependency, symbols] of Object.entries(imports)) {
    const imported = dependencies.get(dependency)
    if (!imported) fail('invalid-module', `Invalid imports in ${name}.`)
    for (const symbol of symbols) {
      if (!identifier.test(symbol)) fail('invalid-module', `Invalid import in ${name}.`)
      if (!Object.hasOwn(imported, symbol))
        fail('missing-symbol', `${dependency} does not define ${symbol}.`)
      if (!importedSymbols.has(symbol)) importedSymbols.set(symbol, imported[symbol])
    }
  }
  if (dependencies.size !== Object.keys(imports).length)
    fail('invalid-module', `Incomplete imports in ${name}.`)
  // An unfinished declaration before END may have no assignment for the parser to count.
  const declarations =
    /^\s*([a-z][\w-]*)\s+(?:OBJECT-TYPE|MODULE-IDENTITY|NOTIFICATION-TYPE|TRAP-TYPE)\b/gm
  for (const [, symbol] of text.matchAll(declarations)) {
    if (!Object.hasOwn(data, symbol)) fail('invalid-module', `Unfinished declaration in ${name}.`)
  }
  const entries = Object.values<Raw>(data).filter(
    (raw): raw is Raw & { ObjectName: string } => typeof raw.ObjectName === 'string',
  )
  // ModuleStore exposes macros by name and notation, without an ObjectName.
  const macros = text.match(/\sMACRO\s*::=\s*BEGIN\b/g)?.length ?? 0
  if (macros) {
    const parsed = Object.values<Raw>(data).filter(
      (raw) => raw['TYPE NOTATION'] && raw['VALUE NOTATION'],
    )
    if (parsed.length !== macros || text.match(/\bEND\b/g)?.length !== macros + 1)
      fail('invalid-module', `Incomplete or duplicate macros in ${name}.`)
  } else if (!entries.length || text.match(/::=/g)?.length !== entries.length + 1) {
    fail('invalid-module', `Incomplete or duplicate definitions in ${name}.`)
  }
  for (const raw of entries) {
    if (!identifier.test(raw.ObjectName)) fail('invalid-module', `Invalid symbol in ${name}.`)
    if (raw.OID !== undefined || raw['OBJECT IDENTIFIER'] || raw.MACRO === 'OBJECT-TYPE') {
      if (!raw.OID || !validNumericOid(raw.OID, 'mib'))
        fail('invalid-oid', `Invalid or unresolved OID for ${name}.${raw.ObjectName}.`)
    }
    if (
      raw.MACRO === 'OBJECT-TYPE' &&
      (!raw.SYNTAX || !raw.STATUS || !(raw.ACCESS || raw['MAX-ACCESS']))
    ) {
      fail('invalid-module', `Incomplete OBJECT-TYPE for ${name}.${raw.ObjectName}.`)
    }
  }
  const lookup = (key: string) => (Object.hasOwn(data, key) ? data[key] : importedSymbols.get(key))
  return { name, text, entries, imports, lookup }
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

function isEnumeration(value: object): value is Record<string, string> {
  return Object.entries(value).every(
    ([key, label]) => /^-?\d+$/.test(key) && typeof label === 'string',
  )
}

function syntaxName(value: Raw['SYNTAX']) {
  return typeof value === 'string' ? value : value && Object.keys(value)[0]
}

function describeSyntax(
  def: MIBDefinition,
  raw: Raw,
  lookup: (name: string) => Raw | undefined,
  warn: (message: string) => void,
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
    const detail = typeof syntax === 'object' ? syntax[type] : undefined
    if (detail && typeof detail === 'object') {
      if ('ranges' in detail && intervals(detail.ranges)) def.ranges ??= detail.ranges
      else if ('sizes' in detail && intervals(detail.sizes)) def.sizes ??= detail.sizes
      else if (isEnumeration(detail)) def.enumeration ??= detail
      else warn(`Unsupported constraints for ${def.name}.`)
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
  warn(`Unresolved syntax for ${def.name}.`)
}

function normalize({ name, text, entries, imports, lookup }: ReturnType<typeof load>): MIBModule {
  const warnings: MIBDiagnostic[] = []
  const warn = (message: string) => warnings.push({ code: 'incomplete-metadata', message })
  const id = entries.find((raw) => raw.MACRO === 'MODULE-IDENTITY')
  const revisions: MIBModule['revisions'] = []
  for (const item of id?.['REVISIONS-DESCRIPTIONS'] ?? []) {
    if (item.type === 'REVISION') revisions.push({ date: item.value })
    else if (item.type === 'DESCRIPTION' && revisions.length)
      revisions[revisions.length - 1].description = item.value
  }
  // The original SMI OBJECT-TYPE macro has no INDEX clause.
  const notation = lookup('OBJECT-TYPE')?.['TYPE NOTATION']
  const legacy = notation && 'ACCESS' in notation && !('INDEX' in notation)
  const tables = new Map<string, string>()
  const rows = new Set<string>()
  for (const raw of entries) {
    if (!raw.OID) continue
    const syntax = syntaxName(raw.SYNTAX)
    if (syntax?.startsWith('SEQUENCE OF ')) tables.set(raw.OID, syntax.slice('SEQUENCE OF '.length))
    if (raw.INDEX || raw.AUGMENTS) rows.add(raw.OID)
  }

  function classify(raw: Raw, parentOid?: string): MIBDefinition['kind'] {
    const { OID, MACRO } = raw
    const rowType = parentOid && tables.get(parentOid)
    if (OID && rowType && !rows.has(OID)) {
      if (
        !legacy ||
        !raw.ACCESS ||
        rowType !== syntaxName(raw.SYNTAX) ||
        lookup(rowType)?.MACRO !== 'SEQUENCE'
      ) {
        fail('invalid-module', `Missing INDEX or AUGMENTS on ${name}.${raw.ObjectName}.`)
      }
      rows.add(OID)
    }
    if (MACRO === undefined && OID) return 'branch'
    if (MACRO === 'MODULE-IDENTITY') return 'moduleIdentity'
    if (MACRO === 'TEXTUAL-CONVENTION') return 'textualConvention'
    if (MACRO === 'TRAP-TYPE' || MACRO === 'NOTIFICATION-TYPE') return 'notification'
    if (MACRO !== 'OBJECT-TYPE' || !OID) return 'other'
    if (tables.has(OID)) return 'table'
    if (rows.has(OID)) return 'entry'
    return parentOid && rows.has(parentOid) ? 'column' : 'scalar'
  }

  const definitions = entries.map((raw) => {
    const oid = raw.OID
    const parentOid = oid?.slice(0, oid.lastIndexOf('.'))
    const kind = classify(raw, parentOid)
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
      indexes: raw.INDEX?.map((index) => {
        const name = index.replace(/^IMPLIED\s+/, '')
        return { implied: name !== index, name }
      }),
      augments: raw.AUGMENTS?.[0],
      enterprise: raw.ENTERPRISE,
      trapNumber: raw.VALUE,
      objects: raw.OBJECTS ?? raw.VARIABLES,
    }
    describeSyntax(def, raw, lookup, warn)
    if (
      (kind === 'textualConvention' && !def.syntax) ||
      (raw.MACRO === 'OBJECT-TYPE' && !legacy && !def.description)
    ) {
      warn(`Incomplete metadata for ${def.name}.`)
    }
    return def
  })
  // ModuleStore uses the last loaded OBJECT-TYPE macro, which may lack UNITS.
  if (/\bUNITS\b/.test(text) && !definitions.some((def) => def.units)) {
    warn('Units were not retained by the parser.')
  }
  // ModuleStore can silently discard textual convention metadata.
  if (/\bDISPLAY-HINT\b/.test(text) && !definitions.some((def) => def.displayHint)) {
    warn('Display hints were not retained by the parser.')
  }
  if (/\bSYNTAX\s+(?:Unsigned32|Gauge32|Gauge)\s*\(/.test(text)) {
    warn('Unsigned or gauge constraints may be missing.')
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
  const supplied = new Map(inputs.map((input) => [input.name, input]))
  if (supplied.size !== inputs.length) fail('conflict', 'Supply only one file per MIB module.')
  const target = inputs.pop()
  if (!target) fail('invalid-file', 'Missing MIB file.')

  const directory = process.env.MIB_LIBRARY_DIR
  let files = directory && process.env.MIB_REJECT_DUPLICATE ? discover(directory) : undefined
  if (files?.has(target.name)) {
    fail(
      'conflict',
      `The ${target.name} module already exists in the MIB Library. Replace the existing file to update its revision.`,
    )
  }

  let store: Store = snmp.createModuleStore()
  const bases = store.getModuleNames(true)
  const bundled = new Map<string, string>()
  if (bases.some((base) => supplied.has(base))) {
    // Preloading a dependent without its supplied base can fail during store creation.
    // Start clean and resolve only the required bundled imports, after supplied files.
    store = snmp.createModuleStore({ baseModules: [] })
    const entry = import.meta.resolve('net-snmp')
    for (const base of bases) {
      bundled.set(base, fileURLToPath(new URL(`lib/mibs/${base}.mib`, entry)))
    }
  }

  const visiting = new Set([target.name])
  let count = inputs.length

  function resolve(name: string): ModuleData | undefined {
    if (visiting.has(name))
      fail('conflict', `Circular MIB dependency: ${[...visiting, name].join(' -> ')}.`)
    const loaded = store.getModule(name)
    if (loaded) return loaded

    let input = supplied.get(name)
    const base = bundled.get(name)
    if (!input && base) input = prepare(base)
    if (!input && directory) {
      files ??= discover(directory)
      const path = files.get(name)
      if (path === null) fail('conflict', `Multiple files declare ${name}.`)
      if (!path) return
      if (++count > MAX_MIB_DEPENDENCIES) fail('limit', `Too many MIB dependencies at ${name}.`)
      input = prepare(path, count)
      if (input.name !== name) fail('conflict', `Module ${name} changed during validation.`)
    }
    if (!input) return

    visiting.add(name)
    load(store, input, resolve)
    visiting.delete(name)
    return store.getModule(name)
  }

  for (const dependency of inputs) resolve(dependency.name)
  const result = normalize(load(store, target, resolve))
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
