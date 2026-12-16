import path from 'node:path'
import Queue from 'p-queue'
import pino from 'pino'
import {expect, test, vi} from 'vitest'
import {parseCheckConfig, type CheckConfig, type CheckConfigRun} from '../check'
import {isMessageType} from '../copilot-cli'
import {VirtualHost} from '../host'
import {parseJudgeConfig} from '../judge'
import {getLogger, withLogger} from '../logger'
import {AGENTS_DIR, CONTAINER_WORKDIR, COPILOT_DIR, SKILLS_DIR, VirtualSandbox, type Sandbox} from '../sandbox'
import {defineConfig} from '../scenario/config'
import {createToolCallCheck} from '../scenario/tool-call'
import {ControlTreatment} from '../treatment'
import {runTrial} from './run'
import type {Trial} from './trial'

function isCopilotSdkRunner(command: string, args: ReadonlyArray<string> = []): boolean {
  return command === 'node' && args[0] === '/opt/agent-eval/sdk-runner/run.cjs'
}

async function createLifecycleFixture(runner: Trial['runner'] = 'copilot-sdk') {
  const host = VirtualHost.create({
    '/home/sandbox/workspace/package.json': '{}',
    [`${COPILOT_DIR}/config.json`]: '{}',
    [`${AGENTS_DIR}/config.json`]: '{}',
  })
  const sandbox: Sandbox = await VirtualSandbox.create({host})
  const trial: Trial = {
    id: 'trial',
    model: {name: 'gpt-5.5', reasoningEffort: 'high'},
    runner,
    treatment: {...ControlTreatment},
    scenario: {
      id: 'example',
      directory: '/scenarios/example',
      prompt: 'Update the example',
      tags: [],
      judges: [],
      image: {type: 'Default'},
      checks: [],
    },
  }
  const runCommand = vi.spyOn(sandbox, 'runCommand').mockImplementation(async (command, args = []) => {
    if (args.includes('--usage-output-file')) {
      await sandbox.writeFile(args[args.indexOf('--usage-output-file') + 1], '{"modelMetrics":{}}')
    }
    if (isCopilotSdkRunner(command, args) || args.includes('--usage-output-file')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          type: 'result',
          timestamp: '2026-09-15T00:00:00.000Z',
          sessionId: 'session',
          exitCode: 0,
          usage: {
            premiumRequests: 0,
            totalApiDurationMs: 0,
            sessionDurationMs: 0,
            codeChanges: {linesAdded: 0, linesRemoved: 0, filesModified: []},
          },
        }),
      }
    }
    if (command === '/opt/agent-eval/copilot/bin/copilot') {
      return {exitCode: 1, stderr: '', stdout: ''}
    }
    if (command === 'printenv') {
      return {exitCode: 0, stderr: '', stdout: '/home/node/.npm-global/bin:/usr/bin\n'}
    }
    if (['npm', 'npx', 'cp', 'mv', 'rm'].includes(command)) {
      return {exitCode: 0, stderr: '', stdout: ''}
    }
    throw new Error(`Unexpected command: ${command}`)
  })

  return {
    artifactsDirectory: '/artifacts',
    copilotQueue: new Queue({concurrency: 1}),
    copilotToken: 'test-token',
    host,
    sandbox,
    trial,
    runCommand,
  }
}

test('runTrial stops after setup rejection and leaves sandbox disposal to its caller', async () => {
  const fixture = await createLifecycleFixture()
  const error = new Error('setup failed')
  const dispose = vi.spyOn(fixture.sandbox, Symbol.asyncDispose)
  const laterSetup = vi.fn()
  fixture.trial.scenario.setup = async () => {
    throw error
  }
  fixture.trial.treatment.setup = laterSetup

  {
    await using sandbox = fixture.sandbox

    await expect(runTrial({...fixture, sandbox})).rejects.toBe(error)

    expect(laterSetup).not.toHaveBeenCalled()
    expect(fixture.runCommand).not.toHaveBeenCalled()
    expect(fixture.host.fs.existsSync('/artifacts/trial')).toBe(false)
    expect(dispose).not.toHaveBeenCalled()
  }
  expect(dispose).toHaveBeenCalledOnce()
})

