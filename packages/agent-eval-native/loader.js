import {existsSync} from 'node:fs'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

export function platformSuffix(platform = process.platform, arch = process.arch, report = process.report) {
  if (!['x64', 'arm64'].includes(arch)) {
    throw new Error(`Unsupported native architecture: ${platform}-${arch}`)
  }
  if (platform === 'darwin') return `darwin-${arch}`
  if (platform === 'win32') return `win32-${arch}-msvc`
  if (platform === 'linux') {
    if (!report || typeof report.getReport !== 'function') {
      throw new Error('Cannot determine Linux libc: process.report is unavailable')
    }
    const {header} = report.getReport()
    return `linux-${arch}-${header.glibcVersionRuntime ? 'gnu' : 'musl'}`
  }
  throw new Error(`Unsupported native platform: ${platform}-${arch}`)
}

export function loadNative(name, directory) {
  const suffix = platformSuffix()
  const require = createRequire(directory)
  const filename = `${name}.${suffix}.node`
  const local = new URL(`./dist/${filename}`, directory)
  // Never hide a broken local build by falling back to a different binary.
  if (existsSync(local)) return require(fileURLToPath(local))
  const dependency = `@primer/${name}-${suffix}`
  try {
    return require(dependency)
  } catch (cause) {
    throw new Error(
      `Unable to load ${dependency}. Build the native package locally or install its platform optional dependency. TODO: prebuilt binary publication.`,
      {cause},
    )
  }
}
