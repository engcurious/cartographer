import { Table } from '@payloadcms/ui'

import type { MIBDefinition } from '../mib/types'
import type { QueryResult } from '../snmp/query'

type Reading = Extract<QueryResult, { success: true }>['results'][number]

export function readingText(value: unknown, encoding?: 'base64') {
  if (encoding === 'base64') return `Binary (Base64) · ${value}`
  return value === '' ? '""' : String(value)
}

function formatValue(reading: Reading, definition: MIBDefinition) {
  const { error, value } = reading
  if (error || value === null) return 'Unavailable'
  if ('encoding' in reading) return readingText(value, reading.encoding)
  if (value === '') return readingText(value)

  const label = typeof value === 'number' && definition.enumeration?.[value]?.trim()
  const text = label ? `${label} (${value})` : String(value)
  const units = definition.units?.trim()
  return units ? `${text} ${units}` : text
}

export function OIDResults({
  definition,
  result,
}: {
  definition: MIBDefinition
  result: QueryResult
}) {
  if (!('results' in result) || !result.results.length) return null
  const { results } = result

  function instance({ oid }: Reading) {
    return (
      <div key={oid} style={{ paddingBlock: 'var(--spacer-1)' }}>
        <span>
          {definition.name}
          {definition.oid && oid.slice(definition.oid.length)}
        </span>
        <code style={{ display: 'block', color: 'var(--color-text-secondary)' }}>{oid}</code>
      </div>
    )
  }

  return (
    <div style={{ overflowWrap: 'anywhere', marginBlock: 'var(--spacer-2)' }}>
      {result.operation === 'get' ? (
        <div style={{ padding: 'var(--spacer-2)', borderBottom: '1px solid var(--color-border)' }}>
          <strong
            style={{ fontSize: 'var(--text-heading-medium-font-size)', whiteSpace: 'pre-wrap' }}
          >
            {formatValue(results[0], definition)}
          </strong>
          {instance(results[0])}
        </div>
      ) : (
        <Table
          appearance="condensed"
          ariaLabel="WALK results"
          data={results}
          columns={[
            {
              accessor: 'instance',
              active: true,
              field: { type: 'text', name: 'instance' },
              Heading: 'Object instance',
              renderedCells: results.map(instance),
            },
            {
              accessor: 'value',
              active: true,
              field: { type: 'text', name: 'value' },
              Heading: 'Value',
              renderedCells: results.map((reading) => (
                <div key={reading.oid} style={{ whiteSpace: 'pre-wrap' }}>
                  {formatValue(reading, definition)}
                </div>
              )),
            },
          ]}
        />
      )}
    </div>
  )
}
