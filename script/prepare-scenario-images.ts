import {setPlanPreparation} from '../packages/agent-eval/dist/cli/prepare-plan.js'
import {buildScenarioImages, selectLocalFixtures} from './build-scenario-images.ts'

setPlanPreparation(async scenarios => {
  await buildScenarioImages(await selectLocalFixtures(scenarios), {fixturesOnly: true})
})
