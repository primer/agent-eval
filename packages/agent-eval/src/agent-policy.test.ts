import {describe, expect, test} from 'vitest'
import {
  AgentConfigSchema,
  DefaultAgentPolicy,
  getCopilotCliPermissionArgs,
  getCopilotSandboxSettings,
  resolveAgentPolicy,
  type EnabledAgentSandboxPolicy,
} from './agent-policy'

describe(resolveAgentPolicy, () => {
  test('disables the sandbox and allows all permissions without configuration', () => {
    expect(resolveAgentPolicy({configs: [undefined, undefined], runner: 'copilot-cli'})).toEqual(DefaultAgentPolicy)
  })

  test('enables the sandbox when a policy object is configured without `enabled`', () => {
    const config = AgentConfigSchema.parse({sandbox: {network: {allowOutbound: false}}})

    const policy = resolveAgentPolicy({configs: [config], runner: 'copilot-cli'})

    expect(policy.sandbox).toEqual({
      type: 'Enabled',
      filesystem: {readwritePaths: [], readonlyPaths: [], deniedPaths: []},
      network: {allowOutbound: false, allowedHosts: [], blockedHosts: []},
    })
  })

  test('lets later layers override booleans and combines rule lists', () => {
    const global = AgentConfigSchema.parse({
      sandbox: {
        filesystem: {deniedPaths: ['/secrets']},
        network: {allowOutbound: true, allowedHosts: ['registry.npmjs.org']},
      },
      permissions: {denyTools: ['shell(git push)']},
    })
    const scenario = AgentConfigSchema.parse({
      sandbox: {
        network: {allowOutbound: false, allowedHosts: ['github.com', 'registry.npmjs.org']},
      },
      permissions: {allowAllUrls: false, denyTools: ['shell(rm)']},
    })

    const policy = resolveAgentPolicy({configs: [global, scenario], runner: 'copilot-cli'})

    expect(policy).toEqual({
      sandbox: {
        type: 'Enabled',
        filesystem: {readwritePaths: [], readonlyPaths: [], deniedPaths: ['/secrets']},
        network: {allowOutbound: false, allowedHosts: ['registry.npmjs.org', 'github.com'], blockedHosts: []},
      },
      permissions: {
        ...DefaultAgentPolicy.permissions,
        allowAllUrls: false,
        denyTools: ['shell(git push)', 'shell(rm)'],
      },
    })
  })

  test('lets a scenario disable a globally enabled sandbox', () => {
    const global = AgentConfigSchema.parse({sandbox: {filesystem: {deniedPaths: ['/secrets']}}})
    const scenario = AgentConfigSchema.parse({sandbox: false})

    const policy = resolveAgentPolicy({configs: [global, scenario], runner: 'copilot-cli'})

    expect(policy.sandbox).toEqual({type: 'Disabled'})
  })

  test('supports the sandbox for the SDK runner', () => {
    const config = AgentConfigSchema.parse({sandbox: true})

    const policy = resolveAgentPolicy({configs: [config], runner: 'copilot-sdk'})

    expect(policy.sandbox.type).toBe('Enabled')
  })

  test('rejects permissions for the SDK runner', () => {
    const config = AgentConfigSchema.parse({permissions: {denyTools: ['shell(rm)']}})

    expect(() => {
      return resolveAgentPolicy({configs: [config], runner: 'copilot-sdk'})
    }).toThrow('The copilot-sdk runner does not support agent permissions')
  })
})

describe(getCopilotSandboxSettings, () => {
  test('omits unset values so Copilot applies its defaults', () => {
    const sandbox: EnabledAgentSandboxPolicy = {
      type: 'Enabled',
      filesystem: {readwritePaths: [], readonlyPaths: [], deniedPaths: []},
      network: {allowedHosts: [], blockedHosts: []},
    }

    expect(getCopilotSandboxSettings(sandbox)).toEqual({enabled: true})
  })

  test('maps configured values to the Copilot user policy', () => {
    const sandbox: EnabledAgentSandboxPolicy = {
      type: 'Enabled',
      filesystem: {readwritePaths: ['/tmp/cache'], readonlyPaths: [], deniedPaths: ['/secrets']},
      network: {allowOutbound: false, allowedHosts: ['github.com'], blockedHosts: []},
      allowDevToolAccess: false,
    }

    expect(getCopilotSandboxSettings(sandbox)).toEqual({
      enabled: true,
      userPolicy: {
        filesystem: {readwritePaths: ['/tmp/cache'], deniedPaths: ['/secrets']},
        network: {allowOutbound: false, allowedHosts: ['github.com']},
      },
      allowDevToolAccess: false,
    })
  })
})

describe(getCopilotCliPermissionArgs, () => {
  test('allows everything by default', () => {
    expect(getCopilotCliPermissionArgs(DefaultAgentPolicy.permissions)).toEqual(['--allow-all'])
  })

  test('maps granular permissions to CLI flags', () => {
    const args = getCopilotCliPermissionArgs({
      allowAllTools: true,
      allowAllPaths: false,
      allowAllUrls: false,
      allowTools: ['write'],
      denyTools: ['shell(git push)'],
      allowUrls: ['github.com'],
      denyUrls: ['example.com'],
      allowPaths: ['/tmp/cache'],
    })

    expect(args).toEqual([
      '--allow-all-tools',
      '--allow-tool=write',
      '--deny-tool=shell(git push)',
      '--allow-url=github.com',
      '--deny-url=example.com',
      '--add-dir=/tmp/cache',
    ])
  })
})
