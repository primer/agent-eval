use std::{collections::HashSet, fmt, num::NonZeroU32};

use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigKind {
    Benchmark,
    Experiment,
    Scenario,
}

impl fmt::Display for ConfigKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Benchmark => "benchmark",
            Self::Experiment => "experiment",
            Self::Scenario => "scenario",
        })
    }
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("invalid {kind} config at {path}: {source}")]
    Parse {
        kind: ConfigKind,
        path: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("invalid {kind} config at {path}: {message}")]
    Constraint {
        kind: ConfigKind,
        path: String,
        message: String,
    },
    #[error("unsupported {kind} config at {path}: TODO migrate {feature}")]
    Unsupported {
        kind: ConfigKind,
        path: String,
        feature: &'static str,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum Config {
    Benchmark(BenchmarkConfig),
    Experiment(ExperimentConfig),
    Scenario(ScenarioConfig),
}

/// A non-blank name/path, constructed only through parsing.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Name(String);

impl Name {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for Name {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        if value.trim().is_empty() {
            return Err(serde::de::Error::custom("must not be blank"));
        }
        Ok(Self(value))
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Model {
    Name(Name),
    Variant(ModelVariant),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModelVariant {
    pub name: Name,
    #[serde(default)]
    pub reasoning_efforts: Vec<ReasoningEffort>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Standard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Runner {
    CopilotCli,
    CopilotSdk,
}

fn default_runners() -> Vec<Runner> {
    vec![Runner::CopilotCli]
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum ScenarioReference {
    Name(Name),
    Path(InlineScenario),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InlineScenario {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
    pub path: Name,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Capability {
    pub name: Name,
    pub scenarios: Vec<ScenarioReference>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Treatment {
    pub name: Name,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BenchmarkConfig {
    pub name: Name,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attempts: Option<NonZeroU32>,
    pub models: Vec<Model>,
    #[serde(default = "default_runners")]
    pub runners: Vec<Runner>,
    pub capabilities: Vec<Capability>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(try_from = "ExperimentInput")]
pub struct ExperimentConfig {
    pub name: Name,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attempts: Option<NonZeroU32>,
    pub models: Vec<Model>,
    #[serde(default = "default_runners")]
    pub runners: Vec<Runner>,
    #[serde(flatten)]
    pub target: ExperimentTarget,
    pub treatments: Vec<Treatment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExperimentInput {
    name: Name,
    description: String,
    attempts: Option<NonZeroU32>,
    models: Vec<Model>,
    #[serde(default = "default_runners")]
    runners: Vec<Runner>,
    scenarios: Option<Vec<ScenarioReference>>,
    benchmark: Option<Name>,
    treatments: Vec<Treatment>,
}

impl TryFrom<ExperimentInput> for ExperimentConfig {
    type Error = &'static str;

    fn try_from(input: ExperimentInput) -> Result<Self, Self::Error> {
        let target = match (input.scenarios, input.benchmark) {
            (Some(scenarios), None) => ExperimentTarget::Scenarios { scenarios },
            (None, Some(benchmark)) => ExperimentTarget::Benchmark { benchmark },
            _ => return Err("provide exactly one of scenarios or benchmark"),
        };
        Ok(Self {
            name: input.name,
            description: input.description,
            attempts: input.attempts,
            models: input.models,
            runners: input.runners,
            target,
            treatments: input.treatments,
        })
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum ExperimentTarget {
    Scenarios { scenarios: Vec<ScenarioReference> },
    Benchmark { benchmark: Name },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub prompt: Name,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub checks: Vec<serde_json::Value>,
    #[serde(default)]
    pub judges: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<Image>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Image {
    Reference(Name),
    Named(NamedImage),
    Build(BuildImage),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NamedImage {
    pub name: Name,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BuildImage {
    pub dockerfile: Name,
    #[serde(default = "default_context")]
    pub context: Name,
    #[serde(default)]
    pub args: std::collections::BTreeMap<String, String>,
}

fn default_context() -> Name {
    Name(".".to_owned())
}

/// Parse raw declarative input. No filesystem effects or workload execution.
pub fn parse_config(kind: ConfigKind, json: &str) -> Result<Config, ConfigError> {
    match kind {
        ConfigKind::Benchmark => {
            let config: BenchmarkConfig = parse(kind, json)?;
            runners(kind, &config.runners)?;
            unique(
                kind,
                "capabilities",
                config.capabilities.iter().map(|c| c.name.as_str()),
            )?;
            for (index, capability) in config.capabilities.iter().enumerate() {
                let path = format!("capabilities[{index}].scenarios");
                if capability.scenarios.is_empty() {
                    return constraint(kind, &path, "must contain at least one scenario");
                }
                unique(kind, &path, capability.scenarios.iter().map(scenario_name))?;
            }
            Ok(Config::Benchmark(config))
        }
        ConfigKind::Experiment => {
            let config: ExperimentConfig = parse(kind, json)?;
            runners(kind, &config.runners)?;
            unique(
                kind,
                "treatments",
                config.treatments.iter().map(|t| t.name.as_str()),
            )?;
            for treatment in &config.treatments {
                if treatment.name.as_str() == "Control"
                    || (matches!(config.target, ExperimentTarget::Benchmark { .. })
                        && treatment.name.as_str() == "Benchmark")
                {
                    return constraint(kind, "treatments", "reserved treatment name");
                }
            }
            Ok(Config::Experiment(config))
        }
        ConfigKind::Scenario => {
            let config: ScenarioConfig = parse(kind, json)?;
            for (path, values) in [("checks", &config.checks), ("judges", &config.judges)] {
                if !values.is_empty() {
                    return Err(ConfigError::Unsupported {
                        kind,
                        path: path.to_owned(),
                        feature: "checks, judges, and the JavaScript callback bridge",
                    });
                }
            }
            if let Some(Image::Build(image)) = &config.image
                && image.args.contains_key("AGENT_EVAL_BASE_IMAGE")
            {
                return constraint(kind, "image.args", "AGENT_EVAL_BASE_IMAGE is reserved");
            }
            Ok(Config::Scenario(config))
        }
    }
}

fn parse<T: DeserializeOwned>(kind: ConfigKind, json: &str) -> Result<T, ConfigError> {
    let mut deserializer = serde_json::Deserializer::from_str(json);
    let value = serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        ConfigError::Parse {
            kind,
            path: error.path().to_string(),
            source: error.into_inner(),
        }
    })?;
    deserializer.end().map_err(|source| ConfigError::Parse {
        kind,
        path: ".".to_owned(),
        source,
    })?;
    Ok(value)
}

fn runners(kind: ConfigKind, values: &[Runner]) -> Result<(), ConfigError> {
    if values.is_empty() || values.iter().collect::<HashSet<_>>().len() != values.len() {
        return constraint(kind, "runners", "must be nonempty and unique");
    }
    Ok(())
}

fn unique<'a>(
    kind: ConfigKind,
    path: &str,
    values: impl Iterator<Item = &'a str>,
) -> Result<(), ConfigError> {
    let mut names = HashSet::new();
    for name in values {
        if !names.insert(name) {
            return constraint(kind, path, format!("duplicate name {name:?}"));
        }
    }
    Ok(())
}

fn scenario_name(reference: &ScenarioReference) -> &str {
    match reference {
        ScenarioReference::Name(name) => name.as_str(),
        ScenarioReference::Path(scenario) => scenario.name.as_ref().map_or_else(
            || {
                scenario
                    .path
                    .as_str()
                    .trim_end_matches(['/', '\\'])
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or("")
            },
            Name::as_str,
        ),
    }
}

fn constraint<T>(
    kind: ConfigKind,
    path: &str,
    message: impl Into<String>,
) -> Result<T, ConfigError> {
    Err(ConfigError::Constraint {
        kind,
        path: path.to_owned(),
        message: message.into(),
    })
}
