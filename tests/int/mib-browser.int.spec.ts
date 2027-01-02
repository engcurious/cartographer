import { ModalContainer, ModalProvider } from '@payloadcms/ui'
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

import { DeviceSelector, deviceOptionsURL } from '@/components/DeviceSelector'
import { MIBBrowserCell } from '@/components/MIBBrowser'

afterEach(() => vi.unstubAllGlobals())

it('loads only the open browser and discards closed or superseded requests', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  let finish!: (response: Response) => void
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  request.mockResolvedValueOnce(
    Response.json({
      filename: 'second.my',
      module: { name: 'SECOND-MIB', definitions: [] },
    }),
  )
  const tree = {
    filename: 'first.my',
    module: {
      name: 'FIRST-MIB',
      definitions: [
        { name: 'root', oid: '1.3' },
        { name: 'left', oid: '1.3.1', kind: 'branch' },
        { name: 'right', oid: '1.3.2' },
        { name: 'leftLeaf', oid: '1.3.1.1', kind: 'scalar', description: 'A leaf object' },
        { name: 'rightLeaf', oid: '1.3.2.1' },
        { name: 'typeOnly' },
      ],
    },
  }
  request.mockResolvedValueOnce(Response.json(tree))
  const devices = {
    docs: [
      { id: 'one', name: 'First', host: '192.0.2.1' },
      { id: 'two', name: 'Second', host: 'example.test' },
    ],
    nextPage: null,
  }
  for (let i = 0; i < 3; i++) request.mockResolvedValueOnce(Response.json(devices))
  request.mockResolvedValueOnce(Response.json(tree))
  request.mockResolvedValueOnce(Response.json({ error: 'MIB file not found.' }, { status: 404 }))

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const select = vi.fn()
  const cell = (id: string) =>
    createElement(MIBBrowserCell, { rowData: { id, filename: id + '.my' } })
  const dialog = () => container.querySelector('dialog')
  const treePanel = () => dialog()!.querySelector('[aria-label="OID tree"]')!
  const card = (title: string) =>
    dialog()!.querySelector(`section[aria-label="${title}"]`)!.textContent
  const details = () => card('OID Information')
  const prompt = 'Select an OID to view its information.'
  const close = () => act(async () => dialog()!.querySelector('button')!.click())
  try {
    await act(async () =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(
            ModalProvider,
            null,
            createElement('div', { onClick: select }, cell('first'), cell('second')),
            createElement(ModalContainer),
          ),
        ),
      ),
    )
    const [first, second] = container.querySelectorAll('button')
    expect(dialog()).toBeNull()
    expect(request).not.toHaveBeenCalled()

    await act(async () => first.click())
    expect(select).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toBe('/api/mibs/first/browse')
    expect(dialog()?.textContent).toContain('MIB Browser')
    expect(dialog()?.textContent).toContain('first.my')
    expect(dialog()?.textContent).toContain('Loading MIB')
    expect(
      Array.from(
        dialog()!.querySelectorAll('[aria-label="Object details"] h3'),
        (heading) => heading.textContent,
      ),
    ).toEqual(['OID Information', 'SNMP Response', 'Monitoring Profile'])
    await close()
    expect(dialog()).toBeNull()
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)

    await act(async () => second.click())
    await act(async () =>
      finish(
        Response.json({ filename: 'first.my', module: { name: 'FIRST-MIB', definitions: [{}] } }),
      ),
    )
    expect(request.mock.calls[1][0]).toBe('/api/mibs/second/browse')
    expect(dialog()?.textContent).toContain('SECOND-MIB')
    expect(dialog()?.textContent).toContain('0 definitions')
    expect(dialog()?.textContent).toContain('no browsable OIDs')
    expect(dialog()?.textContent).not.toContain('first.my')
    await close()

    await act(async () => first.click())
    expect(dialog()?.textContent).toContain('6 definitions')
    expect(dialog()?.textContent).not.toContain('typeOnly')
    expect(treePanel().querySelectorAll('code')).toHaveLength(3)
    expect(details()).toContain(prompt)
    expect(card('SNMP Response')).toContain('Select an OID and a device to view the SNMP response.')
    expect(card('Monitoring Profile')).toContain('Select an OID to create a measurement.')
    expect(request).toHaveBeenCalledTimes(3)
    const choose = async (index: number) => {
      const input = dialog()!.querySelector('[role=combobox]')!
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      })
      const options = dialog()!.querySelectorAll<HTMLElement>('[role=option]')
      await act(async () => options[index].click())
    }
    vi.useFakeTimers()
    await choose(0)
    expect(dialog()?.textContent).toContain('First (192.0.2.1)')
    expect(card('SNMP Response')).toContain('Select an OID to view the SNMP response.')
    await choose(1)
    expect(dialog()?.textContent).toContain('Second (example.test)')
    // Payload swaps the clear button for a debounced loading indicator.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('.clear-indicator')!.click())
    expect(dialog()?.textContent).toContain('Select a device')
    await choose(0)
    expect(request).toHaveBeenCalledTimes(6)
    const [left, right] = dialog()!.querySelectorAll<HTMLButtonElement>(
      'button[aria-expanded=false]',
    )
    const selectObject = (name: string) => {
      const buttons = treePanel().querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
      const button = Array.from(buttons).find((item) => item.textContent === name)!
      act(() => button.click())
      expect(button.getAttribute('aria-pressed')).toBe('true')
    }
    selectObject('left')
    expect(card('SNMP Response')).toContain('This object does not support SNMP queries.')
    expect(card('Monitoring Profile')).toContain('This object cannot be added as a measurement.')
    expect(details()).toContain('Branch')
    expect(left.getAttribute('aria-expanded')).toBe('false')
    act(() => left.click())
    expect(details()).toContain('Branch')
    selectObject('leftLeaf')
    expect(details()).toContain('A leaf object')
    expect(left.getAttribute('aria-expanded')).toBe('true')
    expect(treePanel().querySelectorAll('button[aria-pressed=true]')).toHaveLength(1)
    expect(dialog()?.textContent).toContain('leftLeaf')
    expect(dialog()?.textContent).not.toContain('rightLeaf')
    act(() => right.click())
    act(() => left.click())
    expect(treePanel().textContent).not.toContain('leftLeaf')
    expect(details()).toContain('A leaf object')
    expect(dialog()?.textContent).toContain('rightLeaf')
    const input = treePanel().querySelector('input')!
    const search = (value: string) => {
      input.setRangeText(value, 0, input.value.length)
      act(() => {
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    search('right')
    expect(details()).toContain('A leaf object')
    expect(treePanel().textContent).not.toContain('leftLeaf')
    selectObject('rightLeaf')
    expect(details()).toContain('1.3.2.1')
    search('A leaf object')
    expect(treePanel().textContent).toContain('No matching objects found.')
    expect(details()).toContain('1.3.2.1')
    search('')
    expect(treePanel().querySelector('[aria-pressed=true]')?.textContent).toBe('rightLeaf')
    expect(details()).toContain('1.3.2.1')
    search('leftLeaf')
    expect(request).toHaveBeenCalledTimes(6)
    expect(dialog()?.textContent).toContain('First (192.0.2.1)')
    await close()

    await act(async () => first.click())
    expect(dialog()?.textContent).toContain('Select a device')
    expect(treePanel().querySelector('input')?.value).toBe('')
    expect(treePanel().querySelectorAll('code')).toHaveLength(3)
    expect(details()).toContain(prompt)
    await close()

    await act(async () => second.click())
    expect(request).toHaveBeenCalledTimes(8)
    expect(dialog()?.textContent).toContain('MIB file not found.')
    expect(details()).toContain(prompt)
    expect(dialog()?.textContent).not.toContain('SECOND-MIB')
    await close()
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  }
})

