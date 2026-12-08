import {execFile as execFileCallback} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {constants as fsConstants, promises as fs} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {glob} from 'glob'
import * as z from 'zod/mini'
import {getScenarioIgnoreFiles, type Scenario} from '../scenario/scenario'
import {resolveContainerPath} from './path'
import {CopilotSandboxPolicyError, COPILOT_SANDBOX_POLICY_ERROR_PREFIX} from './copilot-sandbox-error'
import type {
  AgentSkillOptions,
  CommandResult,
  CopyOptions,
  CopilotPluginConfig,
  CustomAgentOptions,
  DownloadOptions,
  Sandbox,
  SandboxGlobOptions,
} from './types'

const execFile = promisify(execFileCallback)
const SANDBOX_ROOT = '/home/sandbox/workspace'
const COPILOT_HOME = '/home/node'
const COPILOT_CLI = '/opt/agent-eval/copilot/bin/copilot'
const SDK_RUNNER = '/opt/agent-eval/sdk-runner/run.cjs'
const COMMAND_ENV_FILE = 'AGENT_EVAL_COMMAND_ENV_FILE'
const COMMAND_ENV_WRAPPER = `
const fs = require('node:fs')
const {spawnSync} = require('node:child_process')
const environmentPath = process.env.${COMMAND_ENV_FILE}
const environment = environmentPath ? JSON.parse(fs.readFileSync(environmentPath, 'utf8')) : {}
if (environmentPath) fs.unlinkSync(environmentPath)
delete process.env.${COMMAND_ENV_FILE}
Object.assign(process.env, environment)
const {error, status} = spawnSync(process.argv[1], process.argv.slice(2), {stdio: 'inherit'})
if (error) throw error
process.exit(status ?? 1)
`

const SandboxBackendSchema = z.enum(['docker', 'copilot-local'])
type SandboxBackend = z.infer<typeof SandboxBackendSchema>

type CopilotLocalSandboxOptions = {
  rootfs: string
  scenario: Scenario
}

class CopilotLocalSandbox implements Sandbox {
  static async validateEnvironment(rootfs: string): Promise<void> {
    if (process.platform !== 'linux') {
      throw new Error('The copilot-local sandbox requires Linux')
    }
    if (!path.isAbsolute(rootfs)) {
      throw new Error('AGENT_EVAL_COPILOT_SANDBOX_ROOT must be an absolute path')
    }

    const rootfsPath = await fs.realpath(rootfs)
    const rootfsStats = await fs.stat(rootfsPath)
    if (!rootfsStats.isDirectory()) {
      throw new Error(`AGENT_EVAL_COPILOT_SANDBOX_ROOT is not a directory: ${rootfs}`)
    }
    for (const [requiredFile, access] of [
      ['/usr/local/bin/node', fsConstants.X_OK],
      [COPILOT_CLI, fsConstants.X_OK],
      [SDK_RUNNER, fsConstants.R_OK],
    ] as const) {
      try {
        await fs.access(path.join(rootfsPath, requiredFile), access)
      } catch {
        throw new Error(`The Copilot local sandbox root is missing a required file ${requiredFile}`)
      }
    }
    try {
      await execFile('bwrap', ['--version'], {
        encoding: 'utf8',
        env: {NODE_ENV: 'production', PATH: process.env.PATH ?? '/usr/bin:/bin'},
      })
    } catch (error) {
      throw new Error('The copilot-local sandbox requires Bubblewrap (bwrap) on PATH', {cause: error})
    }
  }

  static async create({rootfs, scenario}: CopilotLocalSandboxOptions): Promise<CopilotLocalSandbox> {
    await CopilotLocalSandbox.validateEnvironment(rootfs)
    const rootfsPath = await fs.realpath(rootfs)

    const sandboxDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-eval-copilot-local-'))
    const workspaceDirectory = path.join(sandboxDirectory, 'workspace')
    const homeDirectory = path.join(sandboxDirectory, 'home')
    const temporaryDirectory = path.join(sandboxDirectory, 'tmp')
    try {
      await Promise.all([
        fs.mkdir(workspaceDirectory),
        fs.mkdir(path.join(homeDirectory, '.copilot'), {recursive: true}),
        fs.mkdir(path.join(homeDirectory, '.agents', 'skills'), {recursive: true}),
        fs.mkdir(temporaryDirectory),
      ])
      await copyScenario(scenario, workspaceDirectory)
      return new CopilotLocalSandbox(
        rootfsPath,
        sandboxDirectory,
        workspaceDirectory,
        homeDirectory,
        temporaryDirectory,
      )
    } catch (error) {
      await fs.rm(sandboxDirectory, {recursive: true, force: true})
      throw error
    }
  }

