'use client'

import { Banner, Button, ChevronIcon } from '@payloadcms/ui'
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

type Props = {
  definitions: readonly MIBDefinition[]
  selected?: MIBDefinition
  onSelect: (definition: MIBDefinition) => void
}

export function OIDTree({ definitions, selected, onSelect }: Props) {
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
      <ul style={{ padding: 0, width: '100%' }}>
        {nodes.map(({ oid, definitions, children }) => {
          const open = expanded.has(oid)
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

  return roots.length ? (
    renderNodes(roots)
  ) : (
    <Banner>This module contains no browsable OIDs.</Banner>
  )
}
