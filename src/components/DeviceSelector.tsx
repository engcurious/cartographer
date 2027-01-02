'use client'

import { FieldLabel, ReactSelect, useDebounce } from '@payloadcms/ui'
import type { PaginatedDocs } from 'payload'
import { useEffect, useId, useState } from 'react'

import type { Device, Mib } from '../payload-types'

export type BrowserOption = { value: string; label: string }

type Props = {
  value?: BrowserOption
  onChange: (option?: BrowserOption) => void
}

export function deviceOptionsURL(search: string, page: number) {
  const params = new URLSearchParams({
    depth: '0',
    limit: '10',
    page: String(page),
    sort: 'name,id',
    'select[name]': 'true',
    'select[host]': 'true',
    'where[snmpCredential][exists]': 'true',
  })
  if (search) {
    params.set('where[or][0][name][contains]', search)
    params.set('where[or][1][host][contains]', search)
  }
  return `/api/devices?${params}`
}

export function mibOptionsURL(search: string, page: number) {
  const params = new URLSearchParams({
    depth: '0',
    limit: '10',
    page: String(page),
    sort: 'filename,id',
    'select[filename]': 'true',
  })
  if (search) params.set('where[filename][contains]', search)
  return `/api/mibs?${params}`
}

export function DeviceSelector(props: Props) {
  return <BrowserSelector {...props} kind="device" />
}

export function MIBSelector(props: Props) {
  return <BrowserSelector {...props} kind="MIB file" />
}

type OptionDocument = Pick<Device, 'id' | 'name' | 'host'> | Pick<Mib, 'id' | 'filename'>

function BrowserSelector({ value, onChange, kind }: Props & { kind: 'device' | 'MIB file' }) {
  const optionsURL = kind === 'device' ? deviceOptionsURL : mibOptionsURL
  const id = useId()
  const [search, setSearch] = useState('')
  const debounced = useDebounce(search, 300)
  const waiting = search !== '' && search !== debounced
  const [page, setPage] = useState(0) // Page zero means the menu is closed.
  const [result, setResult] = useState<{
    page: number
    options: BrowserOption[]
    nextPage?: number | null
    error?: boolean
  }>()
  const loading = page > 0 && page !== result?.page
  const options = result?.options ?? []

  function loadMore() {
    if (!loading && result?.nextPage) setPage(result.nextPage)
  }

  useEffect(() => {
    if (!page || waiting) return

    const controller = new AbortController()
    const { signal } = controller

    async function load() {
      try {
        const response = await fetch(optionsURL(search, page), { signal })
        if (!response.ok) throw new Error()
        const data: PaginatedDocs<OptionDocument> = await response.json()
        if (signal.aborted) return
        setResult((previous) => {
          const unique = new Map(previous?.options.map((option) => [option.value, option]))
          for (const doc of data.docs) {
            const label = 'host' in doc ? `${doc.name} (${doc.host})` : doc.filename
            if (label) unique.set(doc.id, { value: doc.id, label })
          }
          return { page, options: [...unique.values()], nextPage: data.nextPage }
        })
      } catch {
        if (!signal.aborted) setResult({ page, options: [], error: true })
      }
    }

    void load()
    return () => controller.abort()
  }, [optionsURL, page, search, waiting])

  return (
    <div
      style={{ flex: '0 1 24rem', minWidth: 0 }}
      // ReactSelect's wheel callback misses scrollbar drags and repeated large scrolls.
      onScrollCapture={({ target }) => {
        if (
          target instanceof HTMLElement &&
          target.getAttribute('role') === 'listbox' &&
          target.scrollTop + target.clientHeight >= target.scrollHeight - 1
        ) {
          loadMore()
        }
      }}
    >
      <FieldLabel htmlFor={id} label={kind === 'device' ? 'Device' : kind} />
      <ReactSelect
        inputId={id}
        placeholder={`Select a ${kind}`}
        value={value}
        options={options}
        isLoading={loading}
        noOptionsMessage={() => {
          if (loading) return `Loading ${kind}s…`
          return result?.error ? `Unable to load ${kind}s.` : `No matching ${kind}s.`
        }}
        filterOption={() => true}
        onMenuOpen={() => setPage(1)}
        onMenuClose={() => {
          setPage(0)
          setSearch('')
          setResult(undefined)
        }}
        onInputChange={(input) => {
          const term = input.trim()
          if (term === search) return
          setSearch(term)
          setPage((current) => (current ? 1 : 0))
          setResult(undefined)
        }}
        onMenuScrollToBottom={loadMore}
        onChange={(option) => {
          if (Array.isArray(option)) return
          onChange(options.find((item) => item.value === option?.value))
        }}
        styles={{
          menuList: (base) => ({
            ...base,
            // Keep the first ten results scrollable even on tall screens.
            maxHeight: 'min(16rem, var(--rs-floating-menu-max-height, 40dvh))',
          }),
        }}
      />
    </div>
  )
}