  #rootfs: string
  #sandboxDirectory: string
  #workspaceDirectory: string
  #homeDirectory: string
  #temporaryDirectory: string

  private constructor(
    rootfs: string,
    sandboxDirectory: string,
    workspaceDirectory: string,
    homeDirectory: string,
    temporaryDirectory: string,
  ) {
    this.#rootfs = rootfs
    this.#sandboxDirectory = sandboxDirectory
    this.#workspaceDirectory = workspaceDirectory
    this.#homeDirectory = homeDirectory
    this.#temporaryDirectory = temporaryDirectory
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await fs.rm(this.#sandboxDirectory, {recursive: true, force: true})
  }

  async copy(sourcePath: string, destinationPath: string, options: CopyOptions = {}): Promise<void> {
    const source = path.resolve(sourcePath)
    const sourceStats = await fs.lstat(source)
    const destination = this.#resolve(destinationPath)
    await assertNoSymlinkPath(source)
    await this.#assertNoSymlinkAncestors(destination)
    const excluded = new Set(options.exclude ?? [])
    await copyTree(source, destination, source, excluded)
    if (!sourceStats.isFile() && !sourceStats.isDirectory()) {
      throw new Error(`Cannot copy "${sourcePath}" because it is not a file or directory`)
    }
  }

  async download(sourcePath: string, hostDestinationPath: string, options: DownloadOptions = {}): Promise<void> {
    const source = this.#resolve(sourcePath)
    const destination = path.resolve(hostDestinationPath)
    await this.#assertNoSymlinkAncestors(source)
    await assertNoSymlinkPath(destination)
    await fs.mkdir(destination, {recursive: true})
    const stats = await fs.lstat(source)
    if (stats.isDirectory()) {
      await copyTree(source, destination, source, new Set(), options.ignore)
      return
    }
    if (!stats.isFile()) {
      throw new Error(`Cannot export non-regular sandbox file: ${sourcePath}`)
    }
    if (!options.ignore?.(path.basename(source))) {
      await fs.copyFile(source, path.join(destination, path.basename(source)))
    }
  }

  async glob(pattern: string | Array<string>, options?: SandboxGlobOptions): Promise<Array<string>> {
    const cwdOption = options?.cwd ?? '.'
    const cwd = this.#resolve(cwdOption instanceof URL ? fileURLToPath(cwdOption) : cwdOption)
    await this.#assertNoSymlinkAncestors(cwd)
    const matches = await glob(pattern, {
      platform: 'linux',
      nocase: false,
      ...options,
      cwd,
    })
    return await Promise.all(
      matches.map(async match => {
        const absolute = path.isAbsolute(match) ? match : path.resolve(cwd, match)
        await this.#assertNoSymlinkAncestors(absolute)
        const sandboxPath = this.#toContainerPath(absolute)
        if (!sandboxPath) {
          throw new Error(`Path is outside the copilot-local sandbox: ${absolute}`)
        }
        return sandboxPath
      }),
    )
  }

  async readdir(filepath: string): Promise<Array<string>> {
    const target = this.#resolve(filepath)
    await this.#assertNoSymlinkAncestors(target)
    return await fs.readdir(target)
  }

  async readFile(filepath: string): Promise<string> {
    const target = this.#resolve(filepath)
    await this.#assertNoSymlinkAncestors(target)
    return await fs.readFile(target, 'utf8')
  }

  async writeFile(filepath: string, contents: string): Promise<void> {
    const destination = this.#resolve(filepath)
    await this.#assertNoSymlinkAncestors(destination)
    await fs.mkdir(path.dirname(destination), {recursive: true})
    await fs.writeFile(destination, contents, 'utf8')
  }

  async exists(filepath: string): Promise<boolean> {
    try {
      const target = this.#resolve(filepath)
      await this.#assertNoSymlinkAncestors(target)
      await fs.access(target)
      return true
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return false
      }
      throw error
    }
  }

