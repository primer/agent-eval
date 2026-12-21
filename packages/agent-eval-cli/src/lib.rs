use napi_derive::napi;

#[napi(object)]
pub struct CliOutput {
    pub exit_code: u32,
    pub stdout: String,
    pub stderr: String,
}

#[napi]
pub fn parse_config(kind: String, json: String) -> napi::Result<String> {
    let kind = match kind.as_str() {
        "benchmark" => agent_eval::ConfigKind::Benchmark,
        "experiment" => agent_eval::ConfigKind::Experiment,
        "scenario" => agent_eval::ConfigKind::Scenario,
        _ => {
            return Err(napi::Error::new(
                napi::Status::InvalidArg,
                format!("Unsupported config kind: {kind}"),
            ));
        }
    };
    let config = agent_eval::parse_config(kind, &json)
        .map_err(|error| napi::Error::new(napi::Status::InvalidArg, error.to_string()))?;
    serde_json::to_string(&config)
        .map_err(|error| napi::Error::new(napi::Status::GenericFailure, error.to_string()))
}

#[napi]
pub fn run(args: Vec<String>) -> CliOutput {
    agent_eval_cli::init_tracing();
    let output = agent_eval_cli::run(args);
    CliOutput {
        exit_code: u32::from(output.exit_code),
        stdout: output.stdout,
        stderr: output.stderr,
    }
}

#[napi(js_name = "runWithScenarioConfig")]
pub fn run_with_scenario_config(
    args: Vec<String>,
    config_json: String,
    config_path: String,
) -> CliOutput {
    agent_eval_cli::init_tracing();
    let output = agent_eval_cli::run_with_scenario_config(
        args,
        config_json,
        std::path::PathBuf::from(config_path),
    );
    CliOutput {
        exit_code: u32::from(output.exit_code),
        stdout: output.stdout,
        stderr: output.stderr,
    }
}
