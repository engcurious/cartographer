import { fork } from 'node:child_process'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { MAX_MIB_DEPENDENCIES, type MIBDiagnostic, type MIBModule } from './types'

type ReadOptions = {
  dependencies?: readonly string[]
  libraryDir?: string
  excludeFilename?: string
  rejectDuplicate?: boolean
  timeoutMs?: number
}

/** Pass uploaded bytes or absolute paths selected by trusted server code, never client-supplied paths.
 * Explicit dependencies take precedence over files in the trusted library directory.
 * Failures reject with a serializable MIBDiagnostic.
 */
export async function readMIB(
  input: string | Buffer,
  {
    dependencies = [],
    libraryDir,
    excludeFilename,
    rejectDuplicate,
    timeoutMs = 5000,
  }: ReadOptions = {},
): Promise<MIBModule> {
  if (
    dependencies.length > MAX_MIB_DEPENDENCIES ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000
  ) {
    throw {
      code: 'limit',
      message: 'Invalid dependency count or time limit.',
    } satisfies MIBDiagnostic
  }
  const files = [...dependencies]
  if (typeof input === 'string') files.push(input)
  const paths = libraryDir === undefined ? files : [...files, libraryDir]
  if (paths.some((file) => !isAbsolute(file) || file.includes('\0') || /^[/\\]{2}/.test(file))) {
    throw {
      code: 'invalid-file',
      message: 'Expected local absolute MIB paths.',
    } satisfies MIBDiagnostic
  }

  const failed: MIBDiagnostic = { code: 'worker-failed', message: 'MIB reader could not complete.' }
  try {
    await using directory = await mkdtempDisposable(join(tmpdir(), 'cartographer-mib-'))
    if (typeof input !== 'string') {
      // The worker can use this private snapshot directly, without the client filename.
      await writeFile(join(directory.path, 'upload.mib'), input)
      files.push('upload.mib')
    }
    return await new Promise<MIBModule>((resolve, reject) => {
      const child = fork(
        /* turbopackIgnore: true */ join(process.cwd(), 'src/mib/worker.ts'),
        files,
        {
          cwd: directory.path,
          env: {
            NODE_ENV: 'production',
            MIB_LIBRARY_DIR: libraryDir,
            MIB_EXCLUDE_FILENAME: excludeFilename,
            MIB_REJECT_DUPLICATE: rejectDuplicate ? '1' : undefined,
          },
          execArgv: ['--max-old-space-size=128'],
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      )
      let result: MIBModule | undefined
      let error: MIBDiagnostic | undefined
      const timer = setTimeout(() => {
        error = { code: 'timeout', message: 'MIB parsing timed out.' }
        child.kill('SIGKILL')
      }, timeoutMs)
      child.on('error', () => {
        error ??= failed
      })
      child.once('message', (reply: { module?: MIBModule; error?: MIBDiagnostic }) => {
        result = reply.module
        error ??= reply.error
      })
      // Wait for the process and IPC channel to close before removing its snapshots.
      child.once('close', (code) => {
        clearTimeout(timer)
        if (code === 0 && result && !error) resolve(result)
        else reject(error ?? failed)
      })
    })
  } catch (error) {
    throw error instanceof Error ? failed : error
  }
}