test.each(['copilot-cli', 'copilot-sdk'] as const)(
  'runTrial propagates task failure without verification or taking sandbox ownership (runner: %s)',
  async runner => {
    const fixture = await createLifecycleFixture(runner)
    const error = new Error('agent command failed')
    const dispose = vi.spyOn(fixture.sandbox, Symbol.asyncDispose)
    const check = vi.fn<Trial['scenario']['checks'][number]['run']>()
    fixture.trial.scenario.checks = [{name: 'check', files: [], run: check}]
    fixture.runCommand.mockRejectedValueOnce(error)

    {
      await using sandbox = fixture.sandbox

      await expect(runTrial({...fixture, sandbox})).rejects.toBe(error)

      expect(check).not.toHaveBeenCalled()
      expect(fixture.host.fs.existsSync('/artifacts/trial')).toBe(false)
      expect(dispose).not.toHaveBeenCalled()
    }
    expect(dispose).toHaveBeenCalledOnce()
  },
)

test('runTrial preserves failed evaluation data and saves artifacts when walkthrough capture fails', async () => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  const logger = pino({enabled: false})
  const warn = vi.spyOn(logger, 'warn')
  const setupOrder: Array<string> = []
  fixture.trial.scenario.setup = async () => {
    setupOrder.push('scenario')
  }
  fixture.trial.setup = async () => {
    setupOrder.push('trial')
  }
  fixture.trial.treatment.setup = async () => {
    setupOrder.push('treatment')
  }
  fixture.trial.scenario.checks = [
    {
      name: 'check',
      files: [],
      async run() {
        expect(setupOrder).toEqual(['scenario', 'trial', 'treatment'])
        return [{type: 'outcomes', outcomes: [{type: 'outcome', status: 'failed', annotations: []}]}]
      },
    },
  ]

  const result = await withLogger({logger}, () => runTrial({...fixture, sandbox}))

  expect(result.walkthrough).toEqual({type: 'Unavailable'})
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({model: fixture.trial.model.name, exitCode: 1}),
    '[%s] Unable to capture walkthrough',
    fixture.trial.id,
  )
  expect(result.checks).toEqual([
    {
      check: {name: 'check', description: undefined, files: []},
      result: {type: 'outcomes', outcomes: [{type: 'outcome', status: 'failed', annotations: []}]},
    },
  ])
  await expect(
    fixture.host.fs.promises.readFile(`${result.artifacts.workspaceDirectory}/package.json`, 'utf8'),
  ).resolves.toBe('{}')
})

