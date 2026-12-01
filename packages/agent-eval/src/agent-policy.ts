import * as z from 'zod/mini'
import type {CopilotRunner} from './copilot-runner'

const RuleListSchema = z._default(z.array(z.string().check(z.minLength(1))), [])

const AgentSandboxFilesystemConfigSchema = z.strictObject({
  readwritePaths: RuleListSchema,
  readonlyPaths: RuleListSchema,
  deniedPaths: RuleListSchema,
})

const AgentSandboxNetworkConfigSchema = z.strictObject({
  allowOutbound: z.optional(z.boolean()),
  allowLocalNetwork: z.optional(z.boolean()),
  allowedHosts: RuleListSchema,
  blockedHosts: RuleListSchema,
})

const AgentSandboxConfigSchema = z.pipe(
  z.union([
    z.boolean(),
    z.strictObject({
      enabled: z.optional(z.boolean()),
      filesystem: z.optional(AgentSandboxFilesystemConfigSchema),
      network: z.optional(AgentSandboxNetworkConfigSchema),
      addCurrentWorkingDirectory: z.optional(z.boolean()),
      allowDevToolAccess: z.optional(z.boolean()),
    }),
  ]),
  z.transform(sandbox => {
    if (typeof sandbox === 'boolean') {
      return {enabled: sandbox}
    }

    // Configuring a sandbox policy opts into sandboxing unless explicitly disabled.
    return {...sandbox, enabled: sandbox.enabled ?? true}
  }),
)

const AgentPermissionsConfigSchema = z.strictObject({
  allowAllTools: z.optional(z.boolean()),
  allowAllPaths: z.optional(z.boolean()),
  allowAllUrls: z.optional(z.boolean()),
  allowTools: RuleListSchema,
  denyTools: RuleListSchema,
  allowUrls: RuleListSchema,
  denyUrls: RuleListSchema,
  allowPaths: RuleListSchema,
})

/**
 * Agent sandbox and permission settings for one configuration layer, such as an
 * experiment, benchmark, or scenario. Unset values inherit from the previous
 * layer, then from the defaults in `DefaultAgentPolicy`.
 */
const AgentConfigSchema = z.strictObject({
  sandbox: z.optional(AgentSandboxConfigSchema),
  permissions: z.optional(AgentPermissionsConfigSchema),
})

type AgentConfig = z.infer<typeof AgentConfigSchema>
type AgentConfigInput = z.input<typeof AgentConfigSchema>

const StringListSchema = z.array(z.string())

const AgentSandboxPolicySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('Disabled'),
  }),
  z.object({
    type: z.literal('Enabled'),
    filesystem: z.object({
      readwritePaths: StringListSchema,
      readonlyPaths: StringListSchema,
      deniedPaths: StringListSchema,
    }),
    network: z.object({
      // Unset values use Copilot's own sandbox defaults.
      allowOutbound: z.optional(z.boolean()),
      allowLocalNetwork: z.optional(z.boolean()),
      allowedHosts: StringListSchema,
      blockedHosts: StringListSchema,
    }),
    addCurrentWorkingDirectory: z.optional(z.boolean()),
    allowDevToolAccess: z.optional(z.boolean()),
  }),
])

type AgentSandboxPolicy = z.infer<typeof AgentSandboxPolicySchema>
type EnabledAgentSandboxPolicy = Extract<AgentSandboxPolicy, {type: 'Enabled'}>

const AgentPermissionsPolicySchema = z.object({
  allowAllTools: z.boolean(),
  allowAllPaths: z.boolean(),
  allowAllUrls: z.boolean(),
  allowTools: StringListSchema,
  denyTools: StringListSchema,
  allowUrls: StringListSchema,
  denyUrls: StringListSchema,
  allowPaths: StringListSchema,
})

type AgentPermissionsPolicy = z.infer<typeof AgentPermissionsPolicySchema>

const AgentPolicySchema = z.object({
  sandbox: AgentSandboxPolicySchema,
  permissions: AgentPermissionsPolicySchema,
})

type AgentPolicy = z.infer<typeof AgentPolicySchema>

const DefaultAgentPermissionsPolicy: AgentPermissionsPolicy = {
  allowAllTools: true,
  allowAllPaths: true,
  allowAllUrls: true,
  allowTools: [],
  denyTools: [],
  allowUrls: [],
  denyUrls: [],
  allowPaths: [],
}

const DefaultAgentPolicy: AgentPolicy = {
  sandbox: {type: 'Disabled'},
  permissions: DefaultAgentPermissionsPolicy,
}

function union(...lists: Array<Array<string> | undefined>): Array<string> {
  return Array.from(new Set(lists.flatMap(list => list ?? [])))
}

function isDefaultPermissions(permissions: AgentPermissionsPolicy): boolean {
  return (
    permissions.allowAllTools &&
    permissions.allowAllPaths &&
    permissions.allowAllUrls &&
    permissions.allowTools.length === 0 &&
    permissions.denyTools.length === 0 &&
    permissions.allowUrls.length === 0 &&
    permissions.denyUrls.length === 0 &&
    permissions.allowPaths.length === 0
  )
}

type ResolveAgentPolicyOptions = {
  /**
   * Configuration layers ordered from least to most specific. Later layers
   * override booleans; rule lists from every layer are combined.
   */
  configs: Array<AgentConfig | undefined>
  runner: CopilotRunner
}

