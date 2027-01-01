import { fork } from 'node:child_process'
import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import type { MIBDiagnostic, MIBModule } from './types'

type ReadOptions = { dependencies?: readonly string[]; timeoutMs?: number }

/** Only pass absolute paths selected by trusted server code, never client-supplied paths.
 * Dependencies must be in load order. Failures reject with a serializable MIBDiagnostic.
 */
export async function readMIB(
  filePath: string,
  { dependencies = [], timeoutMs = 5000 }: ReadOptions = {},
): Promise<MIBModule> {
  if (
    dependencies.length > 16 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000
  ) {
    throw {
      code: 'limit',
      message: 'Invalid dependency count or time limit.',
    } satisfies MIBDiagnostic
  }
  const files = [...dependencies, filePath]
  if (files.some((file) => !isAbsolute(file) || file.includes('\0') || /^[/\\]{2}/.test(file))) {
    throw {
      code: 'invalid-file',
      message: 'Expected local absolute MIB paths.',
    } satisfies MIBDiagnostic
  }

  const failed: MIBDiagnostic = { code: 'worker-failed', message: 'MIB reader could not complete.' }
  try {
    await using directory = await mkdtempDisposable(join(tmpdir(), 'cartographer-mib-'))
    return await new Promise<MIBModule>((resolve, reject) => {
      const child = fork(join(process.cwd(), 'src/mib/worker.ts'), files, {
        cwd: directory.path,
        env: { NODE_ENV: 'production' },
        execArgv: ['--max-old-space-size=128'],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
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