test('checks can map configured judge results after judges run', async () => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  const rubric = {
    name: 'Search feedback',
    scores: [{value: 1, description: 'Clear feedback'}],
  }
  const report = {
    score: 1,
    rationale: 'The label identifies the input.',
    findings: [{filepath: 'search.ts', snippet: 'Search projects', explanation: 'A clear label'}],
  }
  const reportPaths: string[] = []
  const command = fixture.runCommand.getMockImplementation()!
  fixture.runCommand.mockImplementation(async (...call) => {
    const [name, args = []] = call
    if (args.includes('--usage-output-file')) {
      const prompt = args[args.indexOf('--prompt') + 1]!
      const reportPath = prompt.match(/## Report file\n\n"([^"]+)"/)?.[1]
      if (reportPath) {
        expect(fixture.copilotQueue.pending).toBe(1)
        expect(args[args.indexOf('--model') + 1]).toBe('gpt-5.5')
        const score = reportPaths.length === 1 ? 2 : report.score
        reportPaths.push(reportPath)
        await sandbox.writeFile(reportPath, JSON.stringify({...report, score}))
      }
    }
    if (name === 'rm' && reportPaths.includes(args.at(-1)!)) {
      await fixture.host.fs.promises.unlink(path.join(CONTAINER_WORKDIR, args.at(-1)!))
    }
    return command(...call)
  })
  const model = fixture.trial.model
  const config = defineConfig({
    prompt: fixture.trial.scenario.prompt,
    checks: [
      {
        name: 'feedback score',
        async run({getJudgeResult}) {
          expect(reportPaths).toHaveLength(2)
          const verdict = getJudgeResult('Search feedback')
          expect(verdict).toEqual({type: 'result', ...report})
          await expect(sandbox.exists(reportPaths[0]!)).resolves.toBe(false)
          const invalidVerdict = getJudgeResult('Invalid feedback')
          expect(getJudgeResult('missing')).toBeUndefined()
          if (verdict?.type !== 'result' || invalidVerdict?.type !== 'error') {
            throw new Error('Expected a valid verdict followed by an invalid score')
          }
          verdict.findings.length = 0
          expect(getJudgeResult('Search feedback')).toEqual({type: 'result', ...report})
          return {
            measurements: [
              {type: 'measurement', value: verdict.score, annotations: [{message: verdict.rationale}]},
              {type: 'error', message: invalidVerdict.message},
            ],
          }
        },
      },
    ],
  })
  fixture.trial.scenario.checks = [
    await parseCheckConfig(fixture.host, fixture.trial.scenario.directory, config.checks[0]),
  ]
  fixture.trial.scenario.judges = [
    await parseJudgeConfig(fixture.host, fixture.trial.scenario.directory, {...rubric, model}),
    await parseJudgeConfig(fixture.host, fixture.trial.scenario.directory, {
      ...rubric,
      name: 'Invalid feedback',
      model,
    }),
  ]

  const result = await runTrial({...fixture, sandbox})

  expect(result.checks.map(check => check.result)).toEqual([
    {
      type: 'measurements',
      measurements: [
        {type: 'measurement', value: 1, annotations: [{message: report.rationale}]},
        {type: 'error', message: 'Judge "Invalid feedback" returned an unconfigured score: 2', annotations: []},
      ],
    },
  ])
  expect(result.judges.map(judge => judge.result)).toEqual([
    {type: 'result', ...report},
    {type: 'error', message: 'Judge "Invalid feedback" returned an unconfigured score: 2'},
  ])
  expect(new Set(reportPaths).size).toBe(2)
})

test('a judge execution failure prevents checks from running', async () => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  const command = fixture.runCommand.getMockImplementation()!
  const error = new Error('judge failed')
  fixture.runCommand.mockImplementation(async (...call) => {
    if (call[1]?.includes('--usage-output-file')) {
      throw error
    }
    return command(...call)
  })
  fixture.trial.scenario.judges = [{name: 'quality', files: [], scores: [{value: 1, description: 'Good'}]}]
  const check = vi.fn<Trial['scenario']['checks'][number]['run']>()
  fixture.trial.scenario.checks = [{name: 'check', files: [], run: check}]

  await expect(runTrial({...fixture, sandbox})).rejects.toBe(error)
  expect(check).not.toHaveBeenCalled()
  expect(fixture.host.fs.existsSync('/artifacts/trial')).toBe(false)
})

test('checks receive missing reports and reject ambiguous judge names', async () => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  const judge = {name: 'quality', files: [], scores: [{value: 1, description: 'Good'}]}
  fixture.trial.scenario.judges = [judge, {...judge, name: 'duplicate'}, {...judge, name: 'duplicate'}]
  const run: CheckConfigRun = async ({getJudgeResult}) => {
    expect(getJudgeResult('quality')).toEqual({type: 'unknown'})
    expect(() => getJudgeResult('duplicate')).toThrow('Multiple judges named "duplicate"')
    return {outcomes: []}
  }
  fixture.trial.scenario.checks = [
    await parseCheckConfig(fixture.host, fixture.trial.scenario.directory, {name: 'check', run}),
  ]

  const result = await runTrial({...fixture, sandbox})

  expect(result.judges.map(output => output.result)).toEqual([{type: 'unknown'}, {type: 'unknown'}, {type: 'unknown'}])
})

