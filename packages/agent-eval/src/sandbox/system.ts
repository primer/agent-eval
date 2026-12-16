import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {Readable, Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {glob} from 'glob'
import type {Headers} from 'tar-fs'
import tarStream from 'tar-stream'
import * as z from 'zod/mini'
import {McpConfigFileSchema} from '../mcp-config'
import type {McpConfigFile} from '../mcp-config'
import {
  AGENT_INSTRUCTIONS_PATH,
  CONTAINER_WORKDIR,
  COPILOT_PLUGIN_SOURCES_DIR,
  CUSTOM_AGENTS_DIR,
  DEFAULT_DOCKER_IMAGE,
  MCP_CONFIG_PATH,
  NODE_USER,
  SANDBOX_GID,
  SANDBOX_UID,
  SKILLS_DIR,
} from './constants'
import type {
  AgentSkillFile,
  AgentSkillOptions,
  AgentSkillWrittenFile,
  CommandResult,
  CopilotPluginConfig,
  CopilotPluginSource,
  CopyOptions,
  CustomAgentFile,
  CustomAgentOptions,
  CustomAgentWrittenFile,
  DownloadOptions,
  McpServerConfig,
  RunOptions,
  Sandbox,
  SandboxCreateOptions,
  SandboxGlobOptions,
} from './types'
import {DefaultHost, type Host} from '../host'
import {VirtualSandbox} from './virtual'
import {resolveContainerPath} from './path'
import {debug, info, warn} from '../logger'
import {createContainer, removeContainer, exec, getContainerWritableLayerBytes, type RunningContainer} from '../docker'
import {getSandboxBaseImage} from './images/sandbox'
import {globInContainer} from './glob'

const DEFAULT_MCP_CONFIG: McpConfigFile = {
  mcpServers: {},
}

// With cgroup v2, Docker gives each container a private cgroup namespace
// rooted here
const CGROUP_DIR = '/sys/fs/cgroup'

const RESOURCE_USAGE_TIMEOUT_MS = 10_000

/**
 * Parses a cgroup byte count. Returns `undefined` for missing files and for
 * `max`, which means the value is unlimited.
 */
function parseByteCount(value: string | undefined): number | undefined {
  const trimmed = value?.trim()
  if (trimmed === undefined || !/^\d+$/.test(trimmed)) {
    return undefined
  }
  return Number(trimmed)
}

function parseOomKills(events: string | undefined): number | undefined {
  const match = events === undefined ? null : /^oom_kill (\d+)$/m.exec(events)
  if (!match) {
    return undefined
  }
  return Number(match[1])
}

class SystemSandbox implements Sandbox {
  static async create(options: SandboxCreateOptions = {}) {
    const sandboxImage =
      options.dockerImage ??
      (await getSandboxBaseImage({
        baseImage: DEFAULT_DOCKER_IMAGE,
      }))

    info('Creating container: %s', sandboxImage.tagName)
    const container = await createContainer({
      image: sandboxImage,
      resources: options.resources,
    })

    return new SystemSandbox(options.host ?? DefaultHost, container)
  }

  #container: RunningContainer
  #host: Host

  constructor(host: Host, container: RunningContainer) {
    this.#host = host
    this.#container = container
  }

  async [Symbol.asyncDispose]() {
    await this.#logResourceUsage()
    await removeContainer(this.#container)
  }

  async #logResourceUsage(): Promise<void> {
    // Removing the container ends any pending reads, so a stalled read must not
    // keep the container (and its slot) alive
    let timeout: NodeJS.Timeout | undefined
    try {
      const usage = await Promise.race([
        this.#readResourceUsage(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error(`Timed out after ${RESOURCE_USAGE_TIMEOUT_MS}ms`))
          }, RESOURCE_USAGE_TIMEOUT_MS)
        }),
      ])
      info(usage, 'Container resource usage')
    } catch (err) {
      warn({err}, 'Failed to read container resource usage')
    } finally {
      clearTimeout(timeout)
    }
  }

  async #readResourceUsage() {
    const [memoryPeak, memoryMax, memoryEvents, writableLayerBytes] = await Promise.all([
      this.#readCgroupFile('memory.peak'),
      this.#readCgroupFile('memory.max'),
      this.#readCgroupFile('memory.events'),
      getContainerWritableLayerBytes(this.#container),
    ])
    return {
      containerId: this.#container.id.slice(0, 12),
      memoryPeakBytes: parseByteCount(memoryPeak),
      memoryLimitBytes: parseByteCount(memoryMax),
      oomKills: parseOomKills(memoryEvents),
      writableLayerBytes,
    }
  }

  async #readCgroupFile(name: string): Promise<string | undefined> {
    const result = await execCommand(this.#container, 'cat', [path.posix.join(CGROUP_DIR, name)], {
      allowNonZeroExitCode: true,
    })
    if (result.exitCode !== 0) {
      return undefined
    }
    return result.stdout
  }

  async copy(sourcePath: string, destinationPath: string, options: CopyOptions = {}): Promise<void> {
    const source = path.resolve(sourcePath)
    const sourceStats = await this.#host.fs.promises.stat(source)
    if (!sourceStats.isDirectory() && !sourceStats.isFile()) {
      throw new Error(`Cannot copy "${sourcePath}" because it is not a file or directory`)
    }

    const containerPath = resolveContainerPath(destinationPath)
    const containerDirectory = path.posix.dirname(containerPath)
    const destinationName = path.posix.basename(containerPath)
    if (!destinationName) {
      throw new Error(`Cannot copy "${sourcePath}" to "${destinationPath}" because the destination must include a name`)
    }

    await execCommand(this.#container, 'mkdir', ['-p', containerDirectory], {
      user: NODE_USER,
    })

    const sourceDirectory = path.dirname(source)
    const sourceName = path.basename(source)
    const excludedPaths = new Set(options.exclude?.map(filepath => normalizeExcludedPath(filepath, source)))
    const archive = this.#host.archive.pack(sourceDirectory, {
      entries: [sourceName],
      ignore(name) {
        const absolutePath = path.isAbsolute(name) ? name : path.resolve(sourceDirectory, name)
        const relativePath = normalizeCopyPath(path.relative(source, absolutePath))
        return isExcluded(relativePath, excludedPaths)
      },
      map(header) {
        return mapCopiedHeader(header, sourceName, destinationName)
      },
    })

    await this.#container.putArchive(archive, {
      path: containerDirectory,
    })
  }

  async download(containerFilePath: string, hostDestinationPath: string, options: DownloadOptions = {}): Promise<void> {
    const containerPath = resolveContainerPath(containerFilePath)

    await this.#host.fs.promises.mkdir(hostDestinationPath, {
      recursive: true,
    })

    const archive = await this.#container.getArchive({
      path: containerPath,
    })
    const sourceName = path.posix.basename(containerPath)

    await pipeline(
      archive,
      this.#host.archive.extract(hostDestinationPath, {
        readable: true,
        writable: true,
        map(header) {
          const prefix = `${sourceName}/`

          if (header.name === sourceName) {
            header.name = '.'
          } else if (header.name.startsWith(prefix)) {
            header.name = header.name.slice(prefix.length)
          }

          return header
        },
        ignore: options.ignore,
      }),
    )
  }

  glob(pattern: string | Array<string>, options?: SandboxGlobOptions): Promise<Array<string>> {
    return globInContainer(this, pattern, options)
  }

  async readdir(filepath: string): Promise<Array<string>> {
    const result = await execCommand(this.#container, 'ls', ['-1A', resolveContainerPath(filepath)], {
      user: NODE_USER,
      allowNonZeroExitCode: true,
    })

    if (result.exitCode !== 0) {
      throw new Error(`Failed to read directory "${filepath}": ${result.stderr}`)
    }

    return result.stdout.split('\n').filter(line => line.trim() !== '')
  }

  async readFile(filepath: string): Promise<string> {
    const archive = await this.#container.getArchive({
      path: resolveContainerPath(filepath),
    })
    const buffer = await readFileFromArchive(archive)
    return buffer.toString('utf8')
  }

  async writeFile(filepath: string, contents: string): Promise<void> {
    const containerPath = resolveContainerPath(filepath)
    const directory = path.dirname(containerPath)
    const name = path.basename(containerPath)
    const pack = tarStream.pack()
    const upload = this.#container.putArchive(Readable.from(pack, {objectMode: false}), {
      path: directory,
    })

    pack.entry(
      {
        name,
        mode: 0o644,
        size: Buffer.byteLength(contents),
        uid: SANDBOX_UID,
        gid: SANDBOX_GID,
      },
      contents,
    )
    pack.finalize()

    await upload
  }

  async exists(filepath: string): Promise<boolean> {
    const result = await execCommand(this.#container, 'test', ['-e', resolveContainerPath(filepath)], {
      user: NODE_USER,
      allowNonZeroExitCode: true,
    })

    return result.exitCode === 0
  }

  async runCommand(command: string, args: Array<string> = [], options?: RunOptions): Promise<CommandResult> {
    debug('[sandbox] Running command: %s %s', command, args.join(' '))
    return execCommand(this.#container, command, args, {
      env: {
        HOME: options?.user === 'root' ? '/root' : '/home/node',
        ...options?.env,
      },
      user: options?.user ?? NODE_USER,
      allowNonZeroExitCode: options?.allowNonZeroExitCode,
    })
  }

  async addAgentInstruction(text: string): Promise<void> {
    const contents = await this.#findOrCreateFile(AGENT_INSTRUCTIONS_PATH)
    await this.writeFile(AGENT_INSTRUCTIONS_PATH, appendText(contents, text))
  }

  async addAgentSkill(
    name: string,
    description: string,
    contents: string,
    options: AgentSkillOptions = {},
  ): Promise<void> {
    assertValidSkillName(name)

    const skillDirectory = path.posix.join(SKILLS_DIR, name)
    const skillPath = path.posix.join(skillDirectory, 'SKILL.md')
    if (await this.exists(skillPath)) {
      throw new Error(`Agent skill with name "${name}" already exists`)
    }

    await this.runCommand('mkdir', ['-p', skillDirectory])
    await this.writeFile(skillPath, createSkillContents(name, description, contents))

    for (const file of options.files ?? []) {
      const destinationPath = path.posix.join(skillDirectory, getAgentSkillFileDestination(file))

      if (isWrittenFile(file)) {
        await this.runCommand('mkdir', ['-p', path.posix.dirname(destinationPath)])
        await this.writeFile(destinationPath, file.content)
      } else {
        await this.copy(file.sourcePath, destinationPath)
      }
    }
  }

  async addCustomAgent(
    name: string,
    description: string,
    contents: string,
    options: CustomAgentOptions = {},
  ): Promise<void> {
    assertValidCustomAgentName(name)

    const agentPath = path.posix.join(CUSTOM_AGENTS_DIR, `${name}.agent.md`)
    if (await this.exists(agentPath)) {
      throw new Error(`Custom agent with name "${name}" already exists`)
    }

    await this.runCommand('mkdir', ['-p', CUSTOM_AGENTS_DIR])
    await this.writeFile(agentPath, createCustomAgentContents(name, description, contents, options))

    for (const file of options.files ?? []) {
      const destinationPath = path.posix.join(CUSTOM_AGENTS_DIR, getCustomAgentFileDestination(file))

      if (isWrittenFile(file)) {
        await this.runCommand('mkdir', ['-p', path.posix.dirname(destinationPath)])
        await this.writeFile(destinationPath, file.content)
      } else {
        await this.copy(file.sourcePath, destinationPath)
      }
    }
  }

  async addMcpServer(name: string, config: McpServerConfig): Promise<void> {
    const contents = await this.readFile(MCP_CONFIG_PATH)
    const mcpConfig = contents === '' ? DEFAULT_MCP_CONFIG : McpConfigFileSchema.parse(JSON.parse(contents))
    if (mcpConfig.mcpServers[name]) {
      throw new Error(`MCP server with name "${name}" already exists`)
    }

    const updatedConfig: McpConfigFile = {
      ...mcpConfig,
      mcpServers: {
        ...mcpConfig.mcpServers,
        [name]: config,
      },
    }

    await this.writeFile(MCP_CONFIG_PATH, JSON.stringify(updatedConfig, null, 2))
    await this.runCommand('chown', ['-R', NODE_USER, MCP_CONFIG_PATH], {
      user: 'root',
    })
  }

  async addCopilotPlugin(config: CopilotPluginConfig): Promise<void> {
    if (config.type === 'marketplace') {
      const marketplaceSource = await this.#prepareCopilotPluginSource(config.marketplace.source)
      await this.runCommand('/opt/agent-eval/copilot/bin/copilot', ['plugin', 'marketplace', 'add', marketplaceSource])
      await this.runCommand('/opt/agent-eval/copilot/bin/copilot', [
        'plugin',
        'install',
        `${config.name}@${config.marketplace.name}`,
      ])
      return
    }

    const source = await this.#prepareCopilotPluginSource(config)
    await this.runCommand('/opt/agent-eval/copilot/bin/copilot', ['plugin', 'install', source])
  }

  async #prepareCopilotPluginSource(source: CopilotPluginSource): Promise<string> {
    if (source.type === 'remote') {
      return source.version ? `${source.url}#${source.version}` : source.url
    }

    const destinationPath = path.posix.join(COPILOT_PLUGIN_SOURCES_DIR, randomUUID())
    const globOptions = {
      cwd: path.resolve(source.sourcePath),
      absolute: true,
      dot: true,
      nocase: false,
      fs: this.#host.fs,
    }
    const exclude = await glob(source.ignore ?? [], globOptions)
    if (source.include !== undefined) {
      const [includedPaths, sourcePaths] = await Promise.all([
        glob(source.include, globOptions),
        glob('**/*', globOptions),
      ])
      const included = new Set(
        includedPaths.map(filepath => normalizeCopyPath(path.relative(globOptions.cwd, filepath))),
      )
      const parents = new Set<string>()
      for (const filepath of included) {
        let parent = path.posix.dirname(filepath)
        while (parent !== '.' && parent !== '..' && !parents.has(parent)) {
          parents.add(parent)
          parent = path.posix.dirname(parent)
        }
      }
      for (const filepath of sourcePaths) {
        const relativePath = normalizeCopyPath(path.relative(globOptions.cwd, filepath))
        if (!parents.has(relativePath) && !isIncluded(relativePath, included)) {
          exclude.push(filepath)
        }
      }
    }
    await this.copy(source.sourcePath, destinationPath, {exclude})
    return destinationPath
  }

  async #findOrCreateFile(filepath: string): Promise<string> {
    if (await this.exists(filepath)) {
      return this.readFile(filepath)
    }

    await this.writeFile(filepath, '')
    return ''
  }
}

