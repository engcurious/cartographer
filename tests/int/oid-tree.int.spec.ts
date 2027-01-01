import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { OIDTree } from '@/components/OIDTree'
import type { MIBDefinition } from '@/mib/types'

function definition(name: string, oid?: string, parentOid?: string): MIBDefinition {
  return Object.freeze({ module: 'TEST', kind: 'branch', name, oid, parentOid })
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

function render(...definitions: MIBDefinition[]) {
  act(() => root.render(createElement(OIDTree, { definitions: Object.freeze(definitions) })))
}

function oids() {
  return Array.from(container.querySelectorAll('code'), (code) => code.textContent)
}

it('orders roots and siblings numerically and attaches orphans to the closest available ancestor', () => {
  render(
    definition('ten', '1.3.10'),
    definition('importedParent', '1.30.2', '1.30'),
    definition('two', '1.3.2', '1.3'),
    definition('nine', '1.3.9.4', '1.3.9'),
    definition('root', '1.3'),
    definition('type'),
    definition('invalid', '1.3.bad'),
  )
  expect(oids()).toEqual(['1.3', '1.3.2', '1.3.9.4', '1.3.10', '1.30.2'])
  expect(container.querySelectorAll('ul > li > ul > li')).toHaveLength(3)
  expect(container.querySelectorAll('button')).toHaveLength(1)
  const branch = container.querySelector('button')!
  expect(branch.getAttribute('aria-expanded')).toBe('true')
  act(() => branch.click())
  expect(oids()).toEqual(['1.3', '1.30.2'])
})

it('shows aliases together and renders their shared descendants only once', () => {
  render(
    definition('alpha', '1.3'),
    definition('alias', '1.3'),
    definition('shared', '1.3.1'),
    definition('other', '2.50'),
    definition('largeArc', '2.50.4294967295'),
  )
  expect(container.querySelector('button')?.textContent).toContain('alpha, alias')
  expect(oids()).toEqual(['1.3', '1.3.1', '2.50', '2.50.4294967295'])
  expect(container.querySelectorAll('button[aria-expanded=true]')).toHaveLength(2)
})

it('shows the empty state for empty modules and modules without numeric OIDs', () => {
  render()
  expect(container.textContent).toContain('no browsable OIDs')
  render(definition('type'))
  expect(container.textContent).toContain('no browsable OIDs')
  expect(container.querySelector('button')).toBeNull()
})
