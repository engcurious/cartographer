import { Button, ChevronIcon, Chip, Table, useWindowInfo } from '@payloadcms/ui'
import { useState } from 'react'

import type { MonitoringProfile } from '../payload-types'
import type { convertMeasurementValue } from '../mib/measurement'
import { readingText } from './OIDResults'

type Reading = ReturnType<typeof convertMeasurementValue> & {
  conversionError?: string
  encoding?: 'base64'
}
type Measurement = NonNullable<MonitoringProfile['measurements']>[number]
type TestRow = Pick<Measurement, 'name' | 'oid' | 'operation'> & {
  id: string
  elapsedMs: number
  status: 'success' | 'failed' | 'disabled'
  results: Reading[]
  message?: string
  truncated?: boolean
}
export type ProfileTest = {
  summary: {
    total: number
    successful: number
    failed: number
    disabled: number
    elapsedMs: number
  }
  measurements: TestRow[]
}

const muted = { color: 'var(--color-text-secondary)' }
const danger = { color: 'var(--color-text-danger)' }
const warning = { color: 'var(--color-text-warning)' }

function valueText(reading: Reading | undefined, converted = false) {
  const value = converted ? reading?.convertedValue : reading?.rawValue
  if (value == null) return '—'
  // Suppress floating-point noise only for display. Counter64 strings stay exact.
  const text =
    typeof value === 'number' && !Number.isInteger(value)
      ? String(Number(value.toPrecision(15)))
      : readingText(value, reading?.encoding)
  return converted && reading?.unit ? `${text} ${reading.unit}` : text
}

export function ProfileTestResults({ result: { summary, measurements } }: { result: ProfileTest }) {
  const [expanded, setExpanded] = useState<string[]>([])
  const compact = useWindowInfo().breakpoints?.m
  const rows = measurements.flatMap((measurement) => {
    const { id, operation, results } = measurement
    const walk = operation === 'walk'
    const open = expanded.includes(id)
    return [
      { id, measurement, reading: walk ? undefined : results[0], instance: false },
      ...(open
        ? results.map((reading) => ({
            id: id + '-' + reading.oid,
            measurement,
            reading,
            instance: true,
          }))
        : []),
    ]
  })

  const cells = rows.map(({ measurement, reading, instance }) => {
    const { id, name, oid, results, status, elapsedMs } = measurement
    const walk = measurement.operation === 'walk' && !instance && status !== 'disabled'
    const operation = instance ? '' : measurement.operation.toUpperCase()
    const time = instance || status === 'disabled' ? '—' : `${elapsedMs} ms`
    const open = expanded.includes(id)
    const count = `${results.length} instance${results.length === 1 ? '' : 's'}`
    const raw =
      walk && results.length ? (
        <Button
          type="button"
          buttonStyle="ghost"
          margin={false}
          size="medium"
          aria-expanded={open}
          aria-label={`${name}, ${count}`}
          icon={<ChevronIcon direction={open ? 'down' : 'right'} size={16} />}
          iconPosition="left"
          onClick={() =>
            setExpanded(open ? expanded.filter((key) => key !== id) : [...expanded, id])
          }
        >
          {count}
        </Button>
      ) : walk ? (
        count
      ) : (
        valueText(reading)
      )
    const converted = (
      <div>
        {compact && <span style={muted}>Converted </span>}
        {valueText(reading, true)}
        {reading?.conversionError && <div style={warning}>{reading.conversionError}</div>}
      </div>
    )
    const label = (
      <div
        style={{
          paddingBlock: 'var(--spacer-2)',
          paddingInlineStart: instance ? 'var(--spacer-3)' : 0,
        }}
      >
        {instance ? (
          <span style={muted}>Instance {reading?.oid.slice(oid.length + 1)}</span>
        ) : (
          <strong>{name}</strong>
        )}
        <code style={{ ...muted, display: 'block' }}>{reading?.oid ?? oid}</code>
        {compact && !instance && (
          <div style={muted}>
            {operation} · {time}
          </div>
        )}
        {walk && measurement.truncated && <div style={warning}>WALK results truncated.</div>}
      </div>
    )
    const state = instance ? (
      reading?.error && <div style={danger}>{reading.error}</div>
    ) : status === 'disabled' ? (
      <div style={muted}>Disabled</div>
    ) : status === 'failed' ? (
      <div style={danger}>
        Failed<div>{measurement.message ?? reading?.error}</div>
      </div>
    ) : (
      <div style={{ color: 'var(--color-text-success)' }}>Success</div>
    )
    const values = compact && (
      <div style={{ paddingBlock: 'var(--spacer-2)' }}>
        {walk ? (
          raw
        ) : (
          <>
            <div>
              <span style={muted}>Raw </span>
              {raw}
            </div>
            {converted}
          </>
        )}
        {state}
      </div>
    )
    return { label, operation, raw, converted, time, state, values }
  })

  const columns: [keyof (typeof cells)[number], string][] = compact
    ? [
        ['label', 'Measurement'],
        ['values', 'Results'],
      ]
    : [
        ['label', 'Measurement'],
        ['operation', 'Operation'],
        ['raw', 'Raw Value'],
        ['converted', 'Converted Value'],
        ['time', 'Response Time'],
        ['state', 'Status'],
      ]
  return (
    <>
      <div
        role="status"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--spacer-2)',
          alignItems: 'center',
          marginBlockEnd: 'var(--spacer-2)',
        }}
      >
        <strong>Total {summary.total}</strong>
        <Chip variant="success">Successful {summary.successful}</Chip>
        <Chip variant={summary.failed ? 'danger' : 'default'}>Failed {summary.failed}</Chip>
        <Chip>
          <span style={muted}>Disabled {summary.disabled}</span>
        </Chip>
        <span style={muted}>{summary.elapsedMs} ms total</span>
      </div>
      {rows.length ? (
        <div style={{ maxHeight: '60dvh', overflow: 'auto', overflowWrap: 'anywhere' }}>
          <Table
            appearance="condensed"
            ariaLabel="Measurement results"
            data={rows}
            columns={columns.map(([accessor, Heading]) => ({
              accessor,
              Heading,
              active: true,
              field: { type: 'text', name: accessor },
              renderedCells: cells.map((row) => row[accessor]),
            }))}
          />
        </div>
      ) : (
        <p style={muted}>No measurements were returned.</p>
      )}
    </>
  )
}