function resolveAgentPolicy({configs, runner}: ResolveAgentPolicyOptions): AgentPolicy {
  let enabled = false
  const filesystem: EnabledAgentSandboxPolicy['filesystem'] = {readwritePaths: [], readonlyPaths: [], deniedPaths: []}
  const network: EnabledAgentSandboxPolicy['network'] = {allowedHosts: [], blockedHosts: []}
  let addCurrentWorkingDirectory: boolean | undefined
  let allowDevToolAccess: boolean | undefined
  const permissions: AgentPermissionsPolicy = {...DefaultAgentPermissionsPolicy}

  for (const config of configs) {
    const sandbox = config?.sandbox
    if (sandbox) {
      enabled = sandbox.enabled
      if ('filesystem' in sandbox && sandbox.filesystem) {
        filesystem.readwritePaths = union(filesystem.readwritePaths, sandbox.filesystem.readwritePaths)
        filesystem.readonlyPaths = union(filesystem.readonlyPaths, sandbox.filesystem.readonlyPaths)
        filesystem.deniedPaths = union(filesystem.deniedPaths, sandbox.filesystem.deniedPaths)
      }
      if ('network' in sandbox && sandbox.network) {
        network.allowOutbound = sandbox.network.allowOutbound ?? network.allowOutbound
        network.allowLocalNetwork = sandbox.network.allowLocalNetwork ?? network.allowLocalNetwork
        network.allowedHosts = union(network.allowedHosts, sandbox.network.allowedHosts)
        network.blockedHosts = union(network.blockedHosts, sandbox.network.blockedHosts)
      }
      if ('addCurrentWorkingDirectory' in sandbox) {
        addCurrentWorkingDirectory = sandbox.addCurrentWorkingDirectory ?? addCurrentWorkingDirectory
      }
      if ('allowDevToolAccess' in sandbox) {
        allowDevToolAccess = sandbox.allowDevToolAccess ?? allowDevToolAccess
      }
    }

    const layer = config?.permissions
    if (layer) {
      permissions.allowAllTools = layer.allowAllTools ?? permissions.allowAllTools
      permissions.allowAllPaths = layer.allowAllPaths ?? permissions.allowAllPaths
      permissions.allowAllUrls = layer.allowAllUrls ?? permissions.allowAllUrls
      permissions.allowTools = union(permissions.allowTools, layer.allowTools)
      permissions.denyTools = union(permissions.denyTools, layer.denyTools)
      permissions.allowUrls = union(permissions.allowUrls, layer.allowUrls)
      permissions.denyUrls = union(permissions.denyUrls, layer.denyUrls)
      permissions.allowPaths = union(permissions.allowPaths, layer.allowPaths)
    }
  }

  if (runner === 'copilot-sdk' && !isDefaultPermissions(permissions)) {
    throw new Error(
      'The copilot-sdk runner does not support agent permissions. Remove `agent.permissions` or use the copilot-cli runner.',
    )
  }

  const sandbox: AgentSandboxPolicy = enabled
    ? {
        type: 'Enabled',
        filesystem,
        network,
        ...(addCurrentWorkingDirectory === undefined ? {} : {addCurrentWorkingDirectory}),
        ...(allowDevToolAccess === undefined ? {} : {allowDevToolAccess}),
      }
    : {type: 'Disabled'}

  return {sandbox, permissions}
}

function nonEmpty<T extends Record<string, unknown>>(value: T): Partial<T> | undefined {
  const entries = Object.entries(value).filter(([, entry]) => {
    return entry !== undefined && !(Array.isArray(entry) && entry.length === 0)
  })
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as Partial<T>)
}

/**
 * Converts an enabled sandbox policy to Copilot's `sandbox` settings shape,
 * shared by the CLI `settings.json` file and the SDK `sandboxConfig` option.
 * Unset values are omitted so Copilot applies its own defaults.
 */
function getCopilotSandboxSettings(sandbox: EnabledAgentSandboxPolicy): Record<string, unknown> {
  const filesystem = nonEmpty(sandbox.filesystem)
  const network = nonEmpty(sandbox.network)
  const userPolicy = nonEmpty({filesystem, network})

  return {
    enabled: true,
    ...(userPolicy ? {userPolicy} : {}),
    ...(sandbox.addCurrentWorkingDirectory === undefined
      ? {}
      : {addCurrentWorkingDirectory: sandbox.addCurrentWorkingDirectory}),
    ...(sandbox.allowDevToolAccess === undefined ? {} : {allowDevToolAccess: sandbox.allowDevToolAccess}),
  }
}

function getCopilotCliPermissionArgs(permissions: AgentPermissionsPolicy): Array<string> {
  const args: Array<string> = []

  if (permissions.allowAllTools && permissions.allowAllPaths && permissions.allowAllUrls) {
    args.push('--allow-all')
  } else {
    if (permissions.allowAllTools) {
      args.push('--allow-all-tools')
    }
    if (permissions.allowAllPaths) {
      args.push('--allow-all-paths')
    }
    if (permissions.allowAllUrls) {
      args.push('--allow-all-urls')
    }
  }

  args.push(
    ...permissions.allowTools.map(rule => `--allow-tool=${rule}`),
    ...permissions.denyTools.map(rule => `--deny-tool=${rule}`),
    ...permissions.allowUrls.map(rule => `--allow-url=${rule}`),
    ...permissions.denyUrls.map(rule => `--deny-url=${rule}`),
    ...permissions.allowPaths.map(directory => `--add-dir=${directory}`),
  )

  return args
}

export {
  AgentConfigSchema,
  AgentPolicySchema,
  DefaultAgentPolicy,
  getCopilotCliPermissionArgs,
  getCopilotSandboxSettings,
  resolveAgentPolicy,
}
export type {
  AgentConfig,
  AgentConfigInput,
  AgentPermissionsPolicy,
  AgentPolicy,
  AgentSandboxPolicy,
  EnabledAgentSandboxPolicy,
}