function mapCopiedHeader(header: Headers, sourceName: string, destinationName: string): Headers {
  const name =
    header.name === sourceName
      ? destinationName
      : path.posix.join(destinationName, header.name.slice(sourceName.length))

  return {
    ...header,
    name,
    uid: SANDBOX_UID,
    gid: SANDBOX_GID,
  }
}

function normalizeCopyPath(filepath: string): string {
  const normalized = path.posix.normalize(filepath.split(path.sep).join(path.posix.sep))
  if (normalized === '.') {
    return ''
  }

  return normalized.replace(/\/$/, '')
}

function normalizeExcludedPath(filepath: string, source: string): string {
  if (path.isAbsolute(filepath)) {
    return normalizeCopyPath(path.relative(source, filepath))
  }

  return normalizeCopyPath(filepath)
}

function isExcluded(relativePath: string, excludedPaths: ReadonlySet<string>): boolean {
  if (!relativePath) {
    return false
  }

  for (let current = relativePath; current !== '.'; current = path.posix.dirname(current)) {
    if (excludedPaths.has(current)) {
      return true
    }
  }

  return false
}

function isIncluded(relativePath: string, includedPaths: ReadonlySet<string>): boolean {
  if (includedPaths.has('')) {
    return true
  }

  for (let current = relativePath; current !== '.'; current = path.posix.dirname(current)) {
    if (includedPaths.has(current)) {
      return true
    }
  }

  return false
}