test.each(['copilot-cli', 'copilot-sdk'] as const)(
  'runTrial gives checks independent messages and preserves the transcript (runner: %s)',
  async runner => {
    const fixture = await createLifecycleFixture(runner)
    await using sandbox = fixture.sandbox
    using clone = vi.spyOn(globalThis, 'structuredClone')
    const event = {
      type: 'tool.execution_start',
      id: 'tool-event',
      timestamp: '2026-09-15T00:00:00.000Z',
      parentId: '',
      data: {
        toolCallId: 'tool-call',
        toolName: 'skill',
        arguments: {skill: 'feedback'},
        turnId: 'turn',
        model: 'gpt-5.5',
      },
    }
    const runCommand = fixture.runCommand.getMockImplementation()!
    fixture.runCommand.mockImplementation(async (...call) => {
      const [command, args = []] = call
      const result = await runCommand(...call)
      if (!isCopilotSdkRunner(command, args) && !args.includes('--usage-output-file')) {
        return result
      }

      return {
        ...result,
        stdout: [JSON.stringify(event), result.stdout].join('\n'),
      }
    })
    fixture.trial.scenario.checks = [
      await parseCheckConfig(fixture.host, fixture.trial.scenario.directory, {
        name: 'normalize-arguments',
        run(input) {
          const {messages} = input
          expect(input.messages).toBe(messages)
          expect(structuredClone(messages)).toEqual(messages)
          const message = messages?.find(message => isMessageType(message, 'tool.execution_start'))
          if (message && typeof message.data.arguments === 'object') {
            message.data.arguments.skill = 'normalized'
          }
          if (messages) {
            messages.length = 0
          }
          expect(input.messages).toBe(messages)
          return {outcomes: []}
        },
      } satisfies CheckConfig),
      await parseCheckConfig(
        fixture.host,
        fixture.trial.scenario.directory,
        createToolCallCheck({
          name: 'feedback-skill',
          toolName: 'skill',
          matchArguments: {skill: 'feedback'},
        }),
      ),
    ]

    const result = await runTrial({...fixture, sandbox})

    expect(result.checks[1].result).toEqual({
      type: 'outcomes',
      outcomes: [
        {
          type: 'outcome',
          id: 'tool-called',
          status: 'passed',
          annotations: [{message: 'Tool "skill" was requested'}],
        },
      ],
    })
    expect(result.agent.sessions[0].messages[0]).toEqual(event)
    expect(JSON.parse(JSON.stringify(result.agent)).sessions[0].messages[0]).toEqual(event)
    expect(clone).toHaveBeenCalledTimes(3)
  },
)

test.each(['parsed', 'direct'] as const)('runTrial does not clone unused messages for %s checks', async kind => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  using clone = vi.spyOn(globalThis, 'structuredClone')
  fixture.trial.scenario.checks = [
    kind === 'parsed'
      ? await parseCheckConfig(fixture.host, fixture.trial.scenario.directory, {
          name: 'file-check',
          run() {
            return {outcomes: []}
          },
        })
      : {
          name: 'file-check',
          files: [],
          async run() {
            return [{type: 'outcomes', outcomes: []}]
          },
        },
  ]

  await runTrial({...fixture, sandbox})

  expect(clone).not.toHaveBeenCalled()
})

test.each([
  [{name: 'gpt-5.5', reasoningEffort: 'high'}, '--reasoning-effort'],
  [{name: 'fusion', reasoningEffort: 'standard'}, '--fusion-tier'],
] as const)('saves a walkthrough captured using the trial variant %j', async (model, effortFlag) => {
  const fixture = await createLifecycleFixture('copilot-cli')
  fixture.trial.model = model
  await using sandbox = fixture.sandbox
  const command = fixture.runCommand.getMockImplementation()!
  fixture.runCommand.mockImplementation(async (...call) => {
    const [name, args = [], options] = call
    if (name === '/opt/agent-eval/copilot/bin/copilot' && options?.allowNonZeroExitCode) {
      const modelIndex = args.indexOf('--model')
      const effortIndex = args.indexOf(effortFlag)
      if (args[modelIndex + 1] !== model.name || args[effortIndex + 1] !== model.reasoningEffort) {
        return {exitCode: 1, stdout: '', stderr: 'Model or effort is not available'}
      }
      await sandbox.writeFile('walkthrough/screenshot.png', 'screenshot')
      return {exitCode: 0, stdout: '', stderr: ''}
    }
    return await command(...call)
  })

  const result = await runTrial({...fixture, sandbox})

  expect(result.walkthrough).toEqual({type: 'Screenshot', filepath: 'walkthrough/screenshot.png'})
  await expect(
    fixture.host.fs.promises.readFile(path.join(result.artifacts.walkthroughDirectory, 'screenshot.png'), 'utf8'),
  ).resolves.toBe('screenshot')
})

