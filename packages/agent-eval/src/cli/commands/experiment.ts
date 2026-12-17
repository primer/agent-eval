import path from 'node:path'
import {defineCommand} from 'citty'
import {getExperiment} from '../../experiment/get'
import {createExperimentReport} from '../../experiment/report'
import {
  createExperimentOutput,
  listExperimentOutputFiles,
  mergeExperimentOutputFiles,
  writeExperimentOutput,
} from '../../experiment/output'
import {createExperimentPlan, createExperimentPlanManifest, parseExperimentPlanManifest} from '../../experiment/plan'
import {DefaultHost as host} from '../../host'
import {debug, info} from '../../logger'
import {createPlanFromManifest, selectPlanTrials, runPlan} from '../../plan'
import {createAttemptReport} from '../../report/attempts'
import {parseShard} from '../../shard'
import {
  benchmarksOption,
  copilotConcurrencyOption,
  containerConcurrencyOption,
  scenarioImageCacheSizeOption,
  containerMemoryOption,
  containerCpusOption,
  getContainerResources,
  experimentsOption,
  getConcurrencyValue,
  getCopilotToken,
  getOutputPath,
  githubCopilotTokenOption,
  outputDirectoryOption,
  scenariosOption,
  runnerFilterOption,
  shardOption,
} from '../options'

