use agent_eval::{ConfigKind, parse_config};
use napi_derive::napi;

fn parse(kind: ConfigKind, json: String) -> napi::Result<String> {
    let config = parse_config(kind, &json)
        .map_err(|error| napi::Error::new(napi::Status::InvalidArg, error.to_string()))?;
    serde_json::to_string(&config)
        .map_err(|error| napi::Error::new(napi::Status::GenericFailure, error.to_string()))
}

#[napi]
pub fn parse_benchmark_config(json: String) -> napi::Result<String> {
    parse(ConfigKind::Benchmark, json)
}

#[napi]
pub fn parse_experiment_config(json: String) -> napi::Result<String> {
    parse(ConfigKind::Experiment, json)
}

#[napi]
pub fn parse_scenario_config(json: String) -> napi::Result<String> {
    parse(ConfigKind::Scenario, json)
}
