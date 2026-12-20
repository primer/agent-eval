use std::{ffi::OsString, path::PathBuf};

use agent_eval::{ConfigKind, parse_config};
use clap::{Parser, Subcommand, ValueEnum};
use thiserror::Error;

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
    Build { name: String },
    Clean { name: Option<String> },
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
    match execute(cli.command) {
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

fn execute(command: Command) -> Result<String, CliError> {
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
        Command::Scenario { .. } => Err(CliError::Unsupported("scenario workloads and images")),
        Command::Sandbox { .. } => Err(CliError::Unsupported("sandbox images")),
        Command::Agent { .. } => Err(CliError::Unsupported("agent setup")),
    }
}
