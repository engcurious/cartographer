import { isUtf8 } from 'node:buffer'
import { type CollectionConfig, ValidationError } from 'payload'

import { isAdminUser } from '../access/isAdminUser'

function validateMIB(name: string, data: Buffer) {
  if (name.includes('.') && !/\.(mib|txt|my|asn1)$/i.test(name)) {
    return 'Upload a .mib, .txt, .my, .asn1 or extensionless MIB file.'
  }
  if (data.length > 2 * 1024 * 1024) return 'MIB files must be at most 2 MiB.'
  const text = data.toString('utf8')
  if (!isUtf8(data) || /(?![\t\r\n])\p{Cc}/u.test(text)) return 'Upload a UTF-8 text file.'

  // Check only the opening declaration, allowing leading ASN.1 comments.
  const source = text.replace(/--[^\r\n]*/g, '').trimStart()
  if (!/^[A-Za-z][\w-]*\s+DEFINITIONS\s*::=\s*BEGIN\b/.test(source)) {
    return 'Expected a MIB module declaration.'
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
      ({ operation, req: { file } }) => {
        if (!file || (operation !== 'create' && operation !== 'update')) return
        const message = validateMIB(file.name, file.data)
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
