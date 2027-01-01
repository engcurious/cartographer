import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { OIDDetails } from '@/components/OIDDetails'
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