const experimentCommand = defineCommand({
  meta: {
    name: 'experiment',
    description: 'Run and plan experiments',
  },
  subCommands: {
    merge: defineCommand({
      meta: {
        name: 'merge',
        description: 'Merge experiment results from a sharded plan into a single result',
      },
      args: {
        'output-dir': outputDirectoryOption,
      },
      async run({args}) {
        const outputDirectory = path.resolve(args['output-dir'])
        const outputPath = getOutputPath(outputDirectory)

        debug({
          outputDirectory,
          outputPath,
        })

        const outputs = await listExperimentOutputFiles({outputDirectory})
        const output = await mergeExperimentOutputFiles({
          outputs: outputs.map(([shardOutput]) => {
            return shardOutput
          }),
          outputDirectory,
        })
        const attemptReport = createAttemptReport(output)
        await writeExperimentOutput({
          output,
          outputPath,
        })

        for (const [, outputFilePath] of outputs) {
          debug('Deleting experiment shard output file: %s', path.relative(process.cwd(), outputFilePath))
          await host.fs.promises.unlink(outputFilePath)
        }

        info('Successfully merged experiment results into: %s', path.relative(process.cwd(), outputPath))
        if (attemptReport) {
          process.stdout.write(`${attemptReport}\n`)
        }
      },
    }),
    plan: defineCommand({
      meta: {
        name: 'plan',
        description: 'Create and run experiment plans',
      },
      subCommands: {
        create: defineCommand({
          meta: {
            name: 'create',
            description: 'Create an experiment plan',
          },
          args: {
            benchmarks: benchmarksOption,
            experiments: experimentsOption,
            name: {
              type: 'positional',
              description: 'The name of the experiment to plan',
              required: true,
            },
            'output-path': {
              type: 'string',
              description: 'The path to write the plan to',
              default: 'plan.json',
            },
            scenarios: scenariosOption,
          },
          async run({args}) {
            info('Planning experiment: %s', args.name)

            const benchmarksDirectory = path.resolve(args.benchmarks)
            const experimentsDirectory = path.resolve(args.experiments)
            const scenariosDirectory = path.resolve(args.scenarios)
            const outputPath = path.resolve(args['output-path'])

            debug({
              benchmarksDirectory,
              experimentsDirectory,
              scenariosDirectory,
              outputPath,
            })

            const experiment = await getExperiment({
              benchmarksDirectory,
              experimentsDirectory,
              scenariosDirectory,
              name: args.name,
            })
            const plan = createExperimentPlan({
              experiment,
            })
            const manifest = createExperimentPlanManifest({
              experiment,
              plan,
            })

            await host.fs.promises.mkdir(path.dirname(outputPath), {
              recursive: true,
            })
            await host.fs.promises.writeFile(outputPath, JSON.stringify(manifest, null, 2), 'utf-8')

            info('Wrote experiment plan to: %s', path.relative(process.cwd(), outputPath))
          },
        }),
        run: defineCommand({
          meta: {
            name: 'run',
            description: 'Run an experiment plan from a manifest',
          },
          args: {
            benchmarks: benchmarksOption,
            experiments: experimentsOption,
            'copilot-concurrency': copilotConcurrencyOption,
            'container-concurrency': containerConcurrencyOption,
            'scenario-image-cache-size': scenarioImageCacheSizeOption,
            'container-memory': containerMemoryOption,
            'container-cpus': containerCpusOption,
            'output-dir': outputDirectoryOption,
            'plan-path': {
              type: 'string',
              description: 'The path to the plan to run',
              default: './plan.json',
            },
            scenarios: scenariosOption,
            runner: runnerFilterOption,
            shard: shardOption,
            token: githubCopilotTokenOption,
          },
          async run({args}) {
            const benchmarksDirectory = path.resolve(args.benchmarks)
            const experimentsDirectory = path.resolve(args.experiments)
            const copilotConcurrency = getConcurrencyValue(args['copilot-concurrency'], 'copilot-concurrency')
            const containerConcurrency = getConcurrencyValue(args['container-concurrency'], 'container-concurrency')
            const scenarioImageCacheSize =
              args['scenario-image-cache-size'] === undefined
                ? undefined
                : getConcurrencyValue(args['scenario-image-cache-size'], 'scenario-image-cache-size')
            const containerResources = getContainerResources(args)
            const scenariosDirectory = path.resolve(args.scenarios)
            const resultsDirectory = path.resolve(args['output-dir'])
            const artifactsDirectory = path.join(resultsDirectory, 'artifacts')
            const shard = args.shard ? parseShard(args.shard) : undefined
            const outputPath = getOutputPath(resultsDirectory, shard)
            const copilotToken = getCopilotToken(args.token)
            const planPath = path.resolve(args['plan-path'])

            debug({
              artifactsDirectory,
              benchmarksDirectory,
              experimentsDirectory,
              copilotConcurrency,
              containerConcurrency,
              containerResources,
              scenarioImageCacheSize,
              outputPath,
              resultsDirectory,
              scenariosDirectory,
              shard,
            })

            info('Parsing plan manifest from: %s', path.relative(process.cwd(), planPath))
            if (!host.fs.existsSync(planPath)) {
              throw new Error(`Plan file does not exist: ${planPath}`)
            }

            const contents = await host.fs.promises.readFile(planPath, 'utf-8')
            const manifest = await parseExperimentPlanManifest({
              benchmarksDirectory,
              experimentsDirectory,
              contents,
              scenariosDirectory,
            })

            info('Running experiment: %s %s', manifest.experiment.name, shard ? `(${shard.order}/${shard.total})` : '')

            const plan = createPlanFromManifest({
              trials: selectPlanTrials({
                trials: manifest.trials,
                runner: args.runner,
                shard,
              }),
            })
            const runPlanResult = await runPlan({
              artifactsDirectory,
              copilotConcurrency,
              containerConcurrency,
              containerResources,
              copilotToken,
              plan,
              scenarioImageCacheSize,
            })
            const output = createExperimentOutput({experiment: manifest.experiment, runPlanResult})
            await writeExperimentOutput({output, outputPath})
            const reports = [
              createExperimentReport({experiment: manifest.experiment, runPlanResult}),
              createAttemptReport(output),
            ]
            process.stdout.write(`${reports.filter(Boolean).join('\n\n')}\n`)
          },
        }),
      },
    }),
    run: defineCommand({
      meta: {
        name: 'run',
        description: 'Run an experiment',
      },
      args: {
        benchmarks: benchmarksOption,
        experiments: experimentsOption,
        'copilot-concurrency': copilotConcurrencyOption,
        'container-concurrency': containerConcurrencyOption,
        'scenario-image-cache-size': scenarioImageCacheSizeOption,
        'container-memory': containerMemoryOption,
        'container-cpus': containerCpusOption,
        name: {
          type: 'positional',
          description: 'The name of the experiment to run',
          required: true,
        },
        'output-dir': outputDirectoryOption,
        scenarios: scenariosOption,
        token: githubCopilotTokenOption,
      },
      async run({args}) {
        info('Running experiment: %s', args.name)

        const benchmarksDirectory = path.resolve(args.benchmarks)
        const experimentsDirectory = path.resolve(args.experiments)
        const copilotConcurrency = getConcurrencyValue(args['copilot-concurrency'], 'copilot-concurrency')
        const containerConcurrency = getConcurrencyValue(args['container-concurrency'], 'container-concurrency')
        const scenarioImageCacheSize =
          args['scenario-image-cache-size'] === undefined
            ? undefined
            : getConcurrencyValue(args['scenario-image-cache-size'], 'scenario-image-cache-size')
        const containerResources = getContainerResources(args)
        const scenariosDirectory = path.resolve(args.scenarios)
        const resultsDirectory = path.resolve(args['output-dir'])
        const artifactsDirectory = path.join(resultsDirectory, 'artifacts')
        const outputPath = getOutputPath(resultsDirectory)
        const copilotToken = getCopilotToken(args.token)

        debug({
          artifactsDirectory,
          benchmarksDirectory,
          experimentsDirectory,
          copilotConcurrency,
          containerConcurrency,
          containerResources,
          scenarioImageCacheSize,
          outputPath,
          resultsDirectory,
          scenariosDirectory,
        })

        const experiment = await getExperiment({
          benchmarksDirectory,
          experimentsDirectory,
          scenariosDirectory,
          name: args.name,
        })
        const plan = createExperimentPlan({experiment})
        const runPlanResult = await runPlan({
          artifactsDirectory,
          copilotConcurrency,
          containerConcurrency,
          containerResources,
          copilotToken,
          plan,
          scenarioImageCacheSize,
        })
        const output = createExperimentOutput({experiment, runPlanResult})
        await writeExperimentOutput({
          output,
          outputPath,
        })
        const reports = [createExperimentReport({experiment, runPlanResult}), createAttemptReport(output)]
        process.stdout.write(`${reports.filter(Boolean).join('\n\n')}\n`)
      },
    }),
  },
})

export {experimentCommand as experiment}