test('activates the bundled browser only after the task finishes', async () => {
  const fixture = await createLifecycleFixture()
  await using sandbox = fixture.sandbox
  await sandbox.writeFile('agent-browser.json', '{"userAgent":"project"}')

  await runTrial({...fixture, sandbox})

  const calls = fixture.runCommand.mock.calls
  const taskIndex = calls.findIndex(([command, args]) => {
    return isCopilotSdkRunner(command, args)
  })
  const skillIndex = calls.findIndex(([command]) => {
    return command === 'cp'
  })
  const captureIndex = calls.findIndex(([command]) => {
    return command === '/opt/agent-eval/copilot/bin/copilot'
  })
  expect(taskIndex).toBeGreaterThanOrEqual(0)
  expect(skillIndex).toBeGreaterThan(taskIndex)
  expect(captureIndex).toBeGreaterThan(skillIndex)
  expect(calls[skillIndex]).toEqual([
    'cp',
    ['-R', '/opt/agent-eval/agent-browser/skills/agent-browser', `${SKILLS_DIR}/agent-browser`],
    {user: '1000:1000'},
  ])
  expect(calls[captureIndex]?.[2]?.env?.PATH).toBe(
    '/opt/agent-eval/agent-browser/bin:/home/node/.npm-global/bin:/usr/bin',
  )
  expect(calls[captureIndex]?.[2]?.env?.AGENT_BROWSER_EXECUTABLE_PATH).toBe('/usr/bin/chromium')
  await expect(sandbox.readFile('agent-browser.json')).resolves.toBe('{"userAgent":"project"}')
  expect(
    calls.some(([command]) => {
      return command === 'npm' || command === 'npx'
    }),
  ).toBe(false)
})

test.each(['cp', '/opt/agent-eval/copilot/bin/copilot'])(
  'restores an existing browser skill when %s fails',
  async failedCommand => {
    const fixture = await createLifecycleFixture()
    const skillDirectory = `${SKILLS_DIR}/agent-browser`
    await fixture.host.fs.promises.mkdir(skillDirectory, {recursive: true})
    await fixture.host.fs.promises.mkdir('/tmp', {recursive: true})
    await fixture.host.fs.promises.writeFile(`${skillDirectory}/SKILL.md`, 'original skill')
    const command = fixture.runCommand.getMockImplementation()!
    const error = new Error('capture setup failed')
    fixture.runCommand.mockImplementation(async (...args) => {
      const [name, commandArgs = []] = args
      if (name === 'mv') {
        await fixture.host.fs.promises.rename(commandArgs[0]!, commandArgs[1]!)
      }
      if (name === 'cp') {
        await fixture.host.fs.promises.mkdir(commandArgs[2]!, {recursive: true})
        await fixture.host.fs.promises.writeFile(`${commandArgs[2]}/SKILL.md`, 'walkthrough skill')
      }
      if (name === 'rm') {
        await fixture.host.fs.promises.rm(commandArgs[1]!, {recursive: true, force: true})
      }
      if (args[0] === failedCommand) {
        throw error
      }
      return await command(...args)
    })
    await using sandbox = fixture.sandbox

    await expect(runTrial({...fixture, sandbox})).rejects.toBe(error)

    await expect(fixture.host.fs.promises.readFile(`${skillDirectory}/SKILL.md`, 'utf8')).resolves.toBe(
      'original skill',
    )
    expect(await fixture.host.fs.promises.readdir('/tmp')).toEqual([])
  },
)

