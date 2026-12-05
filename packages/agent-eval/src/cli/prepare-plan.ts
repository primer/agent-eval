import type {Plan} from '../plan'
import type {Scenario} from '../scenario/scenario'

let prepare: ((scenarios: ReadonlyArray<Scenario>) => Promise<void>) | undefined

function setPlanPreparation(callback: NonNullable<typeof prepare>) {
  prepare = callback
}

async function preparePlan(plan: Plan): Promise<void> {
  if (prepare) {
    await prepare(Array.from(new Set(plan.trials.map(trial => trial.scenario))))
  }
}

export {preparePlan, setPlanPreparation}
