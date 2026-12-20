export type Runner = 'copilot-cli' | 'copilot-sdk'
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'standard'
export type Model = string | {name: string; reasoningEfforts?: Array<ReasoningEffort>}
export type ScenarioReference = string | {path: string; name?: string}
export type Treatment = {name: string}
export type Capability = {name: string; scenarios: Array<ScenarioReference>}
type CommonInput = {
  name: string
  description: string
  attempts?: number
  models: Array<Model>
  runners?: Array<Runner>
}
export type BenchmarkInput = CommonInput & {capabilities: Array<Capability>}
export type ExperimentInput = CommonInput & {treatments: Array<Treatment>} & (
    {scenarios: Array<ScenarioReference>; benchmark?: never} | {benchmark: string; scenarios?: never}
  )
export type Image = string | {name: string} | {dockerfile: string; context?: string; args?: Record<string, string>}
export type ScenarioInput = {
  prompt: string
  description?: string
  tags?: Array<string>
  checks?: []
  judges?: []
  image?: Image
}
export type BenchmarkConfig = BenchmarkInput & {runners: Array<Runner>}
export type ExperimentConfig = ExperimentInput & {runners: Array<Runner>}
export type ScenarioConfig = ScenarioInput & {tags: Array<string>; checks: []; judges: []}
export declare function parseBenchmarkConfig(input: unknown): BenchmarkConfig
export declare function parseExperimentConfig(input: unknown): ExperimentConfig
export declare function parseScenarioConfig(input: unknown): ScenarioConfig
