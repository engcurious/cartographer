import { fieldReducer, ModalContainer, ModalProvider } from '@payloadcms/ui'
import type { FormState } from 'payload'
import { getDataFromFormState } from 'payload/shared'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AddFromMIB } from '@/components/AddFromMIB'
import { mibOptionsURL } from '@/components/DeviceSelector'

const addFieldRow = vi.hoisted(() => vi.fn())
vi.mock('@payloadcms/ui', async (original) => ({
  ...(await original<typeof import('@payloadcms/ui')>()),
  useForm: () => ({ addFieldRow }),
}))

const scalar = {
  module: 'SYSTEM',
  name: 'sysUpTime',
  kind: 'scalar',
  oid: '1.3.1',
  access: 'read-only',
}
const column = {
  ...scalar,
  name: 'ifState',
  syntax: 'Counter32',
  units: 'bytes',
  kind: 'column',
  oid: '1.3.2',
  enumeration: { '0': 'idle' },
}
const files = [
  { id: 'one', filename: 'one.mib' },
  { id: 'two', filename: 'two.mib' },
]
const browse = () =>
  Response.json({
    module: { definitions: [scalar, column, { name: 'root', oid: '1.3', kind: 'branch' }] },
  })
const request = vi.fn<typeof fetch>()
let root: ReturnType<typeof createRoot>
let container: HTMLDivElement

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  vi.stubGlobal('fetch', request)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(
        ModalProvider,
        null,
        createElement(AddFromMIB, {
          field: { name: 'measurements', type: 'array', fields: [] },
          path: 'measurements',
          schemaPath: 'monitoring-profiles.measurements',
        }),
        createElement(ModalContainer),
      ),
    ),
  )
  await click('Add from MIB')
  expect(request).not.toHaveBeenCalled()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  request.mockReset()
  addFieldRow.mockReset()
})

function click(name: string) {
  return act(async () => {
    Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent === name)!
      .click()
  })
}

async function choose(index: number, response = Promise.resolve(browse())) {
  request.mockResolvedValueOnce(Response.json({ docs: files })).mockReturnValueOnce(response)
  await act(async () => {
    container
      .querySelector('[role=combobox]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  await act(async () => container.querySelectorAll<HTMLElement>('[role=option]')[index].click())
}

it('keeps the cards visible before selecting a file and offers the editor action without a device', async () => {
  const cards = () => container.querySelectorAll('[aria-label="Object details"] > section')
  expect(Array.from(cards(), (card) => card.querySelector('h3')?.textContent)).toEqual([
    'OID Information',
    'SNMP Response',
    'Monitoring Profile',
  ])
  await choose(0)
  await click('sysUpTime')
  expect(cards()[0].textContent).toContain('1.3.1')
  expect(cards()[1].textContent).toContain('Select a device to view the SNMP response.')
  expect(cards()[2].querySelector('button')?.textContent).toBe('Add Measurement')
  expect(container.textContent).not.toContain('Add to Profile')
  expect(request).toHaveBeenCalledTimes(2)
})

it('appends a scalar then a column while preserving existing IDs, metadata and unsaved edits', async () => {
  let state: FormState = {
    name: { value: 'Unsaved profile' },
    measurements: { value: 0, rows: [] },
  }
  addFieldRow.mockImplementation((args) => {
    state = fieldReducer(state, { type: 'ADD_ROW', ...args })
  })
  const data = () => getDataFromFormState(state, true)
  await choose(0)
  await click('root')
  expect(container.textContent).not.toContain('Add Measurement')
  await click('sysUpTime')
  await click('Add Measurement')
  expect(container.querySelector('dialog')).toBeNull()
  expect(data().measurements).toMatchObject([
    {
      id: expect.any(String),
      metricName: 'sys_up_time',
      operation: 'get',
      metricType: 'gauge',
      oid: '1.3.1.0',
      mibMetadata: { oid: '1.3.1', module: 'SYSTEM' },
    },
  ])
  state = fieldReducer(state, { type: 'UPDATE', path: 'measurements.0.name', value: 'Edited' })
  const first = data().measurements[0]
  expect(first.name).toBe('Edited')
  await click('Add from MIB')
  await choose(1)
  await click('ifState')
  await click('Add Measurement')
  expect(data()).toMatchObject({
    name: 'Unsaved profile',
    measurements: [
      first,
      {
        name: 'ifState',
        metricName: 'if_state',
        operation: 'walk',
        metricType: 'counter',
        multiplier: 1,
        offset: 0,
        unit: 'bytes',
        oid: '1.3.2',
        enabled: true,
        mibMetadata: { enumeration: { '0': 'idle' } },
      },
    ],
  })
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    mibOptionsURL('', 1),
    '/api/mibs/one/browse',
    mibOptionsURL('', 1),
    '/api/mibs/two/browse',
  ])
})

it('aborts stale files, clears search and selection on switch and leaves the form alone on close', async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  await choose(0, pending)
  await choose(1)
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true)
  await act(async () => finish(Response.json({ error: 'Stale response' })))
  const search = () =>
    container.querySelector<HTMLInputElement>('[placeholder="Search by name or OID"]')!
  act(() => {
    search().setRangeText('ifState')
    search().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('ifState')
  expect(container.textContent).toContain('Add Measurement')
  expect(search().value).toBe('ifState')
  await choose(0)
  expect(search().value).toBe('')
  expect(container.textContent).not.toContain('Add Measurement')
  await act(async () => container.querySelector<HTMLButtonElement>('dialog button')!.click())
  expect(addFieldRow).not.toHaveBeenCalled()
})

it('debounces filename searches, pages ten at a time and cancels pending pages', async () => {
  vi.useFakeTimers()
  request.mockResolvedValueOnce(Response.json({ docs: [files[0]], nextPage: 2 }))
  const input = container.querySelector<HTMLInputElement>('[role=combobox]')!
  await act(async () => {
    input.setRangeText('site')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(299)
  })
  expect(request).not.toHaveBeenCalled()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  const url = new URL(String(request.mock.calls[0][0]), 'http://localhost')
  expect(Object.fromEntries(url.searchParams)).toEqual({
    'where[filename][contains]': 'site',
    'select[filename]': 'true',
    sort: 'filename,id',
    limit: '10',
    page: '1',
    depth: '0',
  })
  request.mockReturnValueOnce(new Promise(() => {}))
  await act(async () =>
    container.querySelector('[role=listbox]')!.dispatchEvent(new Event('scroll')),
  )
  expect(request.mock.calls[1][0]).toBe(mibOptionsURL('site', 2))
  await act(async () => container.querySelector<HTMLButtonElement>('dialog button')!.click())
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true)
})