test('restores a dangling browser skill symlink after capture', async () => {
  const fixture = await createLifecycleFixture()
  const skillDirectory = `${SKILLS_DIR}/agent-browser`
  await fixture.host.fs.promises.mkdir(SKILLS_DIR, {recursive: true})
  await using sandbox = fixture.sandbox
  const readdir = sandbox.readdir.bind(sandbox)
  vi.spyOn(sandbox, 'readdir').mockImplementation(async directory => {
    if (directory === SKILLS_DIR) {
      return ['agent-browser']
    }
    return await readdir(directory)
  })

  await runTrial({...fixture, sandbox})

  const moves = fixture.runCommand.mock.calls.filter(([name]) => {
    return name === 'mv'
  })
  expect(moves).toHaveLength(2)
  expect(moves[0]?.[1]?.[0]).toBe(skillDirectory)
  expect(moves[1]?.[1]).toEqual([moves[0]?.[1]?.[1], skillDirectory])
})

test('preserves capture and browser skill cleanup errors', async () => {
  const fixture = await createLifecycleFixture()
  const command = fixture.runCommand.getMockImplementation()!
  const captureError = new Error('capture setup failed')
  const cleanupError = new Error('skill cleanup failed')
  fixture.runCommand.mockImplementation(async (...args) => {
    if (args[0] === 'cp') {
      throw captureError
    }
    if (args[0] === 'rm') {
      throw cleanupError
    }
    return await command(...args)
  })
  await using sandbox = fixture.sandbox

  await expect(runTrial({...fixture, sandbox})).rejects.toMatchObject({
    message: 'Failed to capture the walkthrough and clean up its skill',
    errors: [captureError, cleanupError],
    cause: cleanupError,
  })
})

test('runTrial admits task commands through the shared concurrency limit', async () => {
  const first = await createLifecycleFixture()
  const second = await createLifecycleFixture()
  await using firstSandbox = first.sandbox
  await using secondSandbox = second.sandbox
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const secondQueued = Promise.withResolvers<void>()
  const command = first.runCommand.getMockImplementation()!
  first.runCommand.mockImplementationOnce(async (...args) => {
    started.resolve()
    await release.promise
    return command(...args)
  })
  const queued = () => {
    if (first.copilotQueue.size === 1) {
      secondQueued.resolve()
    }
  }
  first.copilotQueue.on('add', queued)
  const running: Array<ReturnType<typeof runTrial>> = []
  const firstRun = runTrial({...first, sandbox: firstSandbox})
  running.push(firstRun)
  const firstSettled = Promise.allSettled([firstRun])

  try {
    await started.promise
    const secondRun = runTrial({...second, sandbox: secondSandbox, copilotQueue: first.copilotQueue})
    running.push(secondRun)
    const secondSettled = Promise.allSettled([secondRun])
    await secondQueued.promise

    expect(second.runCommand).not.toHaveBeenCalled()

    release.resolve()
    await expect(firstSettled).resolves.toMatchObject([{status: 'fulfilled'}])
    await expect(secondSettled).resolves.toMatchObject([{status: 'fulfilled'}])
    expect(
      second.runCommand.mock.calls.some(([name, args]) => {
        return isCopilotSdkRunner(name, args)
      }),
    ).toBe(true)
  } finally {
    release.resolve()
    await Promise.allSettled(running)
    first.copilotQueue.off('add', queued)
  }
})

