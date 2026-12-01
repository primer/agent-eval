import {expect, test} from 'vitest'
import {getAgentSandboxHostConfig} from './security'

type SeccompProfile = {
  defaultAction: string
  syscalls: Array<{names: Array<string>; action: string; includes?: unknown; excludes?: unknown; args?: unknown}>
}

function getSeccompProfile(securityOptions: Array<string>): SeccompProfile {
  const option = securityOptions.find(option => option.startsWith('seccomp='))
  expect(option).toBeDefined()
  return JSON.parse(option!.slice('seccomp='.length))
}

function isUnconditionallyAllowed(profile: SeccompProfile, syscall: string) {
  return profile.syscalls.some(
    rule =>
      rule.action === 'SCMP_ACT_ALLOW' &&
      rule.names.includes(syscall) &&
      !rule.includes &&
      !rule.excludes &&
      !rule.args,
  )
}

test('agent sandbox containers keep Docker protections apart from namespace support', () => {
  const hostConfig = getAgentSandboxHostConfig({appArmor: false})
  const securityOptions: Array<string> = hostConfig.SecurityOpt
  const profile = getSeccompProfile(securityOptions)

  expect(securityOptions.some(option => option.includes('unconfined'))).toBe(false)
  expect(securityOptions).toContain('no-new-privileges:true')
  expect(securityOptions.some(option => option.startsWith('apparmor='))).toBe(false)
  expect(profile.defaultAction).toBe('SCMP_ACT_ERRNO')
  for (const syscall of ['clone', 'mount', 'pivot_root', 'setns', 'umount2', 'unshare']) {
    expect(isUnconditionallyAllowed(profile, syscall)).toBe(true)
  }
  for (const syscall of ['bpf', 'keyctl', 'perf_event_open', 'ptrace', 'reboot']) {
    expect(isUnconditionallyAllowed(profile, syscall)).toBe(false)
  }
  expect(hostConfig.MaskedPaths).toEqual(expect.arrayContaining(['/sys/firmware', '/sys/devices/virtual/powercap']))
})

test('agent sandbox containers use the scoped AppArmor profile when the host has AppArmor', () => {
  const securityOptions: Array<string> = getAgentSandboxHostConfig({appArmor: true}).SecurityOpt

  expect(securityOptions).toContain('apparmor=agent-eval-sandbox')
})
