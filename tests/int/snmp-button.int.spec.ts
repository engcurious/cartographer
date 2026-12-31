import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TestSNMPButton } from '@/components/TestSNMPButton'

const form = vi.hoisted(() => ({
  role: 'admin',
  id: 'device-id',
  operation: 'update',
  assigned: true,
  modified: false,
  processing: false,
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@payloadcms/ui', async (importOriginal) => {
  const { Button } = await importOriginal<typeof import('@payloadcms/ui')>()
  return {
    Button,
    toast,
    useAuth: () => ({ user: { collection: 'users', role: form.role } }),
    useDocumentInfo: () => ({ id: form.id }),
    useOperation: () => form.operation,
    useFormFields: (select: (state: unknown[]) => unknown) =>
      select([{ snmpCredential: { value: form.assigned ? 'profile-id' : null } }]),
    useFormModified: () => form.modified,
    useFormProcessing: () => form.processing,
  }
})

const request = vi.fn<typeof fetch>()
let root: Root
let container: HTMLFormElement

function render() {
  act(() => root.render(createElement(TestSNMPButton)))
  return container.querySelector('button')
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', request)
  Object.assign(form, {
    role: 'admin',
    id: 'device-id',
    operation: 'update',
    assigned: true,
    modified: false,
    processing: false,
  })
  container = document.createElement('form')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('Test SNMP device control', () => {
  it.each([{ role: 'user' }, { operation: 'create' }, { id: '' }])(
    'hides the action (#%#)',
    (state) => {
      Object.assign(form, state)
      expect(render()).toBeNull()
    },
  )

  it.each([{ assigned: false }, { modified: true }, { processing: true }])(
    'disables testing until the device has saved credentials (#%#)',
    (state) => {
      Object.assign(form, state)
      const button = render()!
      expect(button.disabled).toBe(true)
      button.click()
      expect(request).not.toHaveBeenCalled()
    },
  )

  it('posts only the ID, prevents double clicks and never submits the form', async () => {
    const submit = vi.fn()
    container.addEventListener('submit', submit)
    let finish!: (value: Response) => void
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const button = render()!
    expect(button.textContent).toBe('Test SNMP')
    expect(button.type).toBe('button')
    act(() => {
      button.click()
      button.click()
    })
    expect(button.disabled).toBe(true)
    expect(button.querySelector('.btn__loading')).not.toBeNull()
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/devices/device-id/test-snmp', {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect(submit).not.toHaveBeenCalled()
    await act(async () => finish(Response.json({ success: true, elapsedMs: 42 })))
    expect(toast.success).toHaveBeenCalledWith('SNMP connection successful (42 ms).')
    expect(button.disabled).toBe(false)
  })

  it.each([
    ['timeout', 'timed out'],
    ['authentication', 'authentication or privacy'],
    ['oid', 'unsupported or inaccessible'],
    ['denied', 'Access denied'],
    ['missing-credentials', 'Assign SNMP credentials'],
    ['host', 'host is invalid'],
    ['destination', 'outside the allowed'],
    ['configuration', 'configuration'],
    ['network', 'network or session'],
    ['unknown-sensitive-data', 'SNMP test failed.'],
  ])('shows a safe notification for %s', async (error, expected) => {
    request.mockResolvedValueOnce(
      Response.json({ success: false, error, message: 'raw error' }, { status: 502 }),
    )
    const button = render()!
    await act(async () => button.click())
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(expected))
    expect(JSON.stringify(toast.error.mock.calls)).not.toMatch(/raw error|sensitive-data/)
    expect(button.disabled).toBe(false)
  })

  it('recovers from browser network failures', async () => {
    request.mockRejectedValueOnce(new Error('private detail'))
    const button = render()!
    await act(async () => button.click())
    expect(toast.error).toHaveBeenCalledWith('Could not reach the server to test SNMP.')
    expect(button.disabled).toBe(false)
  })
})
