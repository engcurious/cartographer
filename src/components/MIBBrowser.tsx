'use client'

import {
  Banner,
  Button,
  DialogBody,
  DialogHeader,
  DialogModal,
  Pill,
  Spinner,
  useModal,
} from '@payloadcms/ui'
import { useEffect, useState } from 'react'

import type { MIBDefinition, MIBModule } from '../mib/types'
import type { Mib } from '../payload-types'
import { DeviceSelector, type DeviceOption } from './DeviceSelector'
import { OIDDetails } from './OIDDetails'
import { OIDTree } from './OIDTree'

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

export function MIBBrowser({ id, filename, slug }: FileInfo & { slug: string }) {
  const [result, setResult] = useState<Result>()
  const [device, setDevice] = useState<DeviceOption>()
  const [selected, setSelected] = useState<MIBDefinition>()

  useEffect(() => {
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
    return () => controller.abort()
  }, [id])

  const loaded = result && 'module' in result ? result : undefined
  const count = loaded?.module.definitions.length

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
            gap: 'var(--spacer-2)',
          }}
        >
          <div role="status" style={{ flex: '1 1 18rem', overflowWrap: 'anywhere' }}>
            {loaded && <strong>{loaded.module.name}</strong>}
            <p>{loaded?.filename ?? filename}</p>
            {!result && <Spinner loadingText="Loading MIB…" />}
            {result && 'error' in result && <Banner type="danger">{result.error}</Banner>}
          </div>
          {loaded && <DeviceSelector value={device} onChange={setDevice} />}
        </div>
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
                onSelect={setSelected}
              />
            </section>
            <section
              key={selected?.name}
              aria-label="Object details"
              style={panelStyle}
              tabIndex={0}
            >
              <OIDDetails definition={selected} />
            </section>
          </div>
        )}
      </DialogBody>
    </DialogModal>
  )
}
