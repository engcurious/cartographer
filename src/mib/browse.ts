import { lstat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Endpoint, PayloadRequest } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { readMIB } from './reader'
import type { MIBDiagnostic } from './types'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers })
}

export async function readLibraryMIB(req: PayloadRequest, id: string) {
  try {
    const doc = await req.payload.findByID({
      collection: 'mibs',
      id,
      req,
      overrideAccess: false,
      disableErrors: true,
      depth: 0,
      select: { filename: true },
    })
    if (!doc) return failure(404, 'MIB document not found.')

    const { filename } = doc
    const { upload, slug } = req.payload.collections.mibs.config
    if (!upload || !filename || basename(filename) !== filename) {
      return failure(404, 'MIB file not found.')
    }
    const libraryDir = resolve(upload.staticDir ?? slug)
    const path = join(libraryDir, filename)
    if (!(await lstat(path)).isFile()) return failure(404, 'MIB file not found.')

    const parsed = await readMIB(path, { libraryDir })
    return { filename, module: parsed }
  } catch (error) {
    const { code } = (error ?? {}) as Partial<MIBDiagnostic> | NodeJS.ErrnoException
    if (code === 'ENOENT') return failure(404, 'MIB file not found.')
    if (code === 'missing-dependency') {
      return failure(422, 'A required MIB is missing from the library. Upload it and try again.')
    }
    if (code === 'timeout') return failure(504, 'MIB parsing timed out.')
    if (code === 'limit') return failure(422, 'This MIB exceeds the reader’s resource limits.')
    if (code === 'invalid-module' || code === 'invalid-file') {
      return failure(422, 'This MIB file could not be parsed.')
    }
    return failure(500, 'Unable to read or parse this MIB file.')
  }
}

export const browseMIBEndpoint: Endpoint = {
  method: 'get',
  path: '/:id/browse',
  handler: async (req) => {
    if (!isAdminUser({ req })) return failure(403, 'Access denied.')
    const id = req.routeParams?.id
    if (typeof id !== 'string' || !id || req.searchParams.size) {
      return failure(400, 'Expected only a MIB document ID.')
    }

    const result = await readLibraryMIB(req, id)
    return result instanceof Response ? result : Response.json(result, { headers })
  },
}
