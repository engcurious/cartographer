'use client'

import {
  Banner,
  Button,
  DialogBody,
  DialogHeader,
  DialogModal,
  Pill,
  Spinner,
  Tooltip,
  useModal,
} from '@payloadcms/ui'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { measurementFromDefinition } from '../mib/measurement'
import type { MIBDefinition, MIBModule } from '../mib/types'
import type { Mib } from '../payload-types'
import { queryOperation } from '../snmp/oids'
import type { QueryResult } from '../snmp/query'
import { AddToProfile } from './AddToProfile'
import { DeviceSelector, MIBSelector, type BrowserOption } from './DeviceSelector'
import { OIDDetails } from './OIDDetails'
import { OIDResults } from './OIDResults'
import { OIDTree } from './OIDTree'
import { snmpMessages } from './TestSNMPButton'

type FileInfo = Pick<Mib, 'id' | 'filename'>

export function MIBBrowserCell({ rowData }: { rowData: FileInfo }) {
  const { openModal, modalState } = useModal()
  const { id, filename } = rowData
  const slug = `mib-browser-${id}`

  return (
    <>
      <Button
        type="button"
        buttonStyle="secondary"
        size="medium"
        margin={false}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.stopPropagation()
          openModal(slug)
        }}
      >
        Browse
      </Button>
      {modalState[slug]?.isOpen && <MIBBrowser key={id} slug={slug} id={id} filename={filename} />}
    </>
  )
}

type Result = { filename: string; module: MIBModule } | { error: string }

const walkTooltip =
  'Retrieve all available instances of this table column from the selected device, up to the configured limits.'

function WalkButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const [showTooltip, setShowTooltip] = useState(false)

  return (
    <Button
      type="button"
      buttonStyle="secondary"
      margin={false}
      disabled={disabled}
      extraButtonProps={{
        'aria-description': walkTooltip,
        onFocus: () => setShowTooltip(true),
        onBlur: () => setShowTooltip(false),
        onPointerEnter: () => setShowTooltip(true),
        onPointerLeave: () => setShowTooltip(false),
      }}
      onClick={() => {
        setShowTooltip(false)
        onClick()
      }}
    >
      SNMP Walk
      <Tooltip show={showTooltip}>{walkTooltip}</Tooltip>
    </Button>
  )
}

function QueryFeedback({ result }: { result: QueryResult }) {
  if (!result.success) {
    const message =
      result.error === 'oid'
        ? 'This OID is unavailable on the device.'
        : snmpMessages.get(result.error)
    return (
      <Banner type="danger">
        {message ?? 'Unable to query this object. Reopen the MIB and try again.'}
        {'truncated' in result && result.truncated && ' Results truncated.'}
      </Banner>
    )
  }
  const { results, truncated, elapsedMs } = result
  const unavailable = results.filter((reading) => reading.error).length
  return (
    <Banner type={truncated || unavailable ? 'warning' : 'success'}>
      {result.operation === 'get'
        ? 'GET succeeded'
        : `WALK returned ${results.length} instance${results.length === 1 ? '' : 's'}`}{' '}
      ({elapsedMs} ms).
      {unavailable > 0 && ` ${unavailable} unavailable.`}
      {truncated && ' Results truncated.'}
    </Banner>
  )
}

const panelBorder = {
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-medium)',
}

const muted = { color: 'var(--color-text-secondary)' }

function DetailCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} style={{ ...panelBorder, padding: 'var(--spacer-3)' }}>
      <h3 className="card__title" style={{ marginBlockEnd: 'var(--spacer-2)' }}>
        {title}
      </h3>
      {children}
    </section>
  )
}

// DialogModal has no style prop. Keep its large preset and native max-width on narrow screens.
export function sizeBrowserDialog(element: HTMLDivElement | null) {
  const dialog = element?.closest<HTMLElement>('.dialog')
  if (dialog) dialog.style.width = 'max(var(--dialog-width), 90vw)'
}

type BrowserProps = {
  slug: string
  onAdd?: (measurement: NonNullable<ReturnType<typeof measurementFromDefinition>>) => void
} & Partial<FileInfo>

