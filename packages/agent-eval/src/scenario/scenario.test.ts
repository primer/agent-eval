import {afterEach, expect, test, vi} from 'vitest'
import {DefaultHost, VirtualHost} from '../host'
import {VirtualSandbox, type RunOptions, type Sandbox} from '../sandbox'
import {getScenario} from './get'
import {listScenarios} from './list'
import {defaultScenarioSetup} from './scenario'

function createRecordingSandbox(packageJson: string) {
  const host = VirtualHost.create({
    '/home/sandbox/workspace/package.json': packageJson,
  })
  const sandbox: Sandbox = new VirtualSandbox(host)
  const commands: Array<{command: string; args: Array<string>; options?: RunOptions}> = []

  vi.spyOn(sandbox, 'runCommand').mockImplementation(async (command, args = [], options) => {
    commands.push({command, args, options})
    return {stdout: '', stderr: '', exitCode: 0}
  })

  return {sandbox, commands}
}

afterEach(() => {
  vi.restoreAllMocks()
})

function createHost() {
  return VirtualHost.create({
    '/scenarios/example/package.json': '{}',
    '/scenarios/example/scenario.config.ts': 'export default {prompt: "Create a page", description: "Example"}',
    '/scenarios/example/scenario.test.ts': '',
  })
}

test('getScenario and listScenarios accept an options object with an injected host', async () => {
  const host = createHost()
  const expected = {
    id: 'example',
    directory: '/scenarios/example',
    prompt: 'Create a page',
    description: 'Example',
    tags: [],
    checks: [],
    judges: [],
    image: {
      type: 'Default',
    },
    setup: defaultScenarioSetup,
  }

  await expect(getScenario({host, directory: '/scenarios', name: 'example'})).resolves.toEqual(expected)
  await expect(listScenarios({host, directory: '/scenarios'})).resolves.toEqual([expected])
})

test('getScenario and listScenarios use DefaultHost when host is omitted', async () => {
  const host = createHost()
  vi.spyOn(DefaultHost.fs, 'existsSync').mockImplementation(host.fs.existsSync)
  vi.spyOn(DefaultHost.fs.promises, 'stat').mockImplementation(host.fs.promises.stat)
  vi.spyOn(DefaultHost.fs.promises, 'readdir').mockImplementation(host.fs.promises.readdir)
  vi.spyOn(DefaultHost.fs.promises, 'readFile').mockImplementation(host.fs.promises.readFile)
  const loadModule = vi.spyOn(DefaultHost, 'loadModule').mockImplementation(host.loadModule.bind(host))

  await expect(getScenario({directory: '/scenarios', name: 'example'})).resolves.toMatchObject({id: 'example'})
  await expect(listScenarios({directory: '/scenarios'})).resolves.toMatchObject([{id: 'example'}])
  expect(loadModule).toHaveBeenCalledWith('/scenarios/example/scenario.config.ts')
})

test('getScenario reports a missing name with the supplied directory', async () => {
  await expect(getScenario({host: createHost(), directory: '/scenarios', name: 'missing'})).rejects.toThrow(
    'Scenario "missing" was not found in: /scenarios',
  )
})

test('defaultScenarioSetup uses npm when no package manager is configured', async () => {
  const {sandbox, commands} = createRecordingSandbox(JSON.stringify({scripts: {build: 'tsc'}}))

  await defaultScenarioSetup({sandbox})

  expect(commands.slice(-2).map(({command, args}) => ({command, args}))).toEqual([
    {command: 'npm', args: ['install']},
    {command: 'npm', args: ['run', 'build']},
  ])
})

test.each([
  {packageManager: 'npm@10.8.2', name: 'npm'},
  {packageManager: 'pnpm@10.1.0', name: 'pnpm'},
  {packageManager: 'yarn@4.6.0', name: 'yarn'},
  {
    packageManager:
      'yarn@4.6.0+sha512.5383cc12567a95f1d668fbe762dfe0075c595b4bfff433be478dbbe24e05251a8e8c3eb992a986667c1d53b6c3a9c85b8398c35a960587fbd9fa3a0915406728',
    name: 'yarn',
  },
])(
  'default scenario setup uses mise for the configured $packageManager package manager',
  async ({packageManager, name}) => {
    const {sandbox, commands} = createRecordingSandbox(
      JSON.stringify({
        packageManager,
        scripts: {build: 'tsc'},
      }),
    )

    await defaultScenarioSetup({sandbox})

    expect(commands.slice(-2)).toEqual([
      expect.objectContaining({
        command: 'mise',
        args: ['exec', '--', name, 'install'],
      }),
      expect.objectContaining({
        command: 'mise',
        args: ['exec', '--', name, 'run', 'build'],
      }),
    ])
  },
)

test('defaultScenarioSetup skips the build when the package has no build script', async () => {
  const {sandbox, commands} = createRecordingSandbox('{}')

  await defaultScenarioSetup({sandbox})

  expect(commands.at(-1)).toMatchObject({command: 'npm', args: ['install']})
})