  async runCommand(
    command: string,
    args: Array<string> = [],
    options?: {
      env?: Record<string, string>
      user?: string
      allowNonZeroExitCode?: boolean
    },
  ): Promise<CommandResult> {
    const argsForBubblewrap = [
      '--die-with-parent',
      '--unshare-user',
      '--unshare-pid',
      '--unshare-ipc',
      '--unshare-uts',
      '--new-session',
      '--ro-bind',
      this.#rootfs,
      '/',
      '--bind',
      this.#workspaceDirectory,
      SANDBOX_ROOT,
      '--bind',
      this.#homeDirectory,
      COPILOT_HOME,
      '--bind',
      this.#temporaryDirectory,
      '/tmp',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--chdir',
      SANDBOX_ROOT,
      '--clearenv',
      '--setenv',
      'PATH',
      '/usr/local/bin:/usr/bin:/bin:/opt/agent-eval/copilot/bin:/home/node/.npm-global/bin',
      '--setenv',
      'HOME',
      COPILOT_HOME,
      '--setenv',
      'TMPDIR',
      '/tmp',
      '--setenv',
      'NODE_ENV',
      'production',
    ]
    const commandEnvironment = options?.env ?? {}
    for (const name of Object.keys(commandEnvironment)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(`Invalid environment variable name: ${name}`)
      }
    }
    let environmentFile: string | undefined
    let commandToRun = command
    let argsToRun = args
    if (Object.keys(commandEnvironment).length > 0) {
      const fileName = `agent-eval-env-${randomBytes(8).toString('hex')}.json`
      environmentFile = path.join(this.#temporaryDirectory, fileName)
      await fs.writeFile(environmentFile, JSON.stringify(commandEnvironment), {flag: 'wx', mode: 0o600})
      argsForBubblewrap.push('--setenv', COMMAND_ENV_FILE, path.posix.join('/tmp', fileName))
      commandToRun = 'node'
      argsToRun = ['-e', COMMAND_ENV_WRAPPER, command, ...args]
    }
    argsForBubblewrap.push('--', commandToRun, ...argsToRun)

    try {
      const result = await execFile('bwrap', argsForBubblewrap, {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          NODE_ENV: 'production',
        },
        maxBuffer: 10 * 1024 * 1024,
      })
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: 0,
      }
    } catch (error) {
      const commandError = error as Error & {code?: number; stdout?: string; stderr?: string}
      const result = {
        stdout: commandError.stdout ?? '',
        stderr: commandError.stderr ?? '',
        exitCode: typeof commandError.code === 'number' ? commandError.code : 1,
      }
      if (result.stderr.startsWith(COPILOT_SANDBOX_POLICY_ERROR_PREFIX)) {
        throw new CopilotSandboxPolicyError(result.stderr.slice(COPILOT_SANDBOX_POLICY_ERROR_PREFIX.length).trim())
      }
      if (options?.allowNonZeroExitCode) {
        return result
      }
      throw new Error(
        `Command failed in the Copilot local sandbox (${result.exitCode}): ${command} ${args.join(' ')}\n${result.stderr}`,
        {cause: error},
      )
    } finally {
      if (environmentFile) {
        await fs.rm(environmentFile, {force: true})
      }
    }
  }

  async addAgentInstruction(): Promise<void> {
    throw new Error('Agent instructions are not supported by the copilot-local sandbox')
  }

  async addAgentSkill(
    _name: string,
    _description: string,
    _contents: string,
    _options?: AgentSkillOptions,
  ): Promise<void> {
    throw new Error('Agent skills are not supported by the copilot-local sandbox')
  }

  async addCustomAgent(
    _name: string,
    _description: string,
    _contents: string,
    _options?: CustomAgentOptions,
  ): Promise<void> {
    throw new Error('Custom agents are not supported by the copilot-local sandbox')
  }

  async addMcpServer(): Promise<void> {
    throw new Error('MCP servers are not supported by the copilot-local sandbox')
  }

  async addCopilotPlugin(_config: CopilotPluginConfig): Promise<void> {
    throw new Error('Copilot plugins are not supported by the copilot-local sandbox')
  }

  #resolve(filepath: string): string {
    const absolute = resolveContainerPath(filepath)
    const base =
      absolute.startsWith(`${SANDBOX_ROOT}/`) || absolute === SANDBOX_ROOT
        ? this.#workspaceDirectory
        : absolute.startsWith(`${COPILOT_HOME}/`) || absolute === COPILOT_HOME
          ? this.#homeDirectory
          : absolute.startsWith('/tmp/') || absolute === '/tmp'
            ? this.#temporaryDirectory
            : undefined
    if (!base) {
      throw new Error(`Path is outside the copilot-local sandbox: ${filepath}`)
    }
    const relative =
      absolute === SANDBOX_ROOT || absolute === COPILOT_HOME || absolute === '/tmp'
        ? ''
        : absolute.startsWith(`${SANDBOX_ROOT}/`)
          ? absolute.slice(SANDBOX_ROOT.length + 1)
          : absolute.startsWith(`${COPILOT_HOME}/`)
            ? absolute.slice(COPILOT_HOME.length + 1)
            : absolute.slice('/tmp/'.length)
    const result = path.resolve(base, relative)
    if (result !== base && !result.startsWith(`${base}${path.sep}`)) {
      throw new Error(`Path is outside the copilot-local sandbox: ${filepath}`)
    }
    return result
  }

  async #assertNoSymlinkAncestors(target: string): Promise<void> {
    const base = [this.#workspaceDirectory, this.#homeDirectory, this.#temporaryDirectory].find(directory => {
      return target === directory || target.startsWith(`${directory}${path.sep}`)
    })
    if (!base) {
      throw new Error(`Path is outside the copilot-local sandbox: ${target}`)
    }

    await assertNoSymlinkPath(target, base)
  }

  #toContainerPath(filepath: string): string | undefined {
    const mappings = [
      [this.#workspaceDirectory, SANDBOX_ROOT],
      [this.#homeDirectory, COPILOT_HOME],
      [this.#temporaryDirectory, '/tmp'],
    ] as const
    for (const [hostPath, containerPath] of mappings) {
      if (filepath === hostPath || filepath.startsWith(`${hostPath}${path.sep}`)) {
        const relative = path.relative(hostPath, filepath).split(path.sep).join(path.posix.sep)
        return relative ? `${containerPath}/${relative}` : containerPath
      }
    }
    return undefined
  }
}

async function assertNoSymlinkPath(target: string, base = path.parse(target).root): Promise<void> {
  const relative = path.relative(base, target)
  let current = base
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    try {
      const stats = await fs.lstat(current)
      if (stats.isSymbolicLink()) {
        throw new Error(`Symbolic links are not supported in the copilot-local sandbox: ${current}`)
      }
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) {
        return
      }
      throw error
    }
  }
}

