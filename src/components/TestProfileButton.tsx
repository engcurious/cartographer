'use client'

import {
  Banner,
  Button,
  DialogBody,
  DialogHeader,
  DialogModal,
  useAuth,
  useDocumentInfo,
  useFormFields,
  useFormModified,
  useFormProcessing,
  useModal,
  useOperation,
} from '@payloadcms/ui'
import { useEffect, useRef, useState } from 'react'

import { DeviceSelector, type BrowserOption } from './DeviceSelector'
import { sizeBrowserDialog } from './MIBBrowser'
import { ProfileTestResults, type ProfileTest } from './ProfileTestResults'
import { snmpMessages } from './TestSNMPButton'

export function TestProfileButton() {
  const { user } = useAuth()
  const { id } = useDocumentInfo()
  const operation = useOperation()
  const modified = useFormModified()
  const processing = useFormProcessing()
  const { modalState, openModal } = useModal()
  const name = useFormFields(([fields]) => String(fields.name?.value ?? ''))
  const enabled = useFormFields(([fields]) =>
    fields.measurements?.rows?.some(
      (_, index) => fields[`measurements.${index}.enabled`]?.value !== false,
    ),
  )

  if (!id || operation !== 'update' || user?.collection !== 'users' || user.role !== 'admin') {
    return null
  }

  const slug = `test-profile-${id}`
  const reason =
    modified || processing
      ? 'Save your changes before testing this profile.'
      : !enabled
        ? 'Enable at least one measurement to test this profile.'
        : undefined

  return (
    <>
      <Button
        type="button"
        buttonStyle="secondary"
        size="medium"
        margin={false}
        aria-haspopup="dialog"
        disabled={!!reason}
        tooltip={reason}
        extraButtonProps={{ 'aria-description': reason }}
        onClick={() => openModal(slug)}
      >
        Test Profile
      </Button>
      {modalState[slug]?.isOpen && !reason && (
        <TestProfileModal slug={slug} id={String(id)} name={name} />
      )}
    </>
  )
}

function TestProfileModal({ slug, id, name }: { slug: string; id: string; name: string }) {
  const [device, setDevice] = useState<BrowserOption>()
  const [result, setResult] = useState<ProfileTest | 'loading' | { error: string }>()
  const pending = useRef<AbortController | null>(null)
  const loading = result === 'loading'

  useEffect(() => () => pending.current?.abort(), [])

  async function run() {
    if (!device || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setResult('loading')
    try {
      const response = await fetch(`/api/monitoring-profiles/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: device.value }),
      })
      const data = await response.json()
      if (signal.aborted) return
      if (!response.ok || !data?.success || !data.summary || !Array.isArray(data.measurements)) {
        setResult({
          error:
            data?.error === 'missing-profile'
              ? 'Monitoring profile not found.'
              : (snmpMessages.get(data?.error) ?? 'Unable to test this monitoring profile.'),
        })
      } else setResult(data)
    } catch {
      if (!signal.aborted) setResult({ error: 'Could not reach the server to test this profile.' })
    } finally {
      if (!signal.aborted) pending.current = null
    }
  }

  return (
    <DialogModal slug={slug} size="large">
      <DialogHeader title="Test Monitoring Profile" showClose />
      <DialogBody>
        <div
          ref={sizeBrowserDialog}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 'var(--spacer-2)',
          }}
        >
          <strong style={{ flex: '1 1 16rem', overflowWrap: 'anywhere' }}>{name}</strong>
          <div
            style={{
              display: 'flex',
              alignItems: 'end',
              gap: 'var(--spacer-2)',
              flex: '1 1 30rem',
              minWidth: 0,
              justifyContent: 'end',
            }}
          >
            <DeviceSelector
              value={device}
              disabled={loading}
              onChange={(next) => {
                setResult(undefined)
                setDevice(next)
              }}
            />
            <Button
              type="button"
              margin={false}
              disabled={!device || loading}
              loading={loading}
              onClick={run}
            >
              Run Test
            </Button>
          </div>
        </div>
        {result && !loading && (
          <div style={{ marginBlockStart: 'var(--spacer-3)' }}>
            {'error' in result ? (
              <Banner type="danger">{result.error}</Banner>
            ) : (
              <ProfileTestResults result={result} />
            )}
          </div>
        )}
      </DialogBody>
    </DialogModal>
  )
}
