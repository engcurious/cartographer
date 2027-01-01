import { ModalContainer, ModalProvider } from '@payloadcms/ui'
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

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
        { name: 'left', oid: '1.3.1' },
        { name: 'right', oid: '1.3.2' },
        { name: 'leftLeaf', oid: '1.3.1.1' },
        { name: 'rightLeaf', oid: '1.3.2.1' },
        { name: 'typeOnly' },
      ],
    },
  }
  request.mockResolvedValueOnce(Response.json(tree))
  request.mockResolvedValueOnce(Response.json(tree))
  request.mockResolvedValueOnce(Response.json({ error: 'MIB file not found.' }, { status: 404 }))

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const select = vi.fn()
  const cell = (id: string) =>
    createElement(MIBBrowserCell, { rowData: { id, filename: id + '.my' } })
  const dialog = () => container.querySelector('dialog')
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
    expect(dialog()?.querySelectorAll('code')).toHaveLength(3)
    const [left, right] = dialog()!.querySelectorAll<HTMLButtonElement>(
      'button[aria-expanded=false]',
    )
    act(() => left.click())
    expect(dialog()?.textContent).toContain('leftLeaf')
    expect(dialog()?.textContent).not.toContain('rightLeaf')
    act(() => right.click())
    act(() => left.click())
    expect(dialog()?.textContent).not.toContain('leftLeaf')
    expect(dialog()?.textContent).toContain('rightLeaf')
    expect(request).toHaveBeenCalledTimes(3)
    await close()

    await act(async () => first.click())
    expect(dialog()?.querySelectorAll('code')).toHaveLength(3)
    await close()

    await act(async () => second.click())
    expect(request).toHaveBeenCalledTimes(5)
    expect(dialog()?.textContent).toContain('MIB file not found.')
    expect(dialog()?.textContent).not.toContain('SECOND-MIB')
    await close()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
