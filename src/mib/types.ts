export const MAX_MIB_DEPENDENCIES = 16
export const MAX_MIB_BYTES = 10 * 1024 * 1024

export type MIBDiagnostic = {
  code:
    | 'invalid-file'
    | 'invalid-module'
    | 'invalid-oid'
    | 'missing-dependency'
    | 'missing-symbol'
    | 'conflict'
    | 'incomplete-metadata'
    | 'limit'
    | 'timeout'
    | 'worker-failed'
  message: string
}

export type MIBModule = {
  name: string
  identity?: string
  organization?: string
  contactInfo?: string
  description?: string
  lastUpdated?: string
  revisions: { date: string; description?: string }[]
  imports: Record<string, string[]>
  definitions: MIBDefinition[]
  warnings: MIBDiagnostic[]
}

type Interval = { min: number; max: number }

export type MIBDefinition = {
  module: string
  name: string
  kind:
    | 'branch'
    | 'scalar'
    | 'table'
    | 'entry'
    | 'column'
    | 'notification'
    | 'textualConvention'
    | 'moduleIdentity'
    | 'other'
  oid?: string
  parentOid?: string
  description?: string
  syntax?: string
  baseType?: string
  textualConvention?: string
  access?: string
  status?: string
  units?: string
  displayHint?: string
  enumeration?: Record<string, string>
  ranges?: Interval[]
  sizes?: Interval[]
  indexes?: { name: string; implied: boolean }[]
  augments?: string
  // SMIv1 TRAP-TYPE has a specific number relative to an enterprise.
  enterprise?: string
  trapNumber?: number
  objects?: string[]
}
