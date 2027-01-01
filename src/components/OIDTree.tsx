'use client'

import { Banner, ChevronIcon } from '@payloadcms/ui'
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

export function OIDTree({ definitions }: { definitions: readonly MIBDefinition[] }) {
  const roots = useMemo(() => buildTree(definitions), [definitions])
  const [expanded, setExpanded] = useState(() => new Set(roots.map((node) => node.oid)))

  function toggle(oid: string) {
    const next = new Set(expanded)
    if (next.has(oid)) next.delete(oid)
    else next.add(oid)
    setExpanded(next)
  }

  function renderNodes(nodes: OIDNode[], depth = 0) {
    return (
      <ul style={{ padding: 0 }}>
        {nodes.map(({ oid, definitions, children }) => {
          const open = expanded.has(oid)
          const label = (
            <span
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                flex: 1,
                justifyContent: 'space-between',
                columnGap: 'var(--spacer-2)',
                paddingBlock: 'var(--spacer-1)',
                paddingInlineStart: children.length ? 0 : 'var(--spacer-4)',
              }}
            >
              <span>{definitions.map((def) => def.name).join(', ')}</span>
              <code style={{ color: 'var(--color-text-secondary)' }}>{oid}</code>
            </span>
          )
          return (
            <li key={oid}>
              <div style={{ paddingInlineStart: `min(${depth * 1.25}rem, ${depth * 3}%, 35%)` }}>
                {children.length ? (
                  <button
                    type="button"
                    className="btn btn--style-ghost"
                    style={{ width: '100%', textAlign: 'start', cursor: 'pointer' }}
                    aria-expanded={open}
                    onClick={() => toggle(oid)}
                  >
                    <ChevronIcon direction={open ? 'down' : 'right'} />
                    {label}
                  </button>
                ) : (
                  label
                )}
              </div>
              {open && children.length > 0 && renderNodes(children, depth + 1)}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <div
      style={{
        marginTop: 'var(--spacer-2)',
        borderTop: '1px solid var(--color-border)',
        paddingTop: 'var(--spacer-1)',
        overflowWrap: 'anywhere',
      }}
    >
      {roots.length ? renderNodes(roots) : <Banner>This module contains no browsable OIDs.</Banner>}
    </div>
  )
}
