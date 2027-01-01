'use client'

import { Banner, Button, ChevronIcon, SearchInput } from '@payloadcms/ui'
import { useMemo, useState } from 'react'

import type { MIBDefinition } from '../mib/types'
import { validNumericOid } from '../snmp/oids'

type OIDNode = {
  oid: string
  definitions: MIBDefinition[]
  children: OIDNode[]
}

const numeric = new Intl.Collator('en', { numeric: true })

function parentOf(oid: string) {
  return oid.substring(0, oid.lastIndexOf('.'))
}

function buildTree(definitions: readonly MIBDefinition[]) {
  const nodes = new Map<string, OIDNode>()
  for (const definition of definitions) {
    const { oid } = definition
    if (!oid || !validNumericOid(oid, 'mib')) continue
    // Aliases share a branch, so descendants appear only once.
    const existing = nodes.get(oid)
    if (existing) existing.definitions.push(definition)
    else nodes.set(oid, { oid, definitions: [definition], children: [] })
  }

  const roots: OIDNode[] = []
  for (const node of [...nodes.values()].sort((a, b) => numeric.compare(a.oid, b.oid))) {
    let parent = node.definitions[0].parentOid ?? parentOf(node.oid)
    // Imported or omitted ancestors may leave gaps in the module's OID hierarchy.
    while (parent && !nodes.has(parent)) parent = parentOf(parent)
    const siblings = nodes.get(parent)?.children ?? roots
    siblings.push(node)
  }
  return roots
}

function filterTree(roots: OIDNode[], query: string) {
  const byOid = /^[\d.]+$/.test(query)
  const prefix = query.replace(/^\./, '').replace(/\.$/, '')

  function filter(nodes: OIDNode[]): OIDNode[] {
    const results: OIDNode[] = []
    for (const { oid, definitions, children } of nodes) {
      const descendants = filter(children)
      const matches = definitions.filter(({ name }) =>
        byOid ? oid === prefix || oid.startsWith(prefix + '.') : name.toLowerCase().includes(query),
      )
      if (matches.length || descendants.length) {
        results.push({
          oid,
          definitions: matches.length ? matches : definitions,
          children: descendants,
        })
      }
    }
    return results
  }

  return filter(roots)
}

type Props = {
  definitions: readonly MIBDefinition[]
  selected?: MIBDefinition
  onSelect: (definition: MIBDefinition) => void
}

export function OIDTree({ definitions, selected, onSelect }: Props) {
  const roots = useMemo(() => buildTree(definitions), [definitions])
  const [expanded, setExpanded] = useState(() => new Set(roots.map((node) => node.oid)))
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const results = useMemo(() => (query ? filterTree(roots, query) : roots), [roots, query])
  // Search starts fully expanded and never changes the unfiltered tree's expansion state.
  const [collapsed, setCollapsed] = useState(new Set<string>())

  function changeSearch(value: string) {
    setSearch(value)
    setCollapsed(new Set())
  }

  function toggle(oid: string) {
    const next = new Set(query ? collapsed : expanded)
    if (next.has(oid)) next.delete(oid)
    else next.add(oid)
    if (query) setCollapsed(next)
    else setExpanded(next)
  }

  function renderNodes(nodes: OIDNode[], depth = 0) {
    return (
      <ul style={{ padding: 0, width: '100%' }}>
        {nodes.map(({ oid, definitions, children }) => {
          const open = query ? !collapsed.has(oid) : expanded.has(oid)
          return (
            <li
              key={oid}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                overflowWrap: 'anywhere',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  flex: '3 1 13rem',
                  gridTemplateColumns: 'var(--spacer-4) minmax(0, 1fr)',
                  paddingInlineStart: `min(${depth * 0.75}rem, ${depth * 3}%, 25%)`,
                }}
              >
                {children.length > 0 && (
                  <Button
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${definitions[0].name}`}
                    aria-expanded={open}
                    buttonStyle="ghost"
                    icon={<ChevronIcon direction={open ? 'down' : 'right'} />}
                    margin={false}
                    round
                    onClick={() => toggle(oid)}
                  />
                )}
                <div
                  style={{
                    gridColumn: 2,
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                  }}
                >
                  {definitions.map((definition) => (
                    <Button
                      key={definition.name}
                      aria-pressed={definition === selected}
                      selected={definition === selected}
                      buttonStyle="ghost"
                      margin={false}
                      extraButtonProps={{
                        style: {
                          height: 'auto',
                          minHeight: 'var(--button-height)',
                          textAlign: 'start',
                        },
                      }}
                      onClick={() => onSelect(definition)}
                    >
                      <span style={{ whiteSpace: 'normal' }}>{definition.name}</span>
                    </Button>
                  ))}
                </div>
              </div>
              <code
                style={{
                  flex: '1 1 14rem',
                  color: 'var(--color-text-secondary)',
                  paddingInline: 'var(--spacer-2)',
                }}
              >
                {oid}
              </code>
              {open && children.length > 0 && renderNodes(children, depth + 1)}
            </li>
          )
        })}
      </ul>
    )
  }

  if (!roots.length) return <Banner>This module contains no browsable OIDs.</Banner>

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 'var(--spacer-2)' }}
    >
      <SearchInput
        placeholder="Search by name or OID"
        autoComplete="off"
        value={search}
        onChange={changeSearch}
        onClear={() => changeSearch('')}
      />
      <div style={{ overflow: 'auto' }}>
        {results.length ? renderNodes(results) : <Banner>No matching objects found.</Banner>}
      </div>
    </div>
  )
}