it('pages device choices, debounces searches and ignores late or failed requests', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const device = (id: string) => ({ id, name: 'Switch-' + id, host: '192.0.2.' + id })
  const page = (ids: string[], nextPage: number | null = null) =>
    Response.json({ docs: ids.map(device), nextPage })
  const onChange = vi.fn()
  const choices = () =>
    Array.from(document.querySelectorAll('[role=option]'), (option) => option.textContent)
  const scroll = () =>
    act(async () => {
      document.querySelector('[role=listbox]')!.dispatchEvent(new Event('scroll'))
    })

  try {
    vi.useFakeTimers()
    await act(async () => root.render(createElement(DeviceSelector, { onChange })))
    const input = container.querySelector<HTMLInputElement>('[role=combobox]')!
    const type = (term: string) =>
      act(async () => {
        input.setRangeText(term, 0, input.value.length)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const wait = (ms = 300) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(page(['1', '2'], 2))
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(choices()).toEqual(['Switch-1 (192.0.2.1)', 'Switch-2 (192.0.2.2)'])
    request.mockResolvedValueOnce(page(['2', '3']))
    await scroll()
    expect(request.mock.calls[1][0]).toContain('page=2')
    expect(choices()).toHaveLength(3)
    await scroll()
    expect(request).toHaveBeenCalledTimes(2)

    let finish!: (response: Response) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await type('s')
    await wait(200)
    await type('  switch  ')
    await wait(299)
    expect(request).toHaveBeenCalledTimes(2)
    await wait(1)
    expect(request.mock.calls[2][0]).toBe(deviceOptionsURL('switch', 1))
    request.mockResolvedValueOnce(page(['9']))
    await type('9')
    expect(request.mock.calls[2][1]?.signal?.aborted).toBe(true)
    await wait()
    await act(async () => finish(page(['1'])))
    expect(choices()).toEqual(['Switch-9 (192.0.2.9)'])

    request.mockResolvedValueOnce(new Response('private error', { status: 500 }))
    await type('fail')
    await wait()
    await wait(250) // Payload delays loading indicator changes.
    expect(document.body.textContent).toContain('Unable to load devices.')
    expect(document.body.textContent).not.toContain('private error')
    request.mockResolvedValueOnce(page([]))
    await type('missing')
    await wait()
    await wait(250) // Payload delays loading indicator changes.
    expect(document.body.textContent).toContain('No matching devices.')
    request.mockResolvedValueOnce(page(['1']))
    await type('')
    expect(request.mock.calls.at(-1)?.[0]).toBe(deviceOptionsURL('', 1))
    expect(choices()).toHaveLength(1)
    request.mockReturnValueOnce(new Promise(() => {}))
    await type('pending')
    await wait()
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  }
  expect(request.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true)
})

it('shows automatic GET and manual SNMP Walk below the metadata and ignores superseded responses', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const scalar = {
    name: 'model',
    oid: '1.3.1',
    kind: 'scalar',
    access: 'read-only',
    description: 'Device model',
  }
  const column = {
    name: 'outlet',
    oid: '1.3.2',
    kind: 'column',
    access: 'read-write',
    description: 'Outlet state',
  }
  const mib = { name: 'EXAMPLE', definitions: [scalar, column] }
  request.mockResolvedValueOnce(Response.json({ filename: 'demo.mib', module: mib }))
  const devices = { docs: [{ id: 'ups', name: 'UPS', host: 'ups.example' }] }
  request.mockResolvedValueOnce(Response.json(devices))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const panel = () => container.querySelector('[aria-label="Object details"]')!
  const click = (name: string) =>
    act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent === name)!
        .click()
    })
  try {
    await act(async () =>
      root.render(
        createElement(
          ModalProvider,
          null,
          createElement(MIBBrowserCell, { rowData: { id: 'mib', filename: 'demo.mib' } }),
          createElement(ModalContainer),
        ),
      ),
    )
    await click('Browse')
    await click('model')
    const response = () => panel().querySelector('[aria-label="SNMP Response"]')!
    expect(response().textContent).toContain('Select a device to view the SNMP response.')
    expect(panel().querySelector('[aria-label="Monitoring Profile"]')?.textContent).toContain(
      'Add to Profile',
    )
    await act(async () => {
      container
        .querySelector('[role=combobox]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLElement>('[role=option]')!.click())
    expect(request).toHaveBeenCalledTimes(2)
    let finish!: (value: Response) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await click('model')
    await click('model')
    expect(panel().textContent).toMatch(/DescriptionDevice model.*Querying device/)
    expect(panel().textContent).not.toContain('Add Measurement')
    expect(panel().textContent).toContain('Add to Profile')
    expect(container.querySelectorAll('[role=combobox]')).toHaveLength(1)
    expect(request).toHaveBeenCalledTimes(3)
    const [url, init] = request.mock.calls[2]
    expect(url).toBe('/api/devices/ups/query-oid')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({
      mibId: 'mib',
      objectName: 'model',
      oid: scalar.oid,
      operation: 'get',
    })
    await click('outlet')
    expect(init?.signal?.aborted).toBe(true)
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(
      Response.json({
        success: true,
        operation: 'walk',
        results: [],
        elapsedMs: 2,
        truncated: true,
      }),
    )
    await click('SNMP Walk')
    expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
      mibId: 'mib',
      objectName: 'outlet',
      oid: column.oid,
      operation: 'walk',
    })
    await act(async () => finish(Response.json({ success: false, error: 'timeout' })))
    expect(panel().textContent).toMatch(
      /DescriptionOutlet state.*SNMP Walk.*WALK returned 0 instances/,
    )
    expect(container.querySelector('table')).toBeNull()
    expect(container.textContent).toContain('Results truncated')
    expect(container.textContent).not.toContain('timed out')
    request.mockResolvedValueOnce(
      Response.json(
        {
          success: false,
          error: 'oid',
          operation: 'get',
          elapsedMs: 3,
          truncated: false,
          results: [
            {
              oid: scalar.oid + '.0',
              type: 'NoSuchInstance',
              value: null,
              error: 'NoSuchInstance',
            },
          ],
        },
        { status: 502 },
      ),
    )
    await click('model')
    expect(response().textContent).toContain('unavailable')
    expect(container.textContent).toContain('Unavailable')
    expect(container.textContent).toContain(scalar.oid + '.0')
    expect(container.textContent).not.toContain('Results truncated')
    request.mockResolvedValueOnce(
      Response.json({
        success: true,
        operation: 'get',
        results: [{ oid: scalar.oid + '.0', type: 'OctetString', value: 'UPS 1000' }],
        elapsedMs: 5,
        truncated: false,
      }),
    )
    await click('model')
    expect(panel().textContent).toMatch(
      /DescriptionDevice model.*GET succeeded.*UPS 1000.*model\.0.*1\.3\.1\.0/,
    )
    expect(request).toHaveBeenCalledTimes(6)
    await click('outlet')
    expect(container.textContent).not.toContain('UPS 1000')
    expect(request).toHaveBeenCalledTimes(6)
    request.mockResolvedValueOnce(
      Response.json({
        success: true,
        operation: 'walk',
        results: [{ oid: column.oid + '.1', type: 'Integer', value: 42 }],
        elapsedMs: 4,
        truncated: false,
      }),
    )
    await click('SNMP Walk')
    expect(panel().textContent).toMatch(
      /DescriptionOutlet state.*SNMP Walk.*WALK returned 1 instance.*outlet\.1.*42/,
    )
    expect(response().querySelector('table')).not.toBeNull()
    request.mockReturnValueOnce(new Promise(() => {}))
    await click('model')
    await act(async () => container.querySelector<HTMLButtonElement>('dialog button')!.click())
    expect(request.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('reviews one standalone measurement without a device, cancels and retries a failed save', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: String })
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const definitions = [
    { module: 'TEST', name: 'root', kind: 'branch', oid: '1.3' },
    { module: 'TEST', name: 'sysUpTime', kind: 'scalar', oid: '1.3.1', access: 'read-only' },
    {
      module: 'TEST',
      name: 'portState',
      syntax: 'Counter64',
      kind: 'column',
      oid: '1.3.2',
      access: 'read-only',
      enumeration: { '0': 'off' },
    },
  ]
  request.mockResolvedValueOnce(Response.json({ module: { name: 'TEST', definitions } }))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const button = (name: string) =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent === name)
  const click = (name: string) => act(async () => button(name)!.click())
  const field = (name: string) =>
    container.querySelector<HTMLInputElement>(`form [name="${name}"]`)!
  try {
    await act(async () =>
      root.render(
        createElement(
          ModalProvider,
          null,
          createElement(MIBBrowserCell, { rowData: { id: 'demo', filename: 'demo.mib' } }),
          createElement(ModalContainer),
        ),
      ),
    )
    await click('Browse')
    await click('root')
    expect(button('Add to Profile')).toBeUndefined()
    await click('sysUpTime')
    await click('Add to Profile')
    expect(field('oid').value).toBe('1.3.1.0')
    expect(field('multiplier').value).toBe('1')
    expect(field('offset').value).toBe('0')
    expect(field('unit').value).toBe('')
    expect(button('Add Measurement')!.disabled).toBe(true)
    await click('Cancel')
    expect(request).toHaveBeenCalledTimes(1)
    await click('portState')
    await click('Add to Profile')
    expect(container.querySelector('form')?.textContent).toContain('Counter')
    expect(field('multiplier').value).toBe('1')
    expect(field('offset')).toBeNull()
    expect(field('unit')).toBeTruthy()
    const type = container.querySelector<HTMLInputElement>('form [aria-label="Metric Type"]')!
    await act(async () => {
      type.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    const override = Array.from(container.querySelectorAll<HTMLElement>('[role=option]')).find(
      (item) => item.textContent === 'OctetString',
    )
    await act(async () => override!.click())
    expect(field('multiplier')).toBeNull()
    expect(field('offset')).toBeNull()
    expect(field('unit')).toBeNull()
    const select = container.querySelector<HTMLInputElement>('form [role=combobox]')!
    request.mockResolvedValueOnce(Response.json({ docs: [{ id: 'core', name: 'Core switches' }] }))
    await act(async () => {
      select.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLElement>('[role=option]')!.click())
    act(() => {
      field('metricName').setRangeText('updated', 0, field('metricName').value.length)
      field('metricName').dispatchEvent(new Event('input', { bubbles: true }))
    })
    request.mockResolvedValueOnce(
      Response.json(
        { errors: [{ data: { errors: [{ message: 'Metric already used.' }] } }] },
        { status: 400 },
      ),
    )
    await click('Add Measurement')
    expect(container.textContent).toContain('Metric already used.')
    expect(field('metricName').value).toBe('updated')
    expect(container.textContent).toContain('Core switches')
    expect(request.mock.calls[2][0]).toBe('/api/monitoring-profiles/core/measurements')
    expect(request.mock.calls[2][1]?.method).toBe('POST')
    expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toMatchObject({
      name: 'portState',
      metricName: 'updated',
      enabled: true,
      oid: '1.3.2',
      operation: 'walk',
      metricType: 'OctetString',
      mibMetadata: { name: 'portState', syntax: 'Counter64', enumeration: { '0': 'off' } },
    })
    let finish!: (response: Response) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await click('Add Measurement')
    expect(button('Add Measurement')!.disabled).toBe(true)
    await click('Add Measurement')
    expect(request).toHaveBeenCalledTimes(4)
    await act(async () => finish(Response.json({ name: 'Core switches' })))
    expect(container.querySelector('form')).toBeNull()
    expect(button('portState')!.getAttribute('aria-pressed')).toBe('true')
    expect(button('Add to Profile')).toBeDefined()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
