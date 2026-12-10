import path from 'node:path'
import {defineCommand} from 'citty'
import {getBenchmark} from '../../benchmark/get'
import {createBenchmarkReport} from '../../benchmark/report'
import {createBenchmarkPlan, createBenchmarkPlanManifest, parseBenchmarkPlanManifest} from '../../benchmark/plan'
import {
  createBenchmarkOutput,
  listBenchmarkOutputFiles,
  mergeBenchmarkOutputFiles,
  writeBenchmarkOutput,
} from '../../benchmark/output'
import {createPlanFromManifest, pushPlanScenarioImages, selectPlanTrials, runPlan} from '../../plan'
import {DefaultHost as host} from '../../host'
import {debug, info} from '../../logger'
import {parseScenarioImageRegistry} from '../../scenario/registry'
import {parseShard} from '../../shard'
import {
  benchmarksOption,
  copilotConcurrencyOption,
  containerConcurrencyOption,
  scenarioImageCacheSizeOption,
  scenarioImageRegistryOption,
  getScenarioImageRegistry,
  getConcurrencyValue,
  getOutputPath,
  githubCopilotTokenOption,
  getCopilotToken,
  outputDirectoryOption,
  scenariosOption,
  runnerFilterOption,
  shardOption,
} from '../options'

const benchmarkCommand = defineCommand({
  meta: {
    name: 'benchmark',
    description: 'Run and plan benchmarks',
  },
  subCommands: {
    merge: defineCommand({
      meta: {
        name: 'merge',
        description: 'Merge benchmark results from a sharded plan into a single result',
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

        const outputs = await listBenchmarkOutputFiles({
          outputDirectory,
        })
        const outputFiles = outputs.map(outputFile => {
          return outputFile[0]
        })
        const output = await mergeBenchmarkOutputFiles({
          outputs: outputFiles,
          outputDirectory,
        })
        await writeBenchmarkOutput({
          output,
          outputPath,
        })
        const outputFilePaths = outputs.map(outputFile => {
          return outputFile[1]
        })

        for (const outputFilePath of outputFilePaths) {
          debug('Deleting benchmark shard output file: %s', path.relative(process.cwd(), outputFilePath))
          await host.fs.promises.unlink(outputFilePath)
        }

        info('Successfully merged benchmark results into: %s', path.relative(process.cwd(), outputPath))
      },
    }),
    plan: defineCommand({
      meta: {
        name: 'plan',
        description: 'Create a plan for a benchmark run that can be ran later across machines',
      },
      subCommands: {
        create: defineCommand({
          meta: {
            name: 'plan',
            description: 'Create a benchmark plan',
          },
          args: {
            benchmarks: benchmarksOption,
            name: {
              type: 'positional',
              description: 'The name of the benchmark to plan',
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
            info(`Planning benchmark: %s`, args.name)

            const benchmarksDirectory = path.resolve(args.benchmarks)
            const scenariosDirectory = path.resolve(args.scenarios)
            const outputPath = path.resolve(args['output-path'])

            debug({
              benchmarksDirectory,
              scenariosDirectory,
              outputPath,
            })

            const benchmark = await getBenchmark({
              benchmarksDirectory,
              scenariosDirectory,
              name: args.name,
            })
            const plan = createBenchmarkPlan({
              benchmark,
            })
            const manifest = createBenchmarkPlanManifest({
              benchmark,
              plan,
            })
            const contents = JSON.stringify(manifest, null, 2)

            await host.fs.promises.mkdir(path.dirname(outputPath), {
              recursive: true,
            })
            await host.fs.promises.writeFile(outputPath, contents, 'utf-8')

            info('Wrote benchmark plan to: %s', path.relative(process.cwd(), outputPath))
          },
        }),
        'push-images': defineCommand({
          meta: {
            name: 'push-images',
            description: 'Build each scenario image in a benchmark plan once and push it to a registry',
          },
          args: {
            benchmarks: benchmarksOption,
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
            const scenariosDirectory = path.resolve(args.scenarios)
            const registry = parseScenarioImageRegistry(args['scenario-image-registry'])
            const shard = args.shard ? parseShard(args.shard) : undefined
            const planPath = path.resolve(args['plan-path'])

            debug({
              benchmarksDirectory,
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
            const manifest = await parseBenchmarkPlanManifest({
              benchmarksDirectory,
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
            description: 'Run a description plan from a manifest',
          },
          args: {
            benchmarks: benchmarksOption,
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
            const manifest = await parseBenchmarkPlanManifest({
              benchmarksDirectory,
              contents,
              scenariosDirectory,
            })

            info('Running benchmark: %s %s', manifest.benchmark.name, shard ? `(${shard.order}/${shard.total})` : '')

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
            const output = createBenchmarkOutput({
              benchmark: manifest.benchmark,
              runPlanResult,
            })
            await writeBenchmarkOutput({
              output,
              outputPath,
            })
            process.stdout.write(`${createBenchmarkReport({benchmark: manifest.benchmark, runPlanResult})}\n`)
          },
        }),
      },
    }),
    run: defineCommand({
      meta: {
        name: 'run',
        description: 'Run a benchmark',
      },
      args: {
        benchmarks: benchmarksOption,
        'copilot-concurrency': copilotConcurrencyOption,
        'container-concurrency': containerConcurrencyOption,
        'scenario-image-cache-size': scenarioImageCacheSizeOption,
        name: {
          type: 'positional',
          description: 'The name of the benchmark to run',
          required: true,
        },
        'output-dir': outputDirectoryOption,
        scenarios: scenariosOption,
        token: githubCopilotTokenOption,
      },
      async run({args}) {
        info(`Running benchmark: %s`, args.name)

        const benchmarksDirectory = path.resolve(args.benchmarks)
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
          copilotConcurrency,
          containerConcurrency,
          scenarioImageCacheSize,
          outputPath,
          resultsDirectory,
          scenariosDirectory,
        })

        const benchmark = await getBenchmark({
          benchmarksDirectory,
          scenariosDirectory,
          name: args.name,
        })
        const plan = createBenchmarkPlan({
          benchmark,
        })
        const runPlanResult = await runPlan({
          artifactsDirectory,
          copilotConcurrency,
          containerConcurrency,
          copilotToken,
          plan,
          scenarioImageCacheSize,
        })
        const output = createBenchmarkOutput({
          benchmark,
          runPlanResult,
        })
        await writeBenchmarkOutput({
          output,
          outputPath,
        })
        process.stdout.write(`${createBenchmarkReport({benchmark, runPlanResult})}\n`)
      },
    }),
  },
})

export {benchmarkCommand as benchmark}
