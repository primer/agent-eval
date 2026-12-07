import {randomUUID} from 'node:crypto'
import path from 'node:path'
import type {Host} from '../host'

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function syncDirectory(host: Host, directory: string): Promise<void> {
  const handle = await host.fs.promises.open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function writeImmutableFile(host: Host, filepath: string, contents: string): Promise<void> {
  const directory = path.dirname(filepath)
  const temporaryPath = path.join(directory, `.pending-${randomUUID()}`)
  const handle = await host.fs.promises.open(temporaryPath, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(contents, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    // A hard link publishes the complete file without replacing another writer's file.
    await host.fs.promises.link(temporaryPath, filepath)
    await syncDirectory(host, directory)
  } finally {
    await host.fs.promises.unlink(temporaryPath)
  }
}

async function mapConcurrent<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const entries = items.entries()
  const results: R[] = []
  const workers = Array.from({length: Math.min(8, items.length)}, async () => {
    for (const [index, item] of entries) {
      results[index] = await run(item)
    }
  })
  // Drain sibling work before returning a failure; no writes outlive the caller.
  const settled = await Promise.allSettled(workers)
  for (const result of settled) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
  return results
}

export {isFileSystemError, mapConcurrent, syncDirectory, writeImmutableFile}