test.each(['copilot-cli', 'copilot-sdk'] as const)(
  'withholds check files during the task and restores them for verification (runner: %s)',
  async runner => {
    const host = VirtualHost.create({
      '/scenarios/example/package.json': '{}',
      '/scenarios/example/scenario.config.ts': '',
      '/scenarios/example/scenario.test.ts': 'legacy test',
      '/scenarios/example/vitest.config.scenario.ts': 'private check config',
      '/scenarios/example/checks/reference.json': 'private reference',
      '/home/sandbox/workspace/src/reference.json': 'ordinary source',
      [`${COPILOT_DIR}/config.json`]: '{}',
      [`${AGENTS_DIR}/config.json`]: '{}',
    })
    await using sandbox: Sandbox = await VirtualSandbox.create({host})
    const checkRun = vi.fn<Trial['scenario']['checks'][number]['run']>(async ({sandbox: checkSandbox}) => {
      await expect(checkSandbox.readFile('vitest.config.scenario.ts')).resolves.toBe('private check config')
      await expect(checkSandbox.readFile('checks/reference.json')).resolves.toBe('private reference')
      await expect(checkSandbox.readFile('src/reference.json')).resolves.toBe('ordinary source')
      return [{type: 'outcomes', outcomes: [{type: 'outcome', status: 'passed', annotations: []}]}]
    })
    const trial: Trial = {
      id: 'trial',
      model: {name: 'gpt-5.5', reasoningEffort: 'high'},
      runner,
      treatment: ControlTreatment,
      scenario: {
        id: 'example',
        directory: '/scenarios/example',
        prompt: 'Update the example',
        tags: [],
        judges: [],
        image: {type: 'Default'},
        checks: [
          {
            name: 'custom-check',
            files: [
              {
                filepath: '/scenarios/example/vitest.config.scenario.ts',
                relativePath: 'vitest.config.scenario.ts',
              },
              {
                filepath: '/scenarios/example/checks/reference.json',
                relativePath: 'checks/reference.json',
              },
            ],
            run: checkRun,
          },
        ],
      },
    }
    let taskCalls = 0
    const copilotQueue = new Queue({concurrency: 1})
    vi.spyOn(sandbox, 'runCommand').mockImplementation(async (command, args = []) => {
      if (
        (command === '/opt/agent-eval/copilot/bin/copilot' && args.includes(trial.scenario.prompt)) ||
        isCopilotSdkRunner(command, args)
      ) {
        taskCalls++
        expect(copilotQueue.pending).toBe(1)
        expect(command).toBe(runner === 'copilot-sdk' ? 'node' : '/opt/agent-eval/copilot/bin/copilot')
        if (runner === 'copilot-sdk') {
          expect(JSON.parse(await sandbox.readFile(args[1]))).toMatchObject({
            model: trial.model.name,
            reasoningEffort: trial.model.reasoningEffort,
            prompt: trial.scenario.prompt,
          })
        } else {
          const usagePath = args[args.indexOf('--usage-output-file') + 1]
          await sandbox.writeFile(usagePath, JSON.stringify({modelMetrics: {'gpt-5.5': {usage: {outputTokens: 42}}}}))
        }
        await expect(sandbox.exists('vitest.config.scenario.ts')).resolves.toBe(false)
        await expect(sandbox.exists('checks/reference.json')).resolves.toBe(false)
        await expect(sandbox.exists('scenario.test.ts')).resolves.toBe(false)
        await expect(sandbox.readFile('src/reference.json')).resolves.toBe('ordinary source')
      }
      return {
        exitCode: 0,
        stderr: '',
        stdout:
          command === '/opt/agent-eval/copilot/bin/copilot' || isCopilotSdkRunner(command, args)
            ? JSON.stringify({
                type: 'result',
                timestamp: '2026-09-15T00:00:00.000Z',
                sessionId: 'session',
                exitCode: 0,
                usage: {
                  premiumRequests: 0,
                  totalApiDurationMs: 0,
                  sessionDurationMs: 0,
                  codeChanges: {linesAdded: 0, linesRemoved: 0, filesModified: []},
                },
              })
            : '',
      }
    })

    const result = await runTrial({
      artifactsDirectory: '/artifacts',
      copilotQueue,
      copilotToken: 'test-token',
      host,
      sandbox,
      trial,
    })

    expect(taskCalls).toBe(1)
    expect(result.agent.sessions[0].outputTokens).toBe(runner === 'copilot-cli' ? 42 : 0)
    expect(checkRun).toHaveBeenCalledOnce()
    expect(result.checks[0]?.result).toEqual({
      type: 'outcomes',
      outcomes: [{type: 'outcome', status: 'passed', annotations: []}],
    })
  },
)

