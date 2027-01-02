import { ModalContainer, ModalProvider } from '@payloadcms/ui'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { TestProfileButton } from '@/components/TestProfileButton'

const form = vi.hoisted(() => ({ id: 'profile', modified: false, enabled: [true] }))
vi.mock('@payloadcms/ui', async (original) => ({
  ...(await original<typeof import('@payloadcms/ui')>()),
  useAuth: () => ({ user: { collection: 'users', role: 'admin' } }),
  useDocumentInfo: () => ({ id: form.id }),
  useOperation: () => (form.id ? 'update' : 'create'),
  useFormProcessing: () => false,
  useFormModified: () => form.modified,
  useFormFields: (select: (args: unknown[]) => unknown) =>
    select([
      {
        name: { value: 'Rack power' },
        measurements: { rows: form.enabled.map(() => ({})) },
        ...Object.fromEntries(
          form.enabled.map((value, i) => [`measurements.${i}.enabled`, { value }]),
        ),
      },
    ]),
}))

const request = vi.fn<typeof fetch>()
let root: Root
let container: HTMLDivElement
const button = (name: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent === name)
const click = (name: string) => act(async () => button(name)!.click())
const table = () => container.querySelector('table')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  vi.stubGlobal('fetch', request)
  Object.assign(form, { id: 'profile', modified: false, enabled: [false, true] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  request.mockReset()
})

function render() {
  act(() =>
    root.render(
      createElement(
        ModalProvider,
        null,
        createElement(TestProfileButton),
        createElement(ModalContainer),
      ),
    ),
  )
}

async function selectDevice(id: string) {
  request.mockResolvedValueOnce(Response.json({ docs: [{ id, name: id, host: '192.0.2.1' }] }))
  await act(async () =>
    container
      .querySelector('[role=combobox]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  )
  await act(async () => container.querySelector<HTMLElement>('[role=option]')!.click())
}

it('only offers testing on saved profiles with enabled measurements', () => {
  form.id = ''
  render()
  expect(button('Test Profile')).toBeUndefined()
  form.id = 'profile'
  for (const enabled of [[], [false]]) {
    form.enabled = enabled
    render()
    expect(button('Test Profile')?.disabled).toBe(true)
    expect(button('Test Profile')?.getAttribute('aria-description')).toContain('Enable')
  }
  form.enabled = [true]
  form.modified = true
  render()
  expect(button('Test Profile')?.disabled).toBe(true)
  expect(button('Test Profile')?.getAttribute('aria-description')).toContain('Save')
  expect(request).not.toHaveBeenCalled()
})

it('runs only on demand, blocks duplicate submissions and aborts when closed', async () => {
  render()
  await click('Test Profile')
  expect(container.textContent).toContain('Rack power')
  expect(button('Run Test')?.disabled).toBe(true)
  await selectDevice('switch')
  expect(request).toHaveBeenCalledOnce()
  let finish!: (response: Response) => void
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  act(() => {
    button('Run Test')!.click()
    button('Run Test')!.click()
  })
  expect(request).toHaveBeenCalledTimes(2)
  const [url, options] = request.mock.calls[1]
  expect(url).toBe('/api/monitoring-profiles/profile/test')
  expect(options?.method).toBe('POST')
  expect(JSON.parse(String(options?.body))).toEqual({ deviceId: 'switch' })
  expect(button('Run Test')?.disabled).toBe(true)
  expect(container.querySelector('.btn__loading')).not.toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('dialog button')!.click())
  expect(options?.signal?.aborted).toBe(true)
  await click('Test Profile')
  await act(async () =>
    finish(Response.json({ success: false, error: 'missing-device' }, { status: 404 })),
  )
  expect(container.textContent).not.toContain('Device not found')
  expect(button('Run Test')?.disabled).toBe(true)
})

it('renders mixed results in order, expands WALK instances, clears on device change and retries', async () => {
  render()
  await click('Test Profile')
  await selectDevice('first')
  const row = {
    id: 'a',
    name: 'Temperature',
    operation: 'get',
    status: 'success',
    oid: '1.3.1',
    elapsedMs: 2,
    results: [{ oid: '1.3.1', rawValue: 654, convertedValue: 25.400000000000006, unit: '°C' }],
  }
  const maximum = '18446744073709551615'
  const response = {
    success: true,
    summary: { total: 4, successful: 2, failed: 1, disabled: 1, elapsedMs: 20 },
    measurements: [
      row,
      {
        ...row,
        id: 'b',
        name: 'Traffic',
        operation: 'walk',
        oid: '1.3.2',
        truncated: true,
        results: [
          {
            oid: '1.3.2.1',
            rawValue: maximum,
            convertedValue: null,
            conversionError: 'Unsafe conversion',
          },
          { oid: '1.3.2.2', rawValue: 0, convertedValue: 0, unit: 'kB' },
          { oid: '1.3.2.3', rawValue: 'AP8=', convertedValue: 'AP8=', encoding: 'base64' },
        ],
      },
      { ...row, id: 'c', name: 'Voltage', status: 'failed', message: 'Timed out', results: [] },
      { ...row, id: 'd', name: 'Load', status: 'disabled', results: [] },
    ],
  }
  request.mockResolvedValueOnce(Response.json(response))
  await click('Run Test')
  expect(container.textContent).toContain('20 ms total')
  expect(table()?.textContent).toMatch(
    /Temperature.*25\.4 °C.*Traffic.*truncated.*Voltage.*Timed out.*Load.*Disabled/,
  )
  expect(table()?.textContent).not.toContain(maximum)
  await click('3 instances')
  for (const text of [
    '1.3.2.1',
    maximum,
    '—',
    'Unsafe conversion',
    '0 kB',
    'Binary (Base64) · AP8=',
  ])
    expect(table()?.textContent).toContain(text)
  await click('3 instances')
  expect(table()?.textContent).not.toContain(maximum)
  await selectDevice('second')
  expect(table()).toBeNull()
  request.mockResolvedValueOnce(
    Response.json({ success: false, error: 'missing-device' }, { status: 404 }),
  )
  await click('Run Test')
  expect(container.textContent).toContain('Device not found.')
  request.mockResolvedValueOnce(
    Response.json({
      success: true,
      summary: { total: 0, successful: 0, disabled: 0, failed: 0, elapsedMs: 1 },
      measurements: [],
    }),
  )
  await click('Run Test')
  expect(container.textContent).toContain('No measurements were returned.')
})
