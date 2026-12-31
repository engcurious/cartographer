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

const messages = new Map([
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
])

export function TestSNMPButton() {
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
  const test = async () => {
    if (disabled || pending.current) return
    pending.current = true
    setLoading(true)
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(id)}/test-snmp`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      const result = await response.json()
      if (
        response.ok &&
        result.success &&
        Number.isSafeInteger(result.elapsedMs) &&
        result.elapsedMs >= 0
      ) {
        toast.success(`SNMP connection successful (${result.elapsedMs} ms).`)
      } else {
        toast.error(messages.get(result.error) ?? 'SNMP test failed.')
      }
    } catch {
      toast.error('Could not reach the server to test SNMP.')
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
      onClick={test}
    >
      Test SNMP
    </Button>
  )
}
