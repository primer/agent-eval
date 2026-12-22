use std::{ffi::OsString, path::PathBuf, sync::Once};

use agent_eval::{ConfigKind, parse_config, scenario_image::build_scenario_image};
use clap::{Parser, Subcommand, ValueEnum};
use thiserror::Error;
use tracing::{info, info_span};
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(
    name = "agent-eval",
    version,
    about = "Experimental Rust agent-eval; workload execution is not yet migrated"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Parse a declarative JSON config and print its normalized form.
    /// TODO: Load TypeScript/JavaScript modules through the Node adapter.
    Config {
        #[arg(value_enum)]
        kind: Kind,
        file: PathBuf,
    },
    /// TODO: Migrate benchmark discovery, planning, execution, and merge.
    Benchmark {
        #[command(subcommand)]
        command: WorkloadCommand,
    },
    /// TODO: Migrate experiment discovery, planning, execution, and merge.
    Experiment {
        #[command(subcommand)]
        command: WorkloadCommand,
    },
    /// TODO: Migrate scenario execution and image ownership.
    Scenario {
        #[command(subcommand)]
        command: ScenarioCommand,
    },
    /// TODO: Migrate shared sandbox image builds.
    Sandbox {
        #[command(subcommand)]
        command: SandboxCommand,
    },
    /// TODO: Migrate agent instruction setup.
    Agent {
        #[command(subcommand)]
        command: AgentCommand,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum Kind {
    Benchmark,
    Experiment,
    Scenario,
}

impl From<Kind> for ConfigKind {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::Benchmark => Self::Benchmark,
            Kind::Experiment => Self::Experiment,
            Kind::Scenario => Self::Scenario,
        }
    }
}

#[derive(Debug, Subcommand)]
enum WorkloadCommand {
    Run {
        name: String,
    },
    Plan {
        #[command(subcommand)]
        command: PlanCommand,
    },
    Merge,
}

#[derive(Debug, Subcommand)]
enum PlanCommand {
    Create { name: String },
    Run,
}

#[derive(Debug, Subcommand)]
enum ScenarioCommand {
    Run {
        name: String,
    },
    Image {
        #[command(subcommand)]
        command: ScenarioImageCommand,
    },
}

