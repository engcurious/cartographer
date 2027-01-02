'use client'

import {
  Banner,
  Button,
  CheckboxInput,
  SelectInput,
  TextareaInput,
  TextInput,
  toast,
} from '@payloadcms/ui'
import { NumberInput } from '@payloadcms/ui/fields/Number'
import type { OptionObject } from 'payload'
import { useState } from 'react'

import { isNumericMetric, metricTypeOptions, operationOptions } from '../mib/measurement'
import type { MonitoringProfile } from '../payload-types'
import { ProfileSelector, type BrowserOption } from './DeviceSelector'

type Measurement = NonNullable<MonitoringProfile['measurements']>[number]

const conversionField = { flex: '1 1 8rem', minWidth: 0 }

const pair = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(12rem, 100%), 1fr))',
  gap: 'var(--spacer-2)',
}

function reveal(element: HTMLElement | null) {
  element?.scrollIntoView?.({ block: 'nearest' })
}

export function AddToProfile({ measurement }: { measurement: Measurement }) {
  const [draft, setDraft] = useState<Measurement>()
  const [profile, setProfile] = useState<BrowserOption>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  function close() {
    setDraft(undefined)
    setProfile(undefined)
    setError('')
  }

  async function save() {
    if (!profile || !draft || saving) return
    setSaving(true)
    setError('')
    try {
      const response = await fetch(
        `/api/monitoring-profiles/${encodeURIComponent(profile.value)}/measurements`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(draft),
        },
      )
      const result = await response.json()
      if (!response.ok) {
        const problem = result.errors?.[0]
        const field = problem?.data?.errors?.[0]
        setError(
          field?.path?.endsWith('.name')
            ? 'Enter a measurement name.'
            : (field?.message ?? problem?.message ?? 'Unable to add the measurement.'),
        )
        return
      }
      toast.success(`Added “${draft.name}” to “${result.name}”.`)
      close()
    } catch {
      setError('Could not confirm the save. Check the profile before retrying.')
    } finally {
      setSaving(false)
    }
  }

  if (!draft) {
    return (
      <Button type="button" margin={false} onClick={() => setDraft(measurement)}>
        Add to Profile
      </Button>
    )
  }

  const input = (path: 'name' | 'metricName' | 'oid' | 'unit', label: string) => {
    return (
      <TextInput
        path={path}
        label={label}
        required={path !== 'unit'}
        style={path === 'unit' ? conversionField : undefined}
        hasMany={false}
        value={draft[path] ?? ''}
        readOnly={saving}
        onChange={(e) => setDraft({ ...draft, [path]: e.target.value })}
      />
    )
  }

  const number = (path: 'multiplier' | 'offset', label: string) => (
    <NumberInput
      style={conversionField}
      path={path}
      label={label}
      hasMany={false}
      value={draft[path]}
      readOnly={saving}
      onChange={(e) =>
        setDraft({ ...draft, [path]: e.target.value === '' ? null : e.target.valueAsNumber })
      }
    />
  )

  const select = (path: 'operation' | 'metricType', label: string, options: OptionObject[]) => (
    <SelectInput
      path={path}
      name={path}
      label={label}
      required
      isClearable={false}
      value={draft[path]}
      readOnly={saving}
      options={options}
      onChange={(option) => {
        if (!Array.isArray(option) && options.some(({ value }) => value === option.value)) {
          setDraft({ ...draft, [path]: option.value })
        }
      }}
    />
  )

  return (
    <form
      ref={reveal}
      noValidate
      aria-label="Add to Profile"
      style={{ display: 'grid', gap: 'var(--spacer-2)', scrollMarginBlock: 'var(--spacer-2)' }}
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <ProfileSelector value={profile} onChange={setProfile} disabled={saving} />
      <div style={pair}>
        {input('name', 'Name')}
        {input('metricName', 'Metric Name')}
      </div>
      {input('oid', 'OID')}
      <div style={pair}>
        {select('operation', 'Operation', operationOptions)}
        {select('metricType', 'Metric Type', metricTypeOptions)}
      </div>
      {isNumericMetric(draft.metricType) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--spacer-2)' }}>
          {number('multiplier', 'Multiplier')}
          {draft.metricType === 'gauge' && number('offset', 'Offset')}
          {input('unit', 'Unit')}
        </div>
      )}
      <TextareaInput
        path="description"
        label="Description"
        rows={2}
        value={draft.description ?? ''}
        readOnly={saving}
        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
      />
      <CheckboxInput
        id="measurement-enabled"
        label="Enabled"
        checked={!!draft.enabled}
        readOnly={saving}
        onToggle={(e) => setDraft({ ...draft, enabled: e.target.checked })}
      />
      {error && (
        <div role="alert">
          <Banner type="danger">{error}</Banner>
        </div>
      )}
      <div
        ref={error ? reveal : undefined}
        style={{ display: 'flex', gap: 'var(--spacer-2)', scrollMarginBlock: 'var(--spacer-2)' }}
      >
        <Button type="submit" margin={false} disabled={!profile || saving}>
          Add Measurement
        </Button>
        <Button
          type="button"
          margin={false}
          buttonStyle="secondary"
          disabled={saving}
          onClick={close}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
