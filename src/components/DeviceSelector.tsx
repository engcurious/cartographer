'use client'

import { FieldLabel, ReactSelect, useDebounce } from '@payloadcms/ui'
import type { PaginatedDocs } from 'payload'
import { useEffect, useId, useState } from 'react'

import type { Device } from '../payload-types'

export type DeviceOption = { value: Device['id']; label: string }

type Props = {
  value?: DeviceOption
  onChange: (device?: DeviceOption) => void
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

export function DeviceSelector({ value, onChange }: Props) {
  const id = useId()
  const [search, setSearch] = useState('')
  const debounced = useDebounce(search, 300)
  const waiting = search !== '' && search !== debounced
  const [page, setPage] = useState(0) // Page zero means the menu is closed.
  const [result, setResult] = useState<{
    page: number
    options: DeviceOption[]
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
        const response = await fetch(deviceOptionsURL(search, page), { signal })
        if (!response.ok) throw new Error()
        const data: PaginatedDocs<Pick<Device, 'id' | 'name' | 'host'>> = await response.json()
        if (signal.aborted) return
        const devices = data.docs.map(({ id, name, host }) => ({
          value: id,
          label: `${name} (${host})`,
        }))
        setResult((previous) => {
          const unique = new Map(previous?.options.map((option) => [option.value, option]))
          for (const device of devices) unique.set(device.value, device)
          return { page, options: [...unique.values()], nextPage: data.nextPage }
        })
      } catch {
        if (!signal.aborted) setResult({ page, options: [], error: true })
      }
    }

    void load()
    return () => controller.abort()
  }, [page, search, waiting])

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
      <FieldLabel htmlFor={id} label="Device" />
      <ReactSelect
        inputId={id}
        placeholder="Select a device"
        value={value}
        options={options}
        isLoading={loading}
        noOptionsMessage={() => {
          if (loading) return 'Loading devices…'
          return result?.error ? 'Unable to load devices.' : 'No matching devices.'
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
          onChange(options.find((device) => device.value === option?.value))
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
