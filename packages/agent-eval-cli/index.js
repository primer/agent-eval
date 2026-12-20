import {loadNative} from '@primer/agent-eval-native/loader'

let binding

export function run(args) {
  binding ??= loadNative('agent-eval-cli', import.meta.url)
  return binding.run(args)
}
