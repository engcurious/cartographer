import { isUtf8 } from 'node:buffer'
import { resolve } from 'node:path'
import { type CollectionConfig, type File, type PayloadRequest, ValidationError } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { browseMIBEndpoint } from '../mib/browse'
import { readMIB } from '../mib/reader'
import { MAX_MIB_BYTES, type MIBDiagnostic } from '../mib/types'

// Keep filename allocation, discovery and storage together for concurrent requests in this process.
let activeUpload: { req: PayloadRequest; done: Promise<void>; finish: () => void } | undefined

async function beginUpload(req: PayloadRequest) {
  while (activeUpload) await activeUpload.done
  let release!: () => void
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  // Local API exceptions outside our hooks don't run Payload's HTTP afterError hook.
  const timer = setTimeout(() => finishUpload({ req }), 30_000).unref()
  activeUpload = {
    req,
    done,
    finish: () => {
      clearTimeout(timer)
      release()
    },
  }
}

function finishUpload({ req }: { req: PayloadRequest }) {
  if (activeUpload?.req !== req) return
  activeUpload.finish()
  activeUpload = undefined
}

function rejectUpload(message: string): never {
  const error = new ValidationError({ errors: [{ path: 'file', message }] })
  // Payload's bulk uploader displays the top-level message in its error toast.
  error.message = message
  throw error
}

function validateFile({ name, data }: File) {
  if (name.includes('.') && !/\.(mib|txt|my|asn1)$/i.test(name)) {
    return 'Upload a .mib, .txt, .my, .asn1 or extensionless MIB file.'
  }
  if (data.length > MAX_MIB_BYTES)
    return `MIB files must be at most ${MAX_MIB_BYTES / (1024 * 1024)} MiB.`
  if (!isUtf8(data) || /(?![\t\r\n])\p{Cc}/u.test(data.toString('utf8')))
    return 'Upload a UTF-8 text file.'
}

async function validateMIB(
  data: Buffer,
  req: PayloadRequest,
  libraryDir: string,
  excludeFilename?: string,
) {
  try {
    await readMIB(data, { libraryDir, excludeFilename, rejectDuplicate: true })
  } catch (error) {
    const { code, message } = (error ?? {}) as Partial<MIBDiagnostic>
    if (code === 'missing-dependency') {
      req.payload.logger.warn(`MIB validation incomplete. ${message}`)
      return
    }
    if (code === 'timeout') return 'MIB validation timed out.'
    if (code === 'limit') return 'This MIB exceeds the reader’s resource limits.'
    if (code === 'conflict' && message) return message
    if (code === 'missing-symbol') return 'An imported symbol is missing from its module.'
    if (code === 'invalid-oid') return 'The MIB contains an invalid or unresolved OID.'
    if (code === 'invalid-file') return 'The MIB reader could not read or parse this file.'
    if (code === 'invalid-module') return 'Upload a complete, valid MIB module.'
    return 'MIB validation failed. Please try again.'
  }
}

const hideColumn = { disabled: { column: true } }

export const MIBs: CollectionConfig = {
  slug: 'mibs',
  labels: { singular: 'MIB', plural: 'MIB Library' },
  admin: {
    group: 'Configuration',
    hidden: ({ user }) => user?.role !== 'admin',
    useAsTitle: 'filename',
    defaultDocumentLayout: 'table',
    defaultColumns: ['filename', 'description', 'filesize', 'createdBy', 'updatedAt', 'browse'],
  },
  access: {
    create: isAdminUser,
    read: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  endpoints: [browseMIBEndpoint],
  disableDuplicate: true,
  versions: false,
  upload: {
    displayPreview: false,
    pasteURL: false,
    focalPoint: false,
    modifyResponseHeaders: ({ headers }) => {
      headers.set('Cache-Control', 'private, no-store')
      headers.set('X-Content-Type-Options', 'nosniff')
    },
  },
  hooks: {
    beforeOperation: [
      ({ operation, overrideAccess, req }) => {
        const { file } = req
        if (!file || (operation !== 'create' && operation !== 'update')) return
        // Payload checks access after this hook.
        if (!overrideAccess && !isAdminUser({ req })) return
        const message = validateFile(file)
        if (message) rejectUpload(message)
        // Browsers and local file paths often supply a generic or missing MIME type for MIBs.
        file.mimetype = 'text/plain'
        return beginUpload(req)
      },
    ],
    beforeValidate: [
      async ({ collection, operation, originalDoc, req }) => {
        if (!req.file || operation === 'validate' || !collection.upload) return
        // Payload supplies the previous filename here, before it replaces any stored bytes.
        const directory = resolve(collection.upload.staticDir ?? collection.slug)
        const message = await validateMIB(req.file.data, req, directory, originalDoc?.filename)
        if (message) {
          finishUpload({ req })
          rejectUpload(message)
        }
      },
    ],
    afterOperation: [finishUpload],
    afterError: [finishUpload],
  },
  fields: [
    {
      name: 'browse',
      type: 'ui',
      label: 'MIB Browser',
      admin: {
        disabled: { filter: true, groupBy: true },
        components: { Cell: '/components/MIBBrowser#MIBBrowserCell' },
      },
    },
    { name: 'description', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
    { name: 'url', type: 'text', admin: hideColumn },
    { name: 'thumbnailURL', type: 'text', admin: hideColumn },
    { name: 'mimeType', type: 'text', admin: hideColumn },
    { name: 'width', type: 'number', admin: hideColumn },
    { name: 'height', type: 'number', admin: hideColumn },
    // Payload supplies the original file fields when merging upload configuration.
    { name: 'original', type: 'group', admin: hideColumn, fields: [] },
  ],
}
