import type { MIBDefinition } from '../mib/types'

const kinds: Record<MIBDefinition['kind'], string> = {
  branch: 'Branch',
  scalar: 'Scalar',
  table: 'Table',
  entry: 'Table entry',
  column: 'Table column',
  notification: 'Notification',
  textualConvention: 'Textual convention',
  moduleIdentity: 'Module identity',
  other: 'Other',
}

function intervals(values: MIBDefinition['ranges']) {
  return values?.map(({ min, max }) => (min === max ? String(min) : `${min}..${max}`)).join(', ')
}

export function OIDDetails({ definition }: { definition?: MIBDefinition }) {
  if (!definition) {
    return (
      <p style={{ padding: 'var(--spacer-2)', color: 'var(--color-text-secondary)' }}>
        Select an object to view its details.
      </p>
    )
  }

  const fields: [string, string | undefined][] = [
    ['Name', definition.name],
    ['OID', definition.oid],
    ['Module', definition.module],
    ['Object type', kinds[definition.kind]],
    ['Syntax', definition.syntax],
    ['Base type', definition.baseType === definition.syntax ? undefined : definition.baseType],
    ['Textual convention', definition.textualConvention],
    ['Access', definition.access],
    ['Status', definition.status],
    ['Units', definition.units],
    ['Display hint', definition.displayHint],
    [
      'Enumerations',
      Object.entries(definition.enumeration ?? {})
        .filter(([, label]) => label.trim())
        .map(([number, label]) => `${number} → ${label}`)
        .join('\n'),
    ],
    ['Ranges', intervals(definition.ranges)],
    ['Sizes', intervals(definition.sizes)],
    [
      'Indexes',
      definition.indexes
        ?.filter(({ name }) => name.trim())
        .map(({ name, implied }) => (implied ? `IMPLIED ${name}` : name))
        .join(', '),
    ],
    ['Augments', definition.augments],
    ['Description', definition.description],
  ]

  return (
    <dl style={{ paddingInline: 'var(--spacer-2)', overflowWrap: 'anywhere' }}>
      {fields.map(([label, value]) =>
        value?.trim() ? (
          <div
            key={label}
            style={{
              display: 'grid',
              gridTemplateColumns: label === 'Description' ? '1fr' : 'min(34%, 8rem) 1fr',
              gap: 'var(--spacer-2)',
              paddingBlock: 'var(--spacer-2)',
              borderBottom: '1px solid var(--color-border)',
            }}
          >
            <dt style={{ color: 'var(--color-text-secondary)' }}>{label}</dt>
            <dd style={{ whiteSpace: 'pre-wrap' }}>
              {label === 'OID' ? <code>{value}</code> : value}
            </dd>
          </div>
        ) : null,
      )}
    </dl>
  )
}