export function MIBBrowser({ id: libraryID, filename, slug, onAdd }: BrowserProps) {
  const [file, setFile] = useState<BrowserOption>()
  const id = file?.value ?? libraryID
  const [result, setResult] = useState<Result>()
  const [device, setDevice] = useState<BrowserOption>()
  const [selected, setSelected] = useState<MIBDefinition>()
  const [query, setQuery] = useState<QueryResult | 'loading'>()
  const pending = useRef<AbortController | null>(null)

  function clearQuery() {
    pending.current?.abort()
    pending.current = null
    setQuery(undefined)
  }

  async function run(definition: MIBDefinition, operation: 'get' | 'walk') {
    if (!device || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setQuery('loading')
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(device.value)}/query-oid`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mibId: id,
          objectName: definition.name,
          oid: definition.oid,
          operation,
        }),
      })
      const data: QueryResult = await response.json()
      if (data.success && (!response.ok || !Array.isArray(data.results))) throw new Error()
      if (!signal.aborted) setQuery(data)
    } catch {
      if (!signal.aborted) setQuery({ success: false, error: 'network' })
    } finally {
      if (!signal.aborted) pending.current = null
    }
  }

  function selectObject(definition: MIBDefinition) {
    if (definition !== selected) clearQuery()
    setSelected(definition)
    if (queryOperation(definition) === 'get') void run(definition, 'get')
  }

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    const { signal } = controller
    // Defer until after React's development-only mount/cleanup cycle.
    queueMicrotask(async () => {
      if (signal.aborted) return
      try {
        const response = await fetch(`/api/mibs/${encodeURIComponent(id)}/browse`, { signal })
        const data: Result = await response.json()
        if (signal.aborted) return
        if (!('error' in data) && (!response.ok || !Array.isArray(data.module?.definitions))) {
          throw new Error()
        }
        setResult(data)
      } catch {
        if (!signal.aborted) setResult({ error: 'Unable to load this MIB file.' })
      }
    })
    return () => {
      controller.abort()
      pending.current?.abort()
    }
  }, [id])

  const loaded = result && 'module' in result ? result : undefined
  const count = loaded?.module.definitions.length
  const measurement = selected && measurementFromDefinition(selected)
  const operation = selected && queryOperation(selected)

  let responseHint
  if (!selected) {
    responseHint = device
      ? 'Select an OID to view the SNMP response.'
      : 'Select an OID and a device to view the SNMP response.'
  } else if (!operation) {
    responseHint = 'This object does not support SNMP queries.'
  } else if (!device) {
    responseHint = 'Select a device to view the SNMP response.'
  } else if (operation === 'get' && !query) {
    responseHint = 'Select the OID again to query this device.'
  }

  return (
    <DialogModal slug={slug} size="large">
      <DialogHeader title="MIB Browser" showClose>
        {count !== undefined && (
          <Pill>
            {count.toLocaleString()} {count === 1 ? 'definition' : 'definitions'}
          </Pill>
        )}
      </DialogHeader>
      <DialogBody>
        <div
          ref={sizeBrowserDialog}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--spacer-2)',
          }}
        >
          {onAdd ? (
            <MIBSelector
              value={file}
              onChange={(next) => {
                if (next?.value === id) return
                clearQuery()
                setSelected(undefined)
                setResult(undefined)
                setFile(next)
              }}
            />
          ) : (
            <div role="status" style={{ flex: '1 1 18rem', overflowWrap: 'anywhere' }}>
              {loaded && <strong>{loaded.module.name}</strong>}
              <p>{loaded?.filename ?? filename}</p>
            </div>
          )}
          {(loaded || onAdd) && (
            <DeviceSelector
              value={device}
              onChange={(next) => {
                clearQuery()
                setDevice(next)
              }}
            />
          )}
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(20rem, 100%), 1fr))',
            gridAutoRows: 'minmax(0, 1fr)',
            height: 'clamp(14rem, 100dvh - 11rem, 40rem)',
            gap: 'var(--spacer-2)',
            marginTop: 'var(--spacer-3)',
          }}
        >
          <section
            aria-label="OID tree"
            style={{ ...panelBorder, padding: 'var(--spacer-2)', overflow: 'auto' }}
          >
            {loaded ? (
              <OIDTree
                definitions={loaded.module.definitions}
                selected={selected}
                onSelect={selectObject}
              />
            ) : (
              <div role="status" style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
                {!id && <p style={muted}>Select a MIB file to browse its objects.</p>}
                {id && !result && <Spinner loadingText="Loading MIB…" />}
                {result && 'error' in result && <Banner type="danger">{result.error}</Banner>}
              </div>
            )}
          </section>
          <section
            key={selected?.name}
            aria-label="Object details"
            style={{
              overflow: 'auto',
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr)',
              alignContent: 'start',
              gap: 'var(--spacer-2)',
            }}
            tabIndex={0}
          >
            <DetailCard title="OID Information">
              <OIDDetails definition={selected} />
            </DetailCard>
            <DetailCard title="SNMP Response">
              {responseHint && <p style={muted}>{responseHint}</p>}
              {device && selected && operation === 'walk' && (
                <WalkButton
                  disabled={query === 'loading'}
                  onClick={() => void run(selected, 'walk')}
                />
              )}
              {query && (
                <div role="status" style={{ marginBlockStart: 'var(--spacer-2)' }}>
                  {query === 'loading' ? (
                    <Spinner size="sm" loadingText="Querying device…" />
                  ) : (
                    <QueryFeedback result={query} />
                  )}
                </div>
              )}
              {selected && query && query !== 'loading' && (
                <OIDResults definition={selected} result={query} />
              )}
            </DetailCard>
            <DetailCard title="Monitoring Profile">
              {!measurement ? (
                <p style={muted}>
                  {selected
                    ? 'This object cannot be added as a measurement.'
                    : 'Select an OID to create a measurement.'}
                </p>
              ) : onAdd ? (
                <Button type="button" margin={false} onClick={() => onAdd(measurement)}>
                  Add Measurement
                </Button>
              ) : (
                <AddToProfile measurement={measurement} />
              )}
            </DetailCard>
          </section>
        </div>
      </DialogBody>
    </DialogModal>
  )
}
