'use client'

import {
  Button,
  toast,
  useAuth,
  useDocumentInfo,
  useFormFields,
  useFormModified,
  useFormProcessing,
  useOperation,
} from '@payloadcms/ui'
import { useRef, useState } from 'react'

import type { Device } from '../payload-types'

export const snmpMessages = new Map([
  ['denied', 'Access denied.'],
  ['missing-device', 'Device not found.'],
  ['missing-credentials', 'Assign SNMP credentials and save the device first.'],
  ['configuration', 'The SNMP configuration is incomplete or unsupported.'],
  ['host', 'The saved device host is invalid.'],
  ['destination', 'The destination is outside the allowed SNMP networks.'],
  ['timeout', 'The SNMP request timed out.'],
  ['authentication', 'SNMP authentication or privacy check failed.'],
  ['oid', 'The device responded, but sysUpTime is unsupported or inaccessible.'],
  ['network', 'SNMP network or session failure.'],
  ['unavailable', 'The device changed or is unavailable. Reopen it and try again.'],
  ['retrieval', 'Could not retrieve SNMP system information.'],
  ['persistence', 'Could not save SNMP system information.'],
])

export function TestSNMPButton() {
  return <SNMPButton />
}

type Props = {
  onRefresh?: (info: NonNullable<Device['systemInfo']>, updatedAt: string) => void
}

export function SNMPButton({ onRefresh }: Props) {
  const { user } = useAuth()
  const { id } = useDocumentInfo()
  const operation = useOperation()
  const assigned = useFormFields(([fields]) => Boolean(fields.snmpCredential?.value))
  const modified = useFormModified()
  const processing = useFormProcessing()
  const [loading, setLoading] = useState(false)
  const pending = useRef(false)

  if (!id || operation !== 'update' || user?.collection !== 'users' || user.role !== 'admin') {
    return null
  }

  const disabled = !assigned || modified || processing || loading
  const run = async () => {
    if (disabled || pending.current) return
    pending.current = true
    setLoading(true)
    try {
      const action = onRefresh ? 'refresh-system-info' : 'test-snmp'
      const response = await fetch(`/api/devices/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      const result = await response.json()
      if (!response.ok || result.success !== true) {
        toast.error(
          snmpMessages.get(result.error) ??
            (onRefresh ? 'SNMP refresh failed.' : 'SNMP test failed.'),
        )
      } else if (onRefresh) {
        if (!result.systemInfo?.retrievedAt || !Number.isFinite(Date.parse(result.updatedAt))) {
          toast.error('SNMP refresh failed.')
          return
        }
        onRefresh(result.systemInfo, result.updatedAt)
        toast.success('SNMP system information refreshed successfully.')
      } else if (Number.isSafeInteger(result.elapsedMs) && result.elapsedMs >= 0) {
        toast.success(`SNMP connection successful (${result.elapsedMs} ms).`)
      } else {
        toast.error(snmpMessages.get(result.error) ?? 'SNMP test failed.')
      }
    } catch {
      toast.error(
        onRefresh
          ? 'Could not reach the server to refresh SNMP system information.'
          : 'Could not reach the server to test SNMP.',
      )
    } finally {
      pending.current = false
      setLoading(false)
    }
  }

  return (
    <Button
      type="button"
      buttonStyle="secondary"
      size="medium"
      margin={false}
      disabled={disabled}
      loading={loading}
      onClick={run}
    >
      {onRefresh ? 'Refresh' : 'Test SNMP'}
    </Button>
  )
}
