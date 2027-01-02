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
import { useEffect, useRef, useState } from 'react'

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
        style: { marginBlockStart: 'var(--spacer-2)' },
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

const panelStyle = {
  overflow: 'auto',
  padding: 'var(--spacer-2)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-medium)',
}

// DialogModal has no style prop. Keep its large preset and native max-width on narrow screens.
function sizeBrowserDialog(element: HTMLDivElement | null) {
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
        {!loaded && (
          <div
            role="status"
            style={
              onAdd
                ? { minHeight: 'min(18rem, 40dvh)', display: 'grid', placeItems: 'center' }
                : undefined
            }
          >
            {!id && (
              <p style={{ color: 'var(--color-text-secondary)' }}>
                Select a MIB file to browse its objects.
              </p>
            )}
            {id && !result && <Spinner loadingText="Loading MIB…" />}
            {result && 'error' in result && <Banner type="danger">{result.error}</Banner>}
          </div>
        )}
        {loaded && (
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
            <section aria-label="OID tree" style={panelStyle}>
              <OIDTree
                definitions={loaded.module.definitions}
                selected={selected}
                onSelect={selectObject}
              />
            </section>
            <section
              key={selected?.name}
              aria-label="Object details"
              style={panelStyle}
              tabIndex={0}
            >
              <OIDDetails definition={selected} />
              {measurement && (
                <div style={{ marginBlockStart: 'var(--spacer-2)' }}>
                  {onAdd ? (
                    <Button type="button" margin={false} onClick={() => onAdd(measurement)}>
                      Add Measurement
                    </Button>
                  ) : (
                    <AddToProfile measurement={measurement} />
                  )}
                </div>
              )}
              {device && selected && queryOperation(selected) === 'walk' && (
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
            </section>
          </div>
        )}
      </DialogBody>
    </DialogModal>
  )
}