function appendText(contents: string, text: string): string {
  const suffix = ensureTrailingNewline(text)
  if (contents.length === 0) {
    return suffix
  }

  if (contents.endsWith('\n')) {
    return `${contents}${suffix}`
  }

  return `${contents}\n${suffix}`
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`
}

function assertValidSkillName(name: string): void {
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return
  }

  throw new Error(`Invalid agent skill name "${name}". Skill names must be lowercase and use hyphens for spaces.`)
}

function assertValidCustomAgentName(name: string): void {
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return
  }

  throw new Error(
    `Invalid custom agent name "${name}". Custom agent names must be lowercase and use hyphens for spaces.`,
  )
}

function createSkillContents(name: string, description: string, contents: string): string {
  return `---
name: ${JSON.stringify(name)}
description: ${JSON.stringify(description)}
---

${ensureTrailingNewline(contents)}`
}

function createCustomAgentContents(
  name: string,
  description: string,
  contents: string,
  options: CustomAgentOptions,
): string {
  const tools = options.tools ? `tools: ${JSON.stringify(options.tools)}\n` : ''

  return `---
name: ${JSON.stringify(name)}
description: ${JSON.stringify(description)}
${tools}---

${ensureTrailingNewline(contents)}`
}

function getCustomAgentFileDestination(file: CustomAgentFile): string {
  return getAdditionalFileDestination(file, 'custom agent')
}

function getAgentSkillFileDestination(file: AgentSkillFile): string {
  return getAdditionalFileDestination(file, 'agent skill')
}

function getAdditionalFileDestination(file: CustomAgentFile | AgentSkillFile, fileKind: string): string {
  const destinationPath = isWrittenFile(file) ? file.path : (file.destinationPath ?? path.basename(file.sourcePath))
  const normalized = normalizeCopyPath(destinationPath)

  if (!normalized || path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`Invalid ${fileKind} file destination "${destinationPath}"`)
  }

  return normalized
}

function isWrittenFile(file: CustomAgentFile | AgentSkillFile): file is CustomAgentWrittenFile | AgentSkillWrittenFile {
  return 'content' in file
}

async function readFileFromArchive(archive: NodeJS.ReadableStream): Promise<Buffer> {
  const extract = tarStream.extract()
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      if (extract.write(chunk)) {
        callback()
      } else {
        extract.once('drain', callback)
      }
    },
    final(callback) {
      extract.once('finish', callback)
      extract.end(undefined)
    },
    destroy(error, callback) {
      extract.destroy(error)
      callback(error)
    },
  })

  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []

    extract.on('entry', (header, stream, next) => {
      if (header.type !== 'file') {
        stream.resume()
        next()
        return
      }

      stream.on('data', chunk => {
        if (!Buffer.isBuffer(chunk)) {
          extract.destroy(new TypeError('Expected a Buffer from the tar archive'))
          return
        }
        chunks.push(chunk)
      })

      stream.on('end', () => {
        resolve(Buffer.concat(chunks))
        next()
      })

      stream.on('error', reject)
    })

    extract.on('error', error => {
      destination.destroy(error)
    })

    pipeline(archive, destination).catch(reject)
  })
}

class CommandError extends Error {
  command: ReadonlyArray<string>
  result: CommandResult

  constructor(command: ReadonlyArray<string>, result: CommandResult) {
    const stderr = result.stderr.trim()
    const message = `Command failed with exit code ${result.exitCode}: ${command.join(' ')}`
    super(stderr.length > 0 ? `${message}\n${stderr}` : message)
    this.name = 'CommandError'
    this.command = command
    this.result = result
  }
}

async function execCommand(
  container: RunningContainer,
  command: string,
  args: Array<string>,
  options: RunOptions,
): Promise<CommandResult> {
  const cmd = [command, ...args]
  const env = options.env ? Object.entries(options.env).map(([key, value]) => `${key}=${value}`) : undefined
  const result = await exec({
    container,
    Cmd: cmd,
    AttachStdout: true,
    AttachStderr: true,
    WorkingDir: CONTAINER_WORKDIR,
    Env: env,
    User: options.user,
  })

  if (result.exitCode === 0 || options.allowNonZeroExitCode) {
    return result
  }

  throw new CommandError(cmd, result)
}

const SandboxSchema = z.custom<Sandbox>(value => {
  return value instanceof SystemSandbox || value instanceof VirtualSandbox
})

export {SandboxSchema, SystemSandbox, DEFAULT_DOCKER_IMAGE}
