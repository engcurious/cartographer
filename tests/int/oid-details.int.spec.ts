import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { OIDDetails } from '@/components/OIDDetails'
import { OIDResults } from '@/components/OIDResults'
import type { QueryResult } from '@/snmp/query'
import type { MIBDefinition } from '@/mib/types'

const branch: MIBDefinition = { name: 'example', module: 'EXAMPLE-MIB', kind: 'branch', oid: '1.3' }

function render(definition: MIBDefinition) {
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(createElement(OIDDetails, { definition }))
  const fields = Object.fromEntries(
    Array.from(container.querySelectorAll('dt'), (label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ]),
  )
  return { container, fields }
}

it('omits absent, empty and redundant metadata', () => {
  const { fields } = render({
    ...branch,
    description: '   ',
    enumeration: { 0: ' ' },
    ranges: [],
    sizes: [],
    indexes: [{ name: '', implied: true }],
  })
  expect(fields).toEqual({
    Name: 'example',
    Module: 'EXAMPLE-MIB',
    'Object type': 'Branch',
    OID: '1.3',
  })
  expect(render({ ...branch, syntax: 'INTEGER', baseType: 'INTEGER' }).fields).not.toHaveProperty(
    'Base type',
  )
})

it('renders all declared metadata, preserving zeros, line breaks and literal vendor text', () => {
  const oid = '1.3' + '.4294967295'.repeat(126)
  const description = 'Line one\n  <img src=x onerror="alert(1)"> & text\n\n' + 'long'.repeat(900)
  const { container, fields } = render({
    ...branch,
    kind: 'column',
    oid,
    description,
    syntax: 'Mode',
    baseType: 'INTEGER',
    textualConvention: 'Mode',
    access: 'read-only',
    status: 'current',
    units: 'seconds',
    displayHint: 'd',
    enumeration: { 0: 'off', 1: 'on' },
    ranges: [
      { min: -5, max: 0 },
      { min: 2, max: 2 },
    ],
    sizes: [
      { min: 0, max: 0 },
      { min: 12, max: 24 },
    ],
    indexes: [
      { name: 'id', implied: false },
      { name: 'address', implied: true },
    ],
    augments: 'baseEntry',
  })
  expect(fields).toEqual({
    Name: 'example',
    OID: oid,
    Module: 'EXAMPLE-MIB',
    'Object type': 'Table column',
    Syntax: 'Mode',
    'Base type': 'INTEGER',
    'Textual convention': 'Mode',
    Access: 'read-only',
    Status: 'current',
    Units: 'seconds',
    'Display hint': 'd',
    Enumerations: '0 → off\n1 → on',
    Ranges: '-5..0, 2',
    Sizes: '0, 12..24',
    Indexes: 'id, IMPLIED address',
    Augments: 'baseEntry',
    Description: description,
  })
  expect(container.querySelector('code')?.textContent).toBe(oid)
  expect(container.querySelector('img')).toBeNull()
})

function renderResults(definition: MIBDefinition, result: QueryResult) {
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(createElement(OIDResults, { definition, result }))
  return container
}

it.each([
  [0, 'off (0)'],
  [1, 'normal (1)'],
  [-1, 'unknown (-1)'],
  [99, '99'],
  ['', '""'],
  ['<img src=x> & text', '<img src=x> & text'],
  [null, 'Unavailable'],
] as const)('displays a scalar instance and its literal value (%s)', (value, expected) => {
  const definition: MIBDefinition = {
    ...branch,
    kind: 'scalar',
    enumeration: { 0: 'off', 1: 'normal', '-1': 'unknown' },
    description: 'Delay in milliseconds',
  }
  const container = renderResults(definition, {
    success: true,
    operation: 'get',
    elapsedMs: 2,
    truncated: false,
    results: [{ oid: '1.3.0', type: typeof value === 'string' ? 'OctetString' : 'Integer', value }],
  })
  expect(container.querySelector('strong')?.textContent).toBe(expected)
  expect(container.textContent).toContain('example.0')
  expect(container.querySelector('code')?.textContent).toBe('1.3.0')
  expect(container.querySelector('img')).toBeNull()
})

it('keeps the complete WALK index, instance OID, ordering and explicit units', () => {
  const table = renderResults(
    { ...branch, kind: 'column', units: 'seconds', enumeration: { 0: 'immediate' } },
    {
      success: true,
      operation: 'walk',
      elapsedMs: 3,
      truncated: false,
      results: [
        { oid: '1.3.2.0.12', type: 'Integer', value: 0 },
        { oid: '1.3.10.1.7', type: 'Integer', value: -3 },
        { oid: '1.3.11.0.0', type: 'NoSuchInstance', value: null, error: 'NoSuchInstance' },
      ],
    },
  ).querySelector('table')!
  expect(
    Array.from(table.tBodies[0].rows, (row) => [
      row.cells[0].querySelector('span')?.textContent,
      row.querySelector('code')?.textContent,
      row.cells[1].textContent,
    ]),
  ).toEqual([
    ['example.2.0.12', '1.3.2.0.12', 'immediate (0) seconds'],
    ['example.10.1.7', '1.3.10.1.7', '-3 seconds'],
    ['example.11.0.0', '1.3.11.0.0', 'Unavailable'],
  ])
})

it('shows binary and Counter64 values losslessly without metadata', () => {
  const container = renderResults(
    { ...branch, kind: 'column' },
    {
      success: true,
      operation: 'walk',
      elapsedMs: 3,
      truncated: false,
      results: [
        { oid: '1.3.1', type: 'OctetString', value: 'AP8=', encoding: 'base64' },
        { oid: '1.3.2', type: 'Counter64', value: '18446744073709551615' },
        { oid: '1.3.3', type: 'OctetString', value: '<b>raw</b>' },
      ],
    },
  )
  expect(
    Array.from(container.querySelectorAll('td:last-child'), (cell) => cell.textContent),
  ).toEqual(['Binary (Base64) · AP8=', '18446744073709551615', '<b>raw</b>'])
  expect(container.querySelector('b')).toBeNull()
})