#[derive(Debug, Subcommand)]
enum ScenarioImageCommand {
    Build {
        name: String,
        #[arg(short, long, default_value = "./scenarios")]
        scenarios: PathBuf,
    },
    Clean {
        name: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum SandboxCommand {
    Image {
        #[command(subcommand)]
        command: SandboxImageCommand,
    },
}

#[derive(Debug, Subcommand)]
enum SandboxImageCommand {
    Build,
}

#[derive(Debug, Subcommand)]
enum AgentCommand {
    Setup,
}

#[derive(Debug, Error)]
pub enum CliError {
    #[error("could not read config {path}: {source}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("could not resolve scenarios directory {path}: {source}")]
    ScenariosDirectory {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("config {path}: {source}")]
    Config {
        path: PathBuf,
        #[source]
        source: agent_eval::ConfigError,
    },
    #[error("could not serialize config: {0}")]
    Serialize(#[from] serde_json::Error),
    #[error(
        "TODO: {0} is not implemented in the Rust scaffold; use @primer/agent-eval for execution"
    )]
    Unsupported(&'static str),
    #[error("{0}")]
    ScenarioImage(#[from] agent_eval::scenario_image::ScenarioImageError),
    #[error("could not initialize async runtime: {0}")]
    Runtime(std::io::Error),
}

/// The embedding process owns presentation and exit; this library never exits.
#[derive(Debug)]
pub struct CliOutput {
    pub exit_code: u8,
    pub stdout: String,
    pub stderr: String,
}

/// Arguments exclude the executable name, as in `process.argv.slice(2)`.
pub fn run(args: impl IntoIterator<Item = impl Into<OsString> + Clone>) -> CliOutput {
    run_internal(args, None)
}

/// Runs a scenario image build using declarative config data loaded by the
/// Node embedding adapter. The standalone binary instead reads scenario JSON.
pub fn run_with_scenario_config(
    args: impl IntoIterator<Item = impl Into<OsString> + Clone>,
    config_json: String,
    config_path: PathBuf,
) -> CliOutput {
    run_internal(args, Some((config_json, config_path)))
}

fn run_internal(
    args: impl IntoIterator<Item = impl Into<OsString> + Clone>,
    scenario_config: Option<(String, PathBuf)>,
) -> CliOutput {
    let cli = match Cli::try_parse_from(
        std::iter::once(OsString::from("agent-eval")).chain(args.into_iter().map(Into::into)),
    ) {
        Ok(cli) => cli,
        Err(error) => {
            return if error.use_stderr() {
                CliOutput {
                    exit_code: 2,
                    stdout: String::new(),
                    stderr: error.to_string(),
                }
            } else {
                CliOutput {
                    exit_code: 0,
                    stdout: error.to_string(),
                    stderr: String::new(),
                }
            };
        }
    };
    match execute(cli.command, scenario_config) {
        Ok(stdout) => CliOutput {
            exit_code: 0,
            stdout,
            stderr: String::new(),
        },
        Err(error) => CliOutput {
            exit_code: 1,
            stdout: String::new(),
            stderr: format!("error: {error}\n"),
        },
    }
}

fn execute(
    command: Command,
    scenario_config: Option<(String, PathBuf)>,
) -> Result<String, CliError> {
    match command {
        Command::Config { kind, file } => {
            if file.extension().is_none_or(|extension| extension != "json") {
                return Err(CliError::Unsupported(
                    "JavaScript/TypeScript config module loading",
                ));
            }
            let json = std::fs::read_to_string(&file).map_err(|source| CliError::Read {
                path: file.clone(),
                source,
            })?;
            let config = parse_config(kind.into(), &json)
                .map_err(|source| CliError::Config { path: file, source })?;
            Ok(format!("{}\n", serde_json::to_string_pretty(&config)?))
        }
        // TODO: Add owned, bounded execution with cancellation and drain-before-cleanup.
        Command::Benchmark { .. } => Err(CliError::Unsupported("benchmark workloads")),
        Command::Experiment { .. } => Err(CliError::Unsupported("experiment workloads")),
        Command::Scenario {
            command:
                ScenarioCommand::Image {
                    command: ScenarioImageCommand::Build { name, scenarios },
                },
        } => {
            let scenarios =
                agent_eval::scenario_image::absolute_path(&scenarios).map_err(|source| {
                    CliError::ScenariosDirectory {
                        path: scenarios.clone(),
                        source,
                    }
                })?;
            let (config_json, config_path) = match scenario_config {
                Some(config) => config,
                None => read_scenario_json(&scenarios, &name)?,
            };
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(CliError::Runtime)?;
            let span = info_span!(
                "scenario_image_build",
                scenario_id = %name,
                image_tag = tracing::field::Empty
            );
            let _entered = span.enter();
            let image = runtime.block_on(build_scenario_image(
                &scenarios,
                &name,
                &config_path,
                &config_json,
            ))?;
            span.record("image_tag", image.as_str());
            info!(scenario_id = %name, image_tag = %image, "Built scenario image");
            Ok(format!("Built scenario image: {image}\n"))
        }
        Command::Scenario { .. } => {
            Err(CliError::Unsupported("scenario workloads and image clean"))
        }
        Command::Sandbox { .. } => Err(CliError::Unsupported("sandbox images")),
        Command::Agent { .. } => Err(CliError::Unsupported("agent setup")),
    }
}

fn read_scenario_json(
    scenarios_directory: &std::path::Path,
    scenario_id: &str,
) -> Result<(String, PathBuf), CliError> {
    let scenario_directory = scenarios_directory.join(scenario_id);
    let config_path = scenario_directory.join("scenario.config.json");
    match std::fs::read_to_string(&config_path) {
        Ok(json) => Ok((json, config_path)),
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
            let module_config = [
                "scenario.config.ts",
                "scenario.config.js",
                "scenario.config.mjs",
                "scenario.config.cjs",
            ]
            .into_iter()
            .map(|name| scenario_directory.join(name))
            .find(|path| path.is_file());
            if let Some(path) = module_config {
                Err(CliError::Unsupported(
                    if path.extension().is_some_and(|ext| ext == "ts") {
                        "JavaScript/TypeScript scenario config loading; use the Node CLI adapter"
                    } else {
                        "JavaScript scenario config loading; use the Node CLI adapter"
                    },
                ))
            } else {
                Err(CliError::Read {
                    path: config_path,
                    source,
                })
            }
        }
        Err(source) => Err(CliError::Read {
            path: config_path,
            source,
        }),
    }
}

/// Initializes process-level tracing once. Libraries emit spans but do not
/// install global subscribers.
pub fn init_tracing() {
    static INITIALIZE: Once = Once::new();
    INITIALIZE.call_once(|| {
        let filter = EnvFilter::try_from_env("AGENT_EVAL_LOG")
            .or_else(|_| EnvFilter::try_from_env("RUST_LOG"))
            .unwrap_or_else(|_| EnvFilter::new("warn"));
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_writer(std::io::stderr)
            .with_ansi(false)
            .try_init();
    });
}
