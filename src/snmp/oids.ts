import type { MIBDefinition } from '../mib/types'

export const systemOids = {
  sysDescr: { oid: '1.3.6.1.2.1.1.1.0', type: 'OctetString' },
  sysObjectID: { oid: '1.3.6.1.2.1.1.2.0', type: 'OID' },
  sysUpTime: { oid: '1.3.6.1.2.1.1.3.0', type: 'TimeTicks' },
  sysContact: { oid: '1.3.6.1.2.1.1.4.0', type: 'OctetString' },
  sysName: { oid: '1.3.6.1.2.1.1.5.0', type: 'OctetString' },
  sysLocation: { oid: '1.3.6.1.2.1.1.6.0', type: 'OctetString' },
} as const

const maxOidArcs = 128

export function validNumericOid(oid: string, usage: 'mib' | 'ber') {
  if (typeof oid !== 'string' || oid.length > 1407) return false
  const arcs = oid.split('.')
  // The installed BER codec only round-trips second arcs below 40, even under root 2.
  return (
    arcs.length >= 2 &&
    arcs.length <= maxOidArcs &&
    Number(arcs[0]) <= 2 &&
    (Number(arcs[1]) < 40 || (usage === 'mib' && arcs[0] === '2')) &&
    arcs.every((arc) => /^(0|[1-9]\d{0,9})$/.test(arc) && Number(arc) <= 0xffffffff)
  )
}

export function queryOperation({ access, kind, oid }: MIBDefinition) {
  if (access !== 'read-only' && access !== 'read-write' && access !== 'read-create') return
  // Both a scalar instance and a column index need at least one more arc.
  if (!oid || !validNumericOid(oid, 'ber') || oid.split('.').length >= maxOidArcs) return
  if (kind === 'scalar') return 'get'
  if (kind === 'column') return 'walk'
}