test.each(['copilot-cli', 'copilot-sdk'] as const)(
  'preserves separate task, judge, and walkthrough traces in trial artifacts (runner: %s)',
  async runner => {
    const host = VirtualHost.create({
      [`${COPILOT_DIR}/config.json`]: '{}',
      [`${AGENTS_DIR}/config.json`]: '{}',
      '/home/sandbox/workspace/package.json': '{}',
    })
    await using sandbox: Sandbox = await VirtualSandbox.create({host})
    const traces = new Map<string, string>()
    vi.spyOn(sandbox, 'runCommand').mockImplementation(async (command, args = [], options) => {
      if (command === '/opt/agent-eval/copilot/bin/copilot' || isCopilotSdkRunner(command, args)) {
        const env = options?.env ?? {}
        expect(env).toMatchObject({
          COPILOT_OTEL_ENABLED: 'true',
          COPILOT_OTEL_EXPORTER_TYPE: 'file',
          OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: 'false',
        })
        const filepath = env.COPILOT_OTEL_FILE_EXPORTER_PATH
        expect(filepath).toMatch(new RegExp(`^${COPILOT_DIR}/otel-.*\\.jsonl$`))
        expect(traces.has(filepath)).toBe(false)
        const contents = `${JSON.stringify({name: `session-${traces.size}`})}\n`
        traces.set(filepath, contents)
        await sandbox.writeFile(filepath, contents)
        if (args.includes('--usage-output-file')) {
          await sandbox.writeFile(args[args.indexOf('--usage-output-file') + 1], '{"modelMetrics":{}}')
        }
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            type: 'result',
            timestamp: '2026-10-24T00:00:00.000Z',
            sessionId: `session-${traces.size}`,
            exitCode: 0,
            usage: {
              premiumRequests: 0,
              totalApiDurationMs: 0,
              sessionDurationMs: 0,
              codeChanges: {linesAdded: 0, linesRemoved: 0, filesModified: []},
            },
          }),
        }
      }
      return {exitCode: 0, stderr: '', stdout: ''}
    })

    const result = await runTrial({
      artifactsDirectory: '/artifacts',
      copilotQueue: new Queue({concurrency: 1}),
      copilotToken: 'test-token',
      host,
      sandbox,
      trial: {
        id: 'trial',
        model: {name: 'gpt-5.5', reasoningEffort: 'high'},
        runner,
        treatment: ControlTreatment,
        scenario: {
          id: 'example',
          directory: '/scenarios/example',
          prompt: 'Build a page',
          tags: [],
          checks: [],
          judges: [{name: 'quality', files: [], scores: [{value: 1, description: 'Good'}]}],
          image: {type: 'Default'},
        },
      },
    })

    expect(traces.size).toBe(3)
    for (const [filepath, contents] of traces) {
      const savedPath = path.join(result.artifacts.copilotConfigDirectory, path.basename(filepath))
      await expect(host.fs.promises.readFile(savedPath, 'utf8')).resolves.toBe(contents)
    }
  },
)

test('runTrial runs queued Copilot sessions in the logger context of their trial', async () => {
  const copilotQueue = new Queue({concurrency: 1})
  const fixtures = await Promise.all([createLifecycleFixture(), createLifecycleFixture()])
  const loggers = fixtures.map(() => {
    return pino({enabled: false})
  })
  const sessionLoggers = fixtures.map(fixture => {
    fixture.trial.scenario.judges = [{name: 'quality', files: [], scores: [{value: 1, description: 'Good'}]}]
    const sessionLoggers: Array<unknown> = []
    const command = fixture.runCommand.getMockImplementation()!
    fixture.runCommand.mockImplementation(async (...call) => {
      if (isCopilotSdkRunner(call[0], call[1]) || call[1]?.includes('--usage-output-file')) {
        sessionLoggers.push(getLogger().logger)
      }
      return await command(...call)
    })
    return sessionLoggers
  })

  await Promise.all(
    fixtures.map(async (fixture, index) => {
      await using sandbox = fixture.sandbox
      return await withLogger({logger: loggers[index]!}, () => {
        return runTrial({...fixture, copilotQueue, sandbox})
      })
    }),
  )

  expect(sessionLoggers[0]).toEqual([loggers[0], loggers[0]])
  expect(sessionLoggers[1]).toEqual([loggers[1], loggers[1]])
})
