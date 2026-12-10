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
import {createPlanFromManifest, pushPlanScenarioImages, selectPlanTrials, runPlan} from '../../plan'
import {parseScenarioImageRegistry} from '../../scenario/registry'
import {parseShard} from '../../shard'
import {
  benchmarksOption,
  copilotConcurrencyOption,
  containerConcurrencyOption,
  scenarioImageCacheSizeOption,
  scenarioImageRegistryOption,
  getScenarioImageRegistry,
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
        await writeExperimentOutput({
          output,
          outputPath,
        })

        for (const [, outputFilePath] of outputs) {
          debug('Deleting experiment shard output file: %s', path.relative(process.cwd(), outputFilePath))
          await host.fs.promises.unlink(outputFilePath)
        }

        info('Successfully merged experiment results into: %s', path.relative(process.cwd(), outputPath))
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
        'push-images': defineCommand({
          meta: {
            name: 'push-images',
            description: 'Build each scenario image in a experiment plan once and push it to a registry',
          },
          args: {
            benchmarks: benchmarksOption,
            experiments: experimentsOption,
            'plan-path': {
              type: 'string',
              description: 'The path to the plan',
              default: './plan.json',
            },
            scenarios: scenariosOption,
            'scenario-image-registry': {
              ...scenarioImageRegistryOption,
              required: true,
            },
            shard: {
              type: 'string',
              description: "The share of the plan's unique scenario images to push, formatted as order/total",
            },
          },
          async run({args}) {
            const benchmarksDirectory = path.resolve(args.benchmarks)
            const experimentsDirectory = path.resolve(args.experiments)
            const scenariosDirectory = path.resolve(args.scenarios)
            const registry = parseScenarioImageRegistry(args['scenario-image-registry'])
            const shard = args.shard ? parseShard(args.shard) : undefined
            const planPath = path.resolve(args['plan-path'])

            debug({
              benchmarksDirectory,
              experimentsDirectory,
              planPath,
              registry,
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
            const plan = createPlanFromManifest({
              trials: manifest.trials,
            })
            const {images} = await pushPlanScenarioImages({
              plan,
              registry,
              ...(shard === undefined ? {} : {shard}),
            })

            for (const image of images) {
              info('%s scenario image for %s: %s', image.pushed ? 'Pushed' : 'Found', image.scenario, image.reference)
            }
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
            'scenario-image-registry': scenarioImageRegistryOption,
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
            const scenarioImageRegistry = getScenarioImageRegistry(args['scenario-image-registry'])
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
              scenarioImageCacheSize,
              scenarioImageRegistry,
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
              copilotToken,
              plan,
              scenarioImageCacheSize,
              ...(scenarioImageRegistry === undefined ? {} : {scenarioImageRegistry}),
            })
            const output = createExperimentOutput({experiment: manifest.experiment, runPlanResult})
            await writeExperimentOutput({output, outputPath})
            process.stdout.write(`${createExperimentReport({experiment: manifest.experiment, runPlanResult})}\n`)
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
          copilotToken,
          plan,
          scenarioImageCacheSize,
        })
        const output = createExperimentOutput({experiment, runPlanResult})
        await writeExperimentOutput({
          output,
          outputPath,
        })
        process.stdout.write(`${createExperimentReport({experiment, runPlanResult})}\n`)
      },
    }),
  },
})

export {experimentCommand as experiment}
