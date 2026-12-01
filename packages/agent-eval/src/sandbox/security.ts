import type Docker from 'dockerode'
// Copied from moby/profiles (Apache-2.0) as vendored by moby/moby at docker-v29.1.3.
import dockerDefaultSeccompProfile from './profiles/docker-default-seccomp.json' with {type: 'json'}

/**
 * Name of the AppArmor profile shipped in `profiles/agent-eval-sandbox.apparmor`.
 * Docker hosts with AppArmor must load it before running the agent sandbox.
 */
const AGENT_SANDBOX_APPARMOR_PROFILE = 'agent-eval-sandbox'

type SeccompRule = {
  names: Array<string>
  action: string
  comment?: string
}

type SeccompProfile = {
  defaultAction: string
  syscalls: Array<SeccompRule>
}

const agentSandboxSeccompRule: SeccompRule = {
  names: ['clone', 'mount', 'pivot_root', 'setns', 'umount2', 'unshare'],
  action: 'SCMP_ACT_ALLOW',
  comment:
    "Allow Copilot's bubblewrap sandbox to create and enter namespaces. Without CAP_SYS_ADMIN the kernel only permits these inside user namespaces the container creates.",
}

/**
 * Docker's default seccomp profile plus the namespace syscalls bubblewrap
 * needs. Docker otherwise only allows these with CAP_SYS_ADMIN.
 */
const agentSandboxSeccompProfile: SeccompProfile = {
  ...dockerDefaultSeccompProfile,
  syscalls: [...dockerDefaultSeccompProfile.syscalls, agentSandboxSeccompRule],
}

type AgentSandboxHostConfigOptions = {
  appArmor: boolean
}

/**
 * Docker settings for containers that run Copilot's command sandbox. They keep
 * Docker's default protections except for what bubblewrap requires:
 *
 * - Seccomp allows the namespace syscalls in `agentSandboxSeccompRule`.
 * - AppArmor uses `agent-eval-sandbox`, which adds mount rules to
 *   docker-default, when the host has AppArmor.
 * - `/proc` is not masked, because the kernel refuses the fresh `/proc` mount
 *   bubblewrap creates while parts of `/proc` are covered. `/sys` stays masked,
 *   and `no-new-privileges` keeps the non-root agent from gaining root to use
 *   the unmasked files.
 * - The TUN device is allowed for slirp4netns networking.
 */
function getAgentSandboxHostConfig({appArmor}: AgentSandboxHostConfigOptions): Docker.HostConfig {
  return {
    SecurityOpt: [
      `seccomp=${JSON.stringify(agentSandboxSeccompProfile)}`,
      'no-new-privileges:true',
      ...(appArmor ? [`apparmor=${AGENT_SANDBOX_APPARMOR_PROFILE}`] : []),
    ],
    MaskedPaths: ['/sys/devices/virtual/powercap', '/sys/firmware'],
    ReadonlyPaths: [],
    DeviceCgroupRules: ['c 10:200 rwm'],
  }
}

export {AGENT_SANDBOX_APPARMOR_PROFILE, getAgentSandboxHostConfig}