async function copyScenario(scenario: Scenario, destination: string): Promise<void> {
  const ignoredFiles = new Set(getScenarioIgnoreFiles(scenario).map(file => path.resolve(file.filepath)))
  const ignoredDirectories = new Set(['.cache', '.next', 'dist', '.turbo', 'node_modules'])
  await copyTree(scenario.directory, destination, scenario.directory, ignoredFiles, undefined, source => {
    return ignoredDirectories.has(path.basename(source))
  })
}

async function copyTree(
  source: string,
  destination: string,
  root: string,
  exclude: Set<string>,
  ignore?: (name: string) => boolean,
  ignorePath?: (source: string) => boolean,
): Promise<void> {
  const stats = await fs.lstat(source)
  if (stats.isSymbolicLink()) {
    throw new Error(`Cannot copy symbolic link into or out of the copilot-local sandbox: ${source}`)
  }
  if (stats.isDirectory()) {
    await fs.mkdir(destination, {recursive: true})
    for (const entry of await fs.readdir(source, {withFileTypes: true})) {
      const entrySource = path.join(source, entry.name)
      const relativePath = path.relative(root, entrySource).split(path.sep).join(path.posix.sep)
      if (exclude.has(path.resolve(entrySource)) || ignore?.(relativePath) || ignorePath?.(entrySource)) {
        continue
      }
      await copyTree(entrySource, path.join(destination, entry.name), root, exclude, ignore, ignorePath)
    }
    return
  }
  if (!stats.isFile()) {
    throw new Error(`Cannot copy non-regular file into or out of the copilot-local sandbox: ${source}`)
  }
  await fs.mkdir(path.dirname(destination), {recursive: true})
  await fs.copyFile(source, destination)
}

function isErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code
}

export {CopilotLocalSandbox, SandboxBackendSchema}
export type {SandboxBackend}
