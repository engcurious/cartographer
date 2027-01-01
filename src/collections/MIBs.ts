import { isUtf8 } from 'node:buffer'
import { type CollectionConfig, type File, type PayloadRequest, ValidationError } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { readMIB } from '../mib/reader'
import { MAX_MIB_BYTES } from '../mib/types'

async function validateMIB({ name, data }: File, req: PayloadRequest) {
  if (name.includes('.') && !/\.(mib|txt|my|asn1)$/i.test(name)) {
    return 'Upload a .mib, .txt, .my, .asn1 or extensionless MIB file.'
  }
  if (data.length > MAX_MIB_BYTES) return 'MIB files must be at most 2 MiB.'
  if (!isUtf8(data) || /(?![\t\r\n])\p{Cc}/u.test(data.toString('utf8')))
    return 'Upload a UTF-8 text file.'

  try {
    await readMIB(data)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'missing-dependency') {
      req.payload.logger.warn('MIB validation incomplete because an imported module is missing.')
      return
    }
    if (code === 'timeout') return 'MIB validation timed out.'
    if (code === 'limit') return 'This MIB exceeds the reader’s resource limits.'
    if (code === 'missing-symbol') return 'An imported symbol is missing from its module.'
    if (code === 'invalid-oid') return 'The MIB contains an invalid or unresolved OID.'
    if (code === 'invalid-file') return 'The MIB reader could not read or parse this file.'
    if (code === 'invalid-module' || code === 'conflict') {
      return 'Upload a complete, valid MIB module.'
    }
    return 'MIB validation failed. Please try again.'
  }
}

export const MIBs: CollectionConfig = {
  slug: 'mibs',
  labels: { singular: 'MIB', plural: 'MIB Library' },
  admin: {
    group: 'Configuration',
    hidden: ({ user }) => user?.role !== 'admin',
    useAsTitle: 'filename',
  },
  access: {
    create: isAdminUser,
    read: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  versions: false,
  upload: {
    pasteURL: false,
    focalPoint: false,
    modifyResponseHeaders: ({ headers }) => {
      headers.set('Cache-Control', 'private, no-store')
      headers.set('X-Content-Type-Options', 'nosniff')
    },
  },
  hooks: {
    beforeOperation: [
      async ({ operation, overrideAccess, req }) => {
        const { file } = req
        if (!file || (operation !== 'create' && operation !== 'update')) return
        // Payload runs this hook before access control. Skip parsing requests it will deny.
        if (!overrideAccess && !isAdminUser({ req })) return
        const message = await validateMIB(file, req)
        if (message) throw new ValidationError({ errors: [{ path: 'file', message }] })
        // Browsers and local file paths often supply a generic or missing MIME type for MIBs.
        file.mimetype = 'text/plain'
      },
    ],
  },
  fields: [
    { name: 'description', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
  ],
}
