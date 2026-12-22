use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashMap, HashSet},
    fs, io,
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use bollard::{
    Docker, body_full,
    query_parameters::{
        BuildImageOptionsBuilder, ListImagesOptionsBuilder, RemoveImageOptionsBuilder,
    },
};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tar::{Builder, Header};
use thiserror::Error;
use tracing::{Instrument, debug, info, info_span};

use crate::{
    Config, ConfigKind,
    config::{BuildImage, Image, parse_config},
};

const DEFAULT_DOCKER_IMAGE: &str = "node:26.10.0-slim";
const BASE_IMAGE_BUILD_ARG: &str = "AGENT_EVAL_BASE_IMAGE";
const RUN_IMAGE_LABEL: &str = "dev.primer.agent-eval.run";
const BUILD_OWNER_LABEL: &str = "dev.primer.agent-eval.build-owner";
const SANDBOX_BASE_LABEL: &str = "dev.primer.agent-eval.sandbox-base";
const SANDBOX_PARENT_LABEL: &str = "dev.primer.agent-eval.sandbox-parent";
const DEFAULT_IGNORED: [&str; 5] = [".cache", ".next", "dist", ".turbo", "node_modules"];
const FALLBACK_DOCKERFILE: &str = r#"ARG BASE_IMAGE
ARG TOOLS_IMAGE

FROM ${TOOLS_IMAGE} AS tools
FROM ${BASE_IMAGE}

COPY --from=tools /opt/agent-eval /opt/agent-eval

USER root

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates chromium curl ffmpeg git \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://mise.run -o /tmp/install-mise.sh \
    && MISE_VERSION=v2026.12.3 MISE_INSTALL_PATH=/usr/local/bin/mise sh /tmp/install-mise.sh \
    && rm /tmp/install-mise.sh

RUN mkdir -p /etc/mise \
    && printf '%s\n' '[settings]' 'idiomatic_version_file_enable_tools = ["npm", "pnpm", "yarn"]' > /etc/mise/config.toml

RUN mkdir -p \
    /home/sandbox/workspace \
    /home/node/.copilot/agents \
    /home/node/.agents/skills \
  && chown -R node:node \
    /home/sandbox \
    /home/node/.copilot \
    /home/node/.agents

USER node

RUN mkdir -p /home/node/.npm-global \
  && npm config set prefix /home/node/.npm-global

RUN printf '%s\n' '{"mcpServers":{}}' > /home/node/.copilot/mcp-config.json

ENV PATH="/home/node/.npm-global/bin:${PATH}"
ENV MISE_BACKENDS_PNPM="aqua:pnpm/pnpm"
ENV MISE_SYSTEM_CONFIG_FILE="/etc/mise/config.toml"

WORKDIR /home/sandbox/workspace

CMD ["sleep", "infinity"]
"#;

#[derive(Debug, Error)]
pub enum ScenarioImageError {
    #[error("scenario {scenario}: {stage}: {source}")]
    Io {
        scenario: String,
        stage: &'static str,
        #[source]
        source: io::Error,
    },
    #[error("scenario {scenario}: {source}")]
    Config {
        scenario: String,
        #[source]
        source: crate::config::ConfigError,
    },
    #[error("scenario name must be a single path component: {0}")]
    InvalidScenarioName(String),
    #[error("scenario {scenario}: expected {expected} at {path}")]
    MissingPath {
        scenario: String,
        expected: &'static str,
        path: PathBuf,
    },
    #[error("scenario {scenario}: image build failed at {stage} for {image_tag}: {source}")]
    Docker {
        scenario: String,
        image_tag: String,
        stage: &'static str,
        #[source]
        source: bollard::errors::Error,
    },
    #[error("scenario {scenario}: image build failed at {stage} for {image_tag}: {message}")]
    Build {
        scenario: String,
        image_tag: String,
        stage: &'static str,
        message: String,
    },
    #[error("scenario {scenario}: {primary}; cleanup also failed: {cleanup}")]
    Cleanup {
        scenario: String,
        #[source]
        primary: Box<ScenarioImageError>,
        cleanup: Box<ScenarioImageError>,
    },
    #[error(
        "scenario {scenario}: shared sandbox base for {base_image} is not available locally; build it with the TypeScript `agent-eval sandbox image build` command first"
    )]
    MissingSandboxBase {
        scenario: String,
        base_image: String,
    },
    #[error(
        "scenario {scenario}: no local agent-eval tools image is available for sandbox layers; build it with the TypeScript `agent-eval sandbox image build` command first"
    )]
    MissingToolsImage { scenario: String },
    #[error(
        "scenario {scenario}: Docker reported insufficient space while building {image_tag}: {message}"
    )]
    OutOfSpace {
        scenario: String,
        image_tag: String,
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedImage {
    Default,
    Reference(String),
    Build {
        dockerfile: PathBuf,
        context: PathBuf,
        args: BTreeMap<String, String>,
        contents: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedScenario {
    pub id: String,
    pub directory: PathBuf,
    pub config_path: PathBuf,
    pub image: ResolvedImage,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScenarioBuildPlan {
    pub scenario_id: String,
    pub image_tag: String,
    pub dockerfile: String,
    pub context_directory: PathBuf,
    pub context_archive: Vec<u8>,
    pub context_file_count: usize,
    pub context_bytes: usize,
    pub build_args: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    pub base_image_tag: Option<String>,
    pub nocache: bool,
}

/// Resolves configuration paths once so image planning never needs to
/// reinterpret paths from untrusted config input.
pub fn resolve_scenario(
    scenarios_directory: &Path,
    scenario_id: &str,
    config_path: &Path,
    config_json: &str,
) -> Result<ResolvedScenario, ScenarioImageError> {
    let span = info_span!(
        "scenario_resolution",
        scenario_id = %scenario_id,
        image_tag = tracing::field::Empty
    );
    let _entered = span.enter();

    validate_scenario_id(scenario_id)?;
    let scenarios_directory =
        absolute_path(scenarios_directory).map_err(|source| ScenarioImageError::Io {
            scenario: scenario_id.to_owned(),
            stage: "resolving scenarios directory",
            source,
        })?;
    let directory = scenarios_directory.join(scenario_id);
    let metadata = match fs::metadata(&directory) {
        Ok(metadata) => metadata,
        Err(source) if source.kind() == io::ErrorKind::NotFound => {
            return Err(ScenarioImageError::MissingPath {
                scenario: scenario_id.to_owned(),
                expected: "scenario directory",
                path: directory,
            });
        }
        Err(source) => {
            return Err(ScenarioImageError::Io {
                scenario: scenario_id.to_owned(),
                stage: "reading scenario directory",
                source,
            });
        }
    };
    if !metadata.is_dir() {
        return Err(ScenarioImageError::MissingPath {
            scenario: scenario_id.to_owned(),
            expected: "scenario directory",
            path: directory,
        });
    }
    let config_path = if config_path.is_absolute() {
        absolute_path(config_path)
    } else {
        absolute_path(&directory.join(config_path))
    }
    .map_err(|source| ScenarioImageError::Io {
        scenario: scenario_id.to_owned(),
        stage: "resolving scenario config",
        source,
    })?;
    let config_metadata = fs::metadata(&config_path).map_err(|source| ScenarioImageError::Io {
        scenario: scenario_id.to_owned(),
        stage: "reading scenario config",
        source,
    })?;
    if !config_metadata.is_file() {
        return Err(ScenarioImageError::MissingPath {
            scenario: scenario_id.to_owned(),
            expected: "scenario config file",
            path: config_path,
        });
    }
    let config = match parse_config(ConfigKind::Scenario, config_json).map_err(|source| {
        ScenarioImageError::Config {
            scenario: scenario_id.to_owned(),
            source,
        }
    })? {
        Config::Scenario(config) => config,
        _ => unreachable!("scenario config parsing returns a scenario config"),
    };
    let image = resolve_image(scenario_id, &directory, config.image)?;

    Ok(ResolvedScenario {
        id: scenario_id.to_owned(),
        directory,
        config_path,
        image,
    })
}

fn resolve_image(
    scenario_id: &str,
    scenario_directory: &Path,
    image: Option<Image>,
) -> Result<ResolvedImage, ScenarioImageError> {
    let Some(image) = image else {
        return Ok(ResolvedImage::Default);
    };
    match image {
        Image::Reference(name) => Ok(ResolvedImage::Reference(name.as_str().to_owned())),
        Image::Named(named) => Ok(ResolvedImage::Reference(named.name.as_str().to_owned())),
        Image::Build(BuildImage {
            dockerfile,
            context,
            args,
        }) => {
            let dockerfile = resolve_existing_path(
                scenario_id,
                scenario_directory,
                Path::new(dockerfile.as_str()),
                "Dockerfile",
                true,
            )?;
            let context = resolve_existing_path(
                scenario_id,
                scenario_directory,
                Path::new(context.as_str()),
                "build context directory",
                false,
            )?;
            let contents =
                fs::read_to_string(&dockerfile).map_err(|source| ScenarioImageError::Io {
                    scenario: scenario_id.to_owned(),
                    stage: "reading Dockerfile",
                    source,
                })?;
            Ok(ResolvedImage::Build {
                dockerfile,
                context,
                args,
                contents,
            })
        }
    }
}

fn resolve_existing_path(
    scenario_id: &str,
    scenario_directory: &Path,
    path: &Path,
    expected: &'static str,
    require_file: bool,
) -> Result<PathBuf, ScenarioImageError> {
    let path = if path.is_absolute() {
        absolute_path(path)
    } else {
        absolute_path(&scenario_directory.join(path))
    }
    .map_err(|source| ScenarioImageError::Io {
        scenario: scenario_id.to_owned(),
        stage: "resolving image paths",
        source,
    })?;
    let metadata = match fs::metadata(&path) {
        Ok(metadata) => metadata,
        Err(source) if source.kind() == io::ErrorKind::NotFound => {
            return Err(ScenarioImageError::MissingPath {
                scenario: scenario_id.to_owned(),
                expected,
                path,
            });
        }
        Err(source) => {
            return Err(ScenarioImageError::Io {
                scenario: scenario_id.to_owned(),
                stage: if expected == "Dockerfile" {
                    "resolving Dockerfile"
                } else {
                    "resolving build context directory"
                },
                source,
            });
        }
    };
    if (require_file && !metadata.is_file()) || (!require_file && !metadata.is_dir()) {
        return Err(ScenarioImageError::MissingPath {
            scenario: scenario_id.to_owned(),
            expected,
            path,
        });
    }
    Ok(path)
}

pub fn absolute_path(path: &Path) -> io::Result<PathBuf> {
    let path = if path.is_absolute() {
        path.to_owned()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut absolute = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => absolute.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                absolute.pop();
            }
            Component::Normal(part) => absolute.push(part),
        }
    }
    Ok(absolute)
}

fn validate_scenario_id(scenario_id: &str) -> Result<(), ScenarioImageError> {
    let mut components = Path::new(scenario_id).components();
    if scenario_id.trim().is_empty()
        || !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some()
    {
        return Err(ScenarioImageError::InvalidScenarioName(
            scenario_id.to_owned(),
        ));
    }
    Ok(())
}

/// Produces the deterministic image tag and Docker context without requiring
/// Docker, enabling callers and tests to inspect the build plan independently.
pub fn plan_scenario_image(
    scenario: &ResolvedScenario,
    sandbox_base_tag: Option<&str>,
    run: Option<&str>,
) -> Result<ScenarioBuildPlan, ScenarioImageError> {
    let span = info_span!(
        "dockerfile_generation",
        scenario_id = %scenario.id,
        image_tag = tracing::field::Empty
    );
    let _entered = span.enter();
    let (dockerfile, context_directory, build_args, base_image_tag) = match &scenario.image {
        ResolvedImage::Default | ResolvedImage::Reference(_) => {
            let base_image_tag =
                sandbox_base_tag.ok_or_else(|| ScenarioImageError::MissingSandboxBase {
                    scenario: scenario.id.clone(),
                    base_image: base_image_name(&scenario.image).to_owned(),
                })?;
            (
                format!("FROM {base_image_tag}\n\nCOPY --chown=node:node . .\n"),
                scenario.directory.clone(),
                BTreeMap::new(),
                Some(base_image_tag.to_owned()),
            )
        }
        ResolvedImage::Build {
            dockerfile,
            context,
            args,
            contents,
        } => {
            let base_image_tag = if contents.contains(BASE_IMAGE_BUILD_ARG) {
                let base_image_tag =
                    sandbox_base_tag.ok_or_else(|| ScenarioImageError::MissingSandboxBase {
                        scenario: scenario.id.clone(),
                        base_image: DEFAULT_DOCKER_IMAGE.to_owned(),
                    })?;
                Some(base_image_tag)
            } else {
                None
            };
            let mut args = args.clone();
            if let Some(base_image_tag) = base_image_tag {
                args.insert(BASE_IMAGE_BUILD_ARG.to_owned(), base_image_tag.to_owned());
            }
            debug!(
                scenario_id = %scenario.id,
                build_arg_names = ?args.keys().collect::<Vec<_>>(),
                dockerfile = %dockerfile.display(),
                "Planned custom scenario Dockerfile"
            );
            (
                contents.clone(),
                context.clone(),
                args,
                base_image_tag.map(str::to_owned),
            )
        }
    };

    let mut labels = BTreeMap::new();
    if let Some(run) = run {
        labels.insert(RUN_IMAGE_LABEL.to_owned(), run.to_owned());
    }
    let image_tag = image_reference(
        &format!("agent-eval/scenarios/{}", scenario.id),
        &dockerfile,
        Some(&context_directory),
        &build_args,
        run,
    );
    span.record("image_tag", image_tag.as_str());
    let archive = pack_context(scenario, &context_directory, &dockerfile, &image_tag)?;

    Ok(ScenarioBuildPlan {
        scenario_id: scenario.id.clone(),
        image_tag,
        dockerfile,
        context_directory,
        context_archive: archive.0,
        context_file_count: archive.1,
        context_bytes: archive.2,
        build_args,
        labels,
        base_image_tag,
        nocache: true,
    })
}

fn base_image_name(image: &ResolvedImage) -> &str {
    match image {
        ResolvedImage::Reference(name) => name,
        _ => DEFAULT_DOCKER_IMAGE,
    }
}

fn image_reference(
    name: &str,
    dockerfile: &str,
    context: Option<&Path>,
    build_args: &BTreeMap<String, String>,
    owner: Option<&str>,
) -> String {
    let tag = image_tag_hash(dockerfile, context, build_args);
    match owner {
        Some(owner) => format!("{name}:{owner}-{tag}"),
        None => format!("{name}:{tag}"),
    }
}

fn image_tag_hash(
    dockerfile: &str,
    context: Option<&Path>,
    build_args: &BTreeMap<String, String>,
) -> String {
    let mut hash = Sha256::new();
    hash.update(dockerfile.as_bytes());
    hash.update([0]);
    if let Some(context) = context {
        hash.update(context.to_string_lossy().as_bytes());
        hash.update([0]);
    }
    let mut build_args: Vec<_> = build_args.iter().collect();
    build_args.sort_by(|(left, _), (right, _)| typescript_locale_compare(left, right));
    for (key, value) in build_args {
        hash.update(key.as_bytes());
        hash.update([0]);
        hash.update(value.as_bytes());
        hash.update([0]);
    }
    let tag = hash.finalize();
    tag[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
}

fn typescript_locale_compare(left: &str, right: &str) -> Ordering {
    left.to_ascii_lowercase()
        .cmp(&right.to_ascii_lowercase())
        .then_with(|| {
            left.bytes()
                .map(|byte| byte.is_ascii_uppercase())
                .cmp(right.bytes().map(|byte| byte.is_ascii_uppercase()))
        })
}

fn pack_context(
    scenario: &ResolvedScenario,
    context: &Path,
    dockerfile: &str,
    image_tag: &str,
) -> Result<(Vec<u8>, usize, usize), ScenarioImageError> {
    let span = info_span!(
        "context_packing",
        scenario_id = %scenario.id,
        image_tag,
        file_count = tracing::field::Empty,
        bytes = tracing::field::Empty
    );
    let _entered = span.enter();
    let mut archive = Builder::new(Vec::new());
    let mut excluded = HashSet::from([scenario.config_path.clone()]);
    if let ResolvedImage::Build {
        dockerfile: path, ..
    } = &scenario.image
        && path.starts_with(&scenario.directory)
    {
        excluded.insert(path.clone());
    }
    let mut count = 0;
    append_context_entries(
        &mut archive,
        context,
        Path::new(""),
        &excluded,
        &mut count,
        &scenario.id,
    )?;
    append_bytes(&mut archive, "Dockerfile", dockerfile.as_bytes(), 0o644).map_err(|source| {
        ScenarioImageError::Io {
            scenario: scenario.id.clone(),
            stage: "adding generated Dockerfile",
            source,
        }
    })?;
    append_bytes(
        &mut archive,
        ".dockerignore",
        b"Dockerfile\n.dockerignore\n",
        0o644,
    )
    .map_err(|source| ScenarioImageError::Io {
        scenario: scenario.id.clone(),
        stage: "adding generated .dockerignore",
        source,
    })?;
    count += 2;
    archive.finish().map_err(|source| ScenarioImageError::Io {
        scenario: scenario.id.clone(),
        stage: "finishing build context",
        source,
    })?;
    let archive = archive
        .into_inner()
        .map_err(|source| ScenarioImageError::Io {
            scenario: scenario.id.clone(),
            stage: "reading build context archive",
            source,
        })?;
    let bytes = archive.len();
    span.record("file_count", count);
    span.record("bytes", bytes);
    info!(
        scenario_id = %scenario.id,
        file_count = count,
        bytes,
        "Packed scenario Docker context"
    );
    Ok((archive, count, bytes))
}

fn append_context_entries(
    archive: &mut Builder<Vec<u8>>,
    directory: &Path,
    relative: &Path,
    excluded: &HashSet<PathBuf>,
    count: &mut usize,
    scenario_id: &str,
) -> Result<(), ScenarioImageError> {
    let mut entries = fs::read_dir(directory)
        .map_err(|source| ScenarioImageError::Io {
            scenario: scenario_id.to_owned(),
            stage: "reading build context",
            source,
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|source| ScenarioImageError::Io {
            scenario: scenario_id.to_owned(),
            stage: "reading build context entry",
            source,
        })?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let source = entry.path();
        let metadata =
            fs::symlink_metadata(&source).map_err(|source_error| ScenarioImageError::Io {
                scenario: scenario_id.to_owned(),
                stage: "reading build context metadata",
                source: source_error,
            })?;
        if excluded.contains(&source) {
            continue;
        }
        let name = entry.file_name();
        if metadata.is_dir() && DEFAULT_IGNORED.contains(&name.to_string_lossy().as_ref()) {
            continue;
        }
        let child_relative = relative.join(&name);
        if metadata.is_dir() {
            archive
                .append_dir(&child_relative, &source)
                .map_err(|source| ScenarioImageError::Io {
                    scenario: scenario_id.to_owned(),
                    stage: "packing build context directory",
                    source,
                })?;
            *count += 1;
            append_context_entries(
                archive,
                &source,
                &child_relative,
                excluded,
                count,
                scenario_id,
            )?;
        } else {
            archive
                .append_path_with_name(&source, &child_relative)
                .map_err(|source| ScenarioImageError::Io {
                    scenario: scenario_id.to_owned(),
                    stage: "packing build context file",
                    source,
                })?;
            *count += 1;
        }
    }
    Ok(())
}

fn append_bytes(
    archive: &mut Builder<Vec<u8>>,
    name: &str,
    contents: &[u8],
    mode: u32,
) -> io::Result<()> {
    let mut header = Header::new_gnu();
    header.set_size(contents.len() as u64);
    header.set_mode(mode);
    header.set_mtime(0);
    header.set_cksum();
    archive.append_data(&mut header, name, contents)
}

fn redacted(message: &str, build_args: &BTreeMap<String, String>) -> String {
    let mut values: Vec<_> = build_args
        .values()
        .filter(|value| !value.is_empty())
        .collect();
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    values
        .into_iter()
        .fold(message.to_owned(), |message, value| {
            message.replace(value, "[REDACTED]")
        })
}

#[derive(Clone)]
struct DockerAdapter {
    docker: Docker,
}

struct BuiltImage {
    tag_name: String,
    owner: Option<String>,
}

impl DockerAdapter {
    fn connect() -> Result<Self, bollard::errors::Error> {
        Docker::connect_with_local_defaults().map(|docker| Self { docker })
    }

    #[cfg(test)]
    async fn image_exists(&self, image: &str) -> Result<bool, bollard::errors::Error> {
        match self
            .docker
            .inspect_image(
                image,
                None::<bollard::query_parameters::InspectImageOptions>,
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(bollard::errors::Error::DockerResponseServerError {
                status_code: 404, ..
            }) => Ok(false),
            Err(error) => Err(error),
        }
    }

    async fn sandbox_base(
        &self,
        scenario_id: &str,
        base_image: &str,
    ) -> Result<String, ScenarioImageError> {
        let span = info_span!(
            "base_image_lookup",
            scenario_id,
            image_tag = tracing::field::Empty,
            base_image
        );
        async {
            let parent = match self
                .docker
                .inspect_image(
                    base_image,
                    None::<bollard::query_parameters::InspectImageOptions>,
                )
                .await
            {
                Ok(parent) => parent,
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => {
                    return Err(ScenarioImageError::MissingSandboxBase {
                        scenario: scenario_id.to_owned(),
                        base_image: base_image.to_owned(),
                    });
                }
                Err(source) => {
                    return Err(ScenarioImageError::Docker {
                        scenario: scenario_id.to_owned(),
                        image_tag: format!("agent-eval/sandbox-base for {base_image}"),
                        stage: "looking up base image",
                        source,
                    });
                }
            };
            let parent_id = parent.id.unwrap_or_default();
            let images = self
                .docker
                .list_images(Some(ListImagesOptionsBuilder::default().all(true).build()))
                .await
                .map_err(|source| ScenarioImageError::Docker {
                    scenario: scenario_id.to_owned(),
                    image_tag: format!("agent-eval/sandbox-base for {base_image}"),
                    stage: "listing sandbox base images",
                    source,
                })?;
            let mut candidates = Vec::new();
            for image in images {
                for tag in image.repo_tags {
                    if !tag.starts_with("agent-eval/sandbox-base:") {
                        continue;
                    }
                    let Some(inspected) = self
                        .docker
                        .inspect_image(&tag, None::<bollard::query_parameters::InspectImageOptions>)
                        .await
                        .ok()
                    else {
                        continue;
                    };
                    let labels = inspected
                        .config
                        .and_then(|config| config.labels)
                        .unwrap_or_default();
                    if labels.get(SANDBOX_BASE_LABEL) == Some(&tag)
                        && labels.get(SANDBOX_PARENT_LABEL) == Some(&parent_id)
                    {
                        candidates.push((image.created, tag));
                    }
                }
            }
            candidates.sort_by(|(left_time, left_tag), (right_time, right_tag)| {
                right_time
                    .cmp(left_time)
                    .then_with(|| left_tag.cmp(right_tag))
            });
            candidates.dedup_by(|left, right| left.1 == right.1);
            let Some((_, tag)) = candidates.into_iter().next() else {
                return Err(ScenarioImageError::MissingSandboxBase {
                    scenario: scenario_id.to_owned(),
                    base_image: base_image.to_owned(),
                });
            };
            span.record("image_tag", tag.as_str());
            info!(scenario_id, image_tag = %tag, base_image, "Reusing existing sandbox base image");
            Ok(tag)
        }
        .instrument(span.clone())
        .await
    }

    async fn tools_image(&self, scenario_id: &str) -> Result<String, ScenarioImageError> {
        let images = self
            .docker
            .list_images(Some(ListImagesOptionsBuilder::default().all(true).build()))
            .await
            .map_err(|source| ScenarioImageError::Docker {
                scenario: scenario_id.to_owned(),
                image_tag: "agent-eval/tools".to_owned(),
                stage: "listing tools images",
                source,
            })?;
        let mut candidates: Vec<_> = images
            .into_iter()
            .flat_map(|image| {
                let created = image.created;
                image
                    .repo_tags
                    .into_iter()
                    .filter(|tag| tag.starts_with("agent-eval/tools:"))
                    .map(move |tag| (created, tag))
            })
            .collect();
        candidates.sort_by(|(left_time, left_tag), (right_time, right_tag)| {
            right_time
                .cmp(left_time)
                .then_with(|| left_tag.cmp(right_tag))
        });
        candidates
            .first()
            .cloned()
            .map(|(_, tag)| tag)
            .ok_or_else(|| ScenarioImageError::MissingToolsImage {
                scenario: scenario_id.to_owned(),
            })
    }

    async fn build(&self, plan: &ScenarioBuildPlan) -> Result<BuiltImage, ScenarioImageError> {
        let span = info_span!(
            "docker_build",
            scenario_id = %plan.scenario_id,
            image_tag = %plan.image_tag,
            build_arg_names = ?plan.build_args.keys().collect::<Vec<_>>()
        );
        async {
            let owner = unique_owner();
            let mut labels: HashMap<String, String> = plan.labels.clone().into_iter().collect();
            labels.insert(BUILD_OWNER_LABEL.to_owned(), owner.clone());
            let buildargs: HashMap<String, String> = plan.build_args.clone().into_iter().collect();
            info!(
                scenario_id = %plan.scenario_id,
                image_tag = %plan.image_tag,
                build_arg_names = ?buildargs.keys().collect::<Vec<_>>(),
                "Building scenario image"
            );
            let options = BuildImageOptionsBuilder::default()
                .dockerfile("Dockerfile")
                .t(&plan.image_tag)
                .nocache(plan.nocache)
                .rm(true)
                .forcerm(true)
                .buildargs(&buildargs)
                .labels(&labels)
                .build();
            let mut stream = self
                .docker
                .build_image(options, None, Some(body_full(plan.context_archive.clone().into())));
            let mut build_error = None;
            while let Some(result) = stream.next().await {
                match result {
                    Ok(progress) => {
                        if let Some(error) = progress.error_detail.and_then(|error| error.message) {
                            let message = redacted(&error, &plan.build_args);
                            build_error = Some(if message.to_ascii_lowercase().contains("no space left on device") {
                                ScenarioImageError::OutOfSpace {
                                    scenario: plan.scenario_id.clone(),
                                    image_tag: plan.image_tag.clone(),
                                    message,
                                }
                            } else {
                                ScenarioImageError::Build {
                                    scenario: plan.scenario_id.clone(),
                                    image_tag: plan.image_tag.clone(),
                                    stage: "building image",
                                    message,
                                }
                            });
                            break;
                        }
                        if let Some(message) = progress.stream.or(progress.status) {
                            let message = redacted(&message, &plan.build_args);
                            debug!(scenario_id = %plan.scenario_id, image_tag = %plan.image_tag, progress = %message, "Docker build progress");
                        }
                    }
                    Err(error) => {
                        let message = redacted(&error.to_string(), &plan.build_args);
                        build_error = Some(if message.to_ascii_lowercase().contains("no space left on device") {
                            ScenarioImageError::OutOfSpace {
                                scenario: plan.scenario_id.clone(),
                                image_tag: plan.image_tag.clone(),
                                message,
                            }
                        } else {
                            ScenarioImageError::Docker {
                                scenario: plan.scenario_id.clone(),
                                image_tag: plan.image_tag.clone(),
                                stage: "building image",
                                source: error,
                            }
                        });
                        break;
                    }
                }
            }
            if let Some(failure) = build_error {
                if let Err(cleanup) = self
                    .remove_if_owned(&plan.scenario_id, &plan.image_tag, &owner)
                    .await
                {
                    return Err(ScenarioImageError::Cleanup {
                        scenario: plan.scenario_id.clone(),
                        primary: Box::new(failure),
                        cleanup: Box::new(cleanup),
                    });
                }
                return Err(failure);
            }
            let image = match self
                .docker
                .inspect_image(
                    &plan.image_tag,
                    None::<bollard::query_parameters::InspectImageOptions>,
                )
                .await
            {
                Ok(image) => image,
                Err(source) => {
                    let failure = ScenarioImageError::Docker {
                        scenario: plan.scenario_id.clone(),
                        image_tag: plan.image_tag.clone(),
                        stage: "verifying built image",
                        source,
                    };
                    if let Err(cleanup) = self
                        .remove_if_owned(&plan.scenario_id, &plan.image_tag, &owner)
                        .await
                    {
                        return Err(ScenarioImageError::Cleanup {
                            scenario: plan.scenario_id.clone(),
                            primary: Box::new(failure),
                            cleanup: Box::new(cleanup),
                        });
                    }
                    return Err(failure);
                }
            };
            if image
                .config
                .and_then(|config| config.labels)
                .and_then(|labels| labels.get(BUILD_OWNER_LABEL).cloned())
                .as_deref()
                != Some(&owner)
            {
                return Err(ScenarioImageError::Build {
                    scenario: plan.scenario_id.clone(),
                    image_tag: plan.image_tag.clone(),
                    stage: "verifying image ownership",
                    message: "Docker did not preserve the build ownership label".to_owned(),
                });
            }
            Ok(BuiltImage {
                tag_name: plan.image_tag.clone(),
                owner: Some(owner),
            })
        }
        .instrument(span)
        .await
    }

    async fn remove_if_owned(
        &self,
        scenario_id: &str,
        image_tag: &str,
        owner: &str,
    ) -> Result<(), ScenarioImageError> {
        let span = info_span!("image_cleanup", scenario_id, image_tag);
        async {
            let image = match self
                .docker
                .inspect_image(
                    image_tag,
                    None::<bollard::query_parameters::InspectImageOptions>,
                )
                .await
            {
                Ok(image) => image,
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => return Ok(()),
                Err(source) => {
                    return Err(ScenarioImageError::Docker {
                        scenario: scenario_id.to_owned(),
                        image_tag: image_tag.to_owned(),
                        stage: "checking image ownership before cleanup",
                        source,
                    });
                }
            };
            let labels = image
                .config
                .and_then(|config| config.labels)
                .unwrap_or_default();
            if labels.get(BUILD_OWNER_LABEL).map(String::as_str) != Some(owner) {
                debug!(
                    scenario_id,
                    image_tag, "Skipping cleanup for image not owned by this build"
                );
                return Ok(());
            }
            self.docker
                .remove_image(
                    image_tag,
                    Some(
                        RemoveImageOptionsBuilder::default()
                            .force(false)
                            .noprune(true)
                            .build(),
                    ),
                    None,
                )
                .await
                .map_err(|source| ScenarioImageError::Docker {
                    scenario: scenario_id.to_owned(),
                    image_tag: image_tag.to_owned(),
                    stage: "cleaning up failed image",
                    source,
                })?;
            info!(
                scenario_id,
                image_tag, "Removed image owned by failed build"
            );
            Ok(())
        }
        .instrument(span)
        .await
    }
}

fn unique_owner() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    format!("{}-{nanos}", std::process::id())
}

/// Builds the resolved scenario image using the local Docker daemon.
pub async fn build_scenario_image(
    scenarios_directory: &Path,
    scenario_id: &str,
    config_path: &Path,
    config_json: &str,
) -> Result<String, ScenarioImageError> {
    let scenario = resolve_scenario(scenarios_directory, scenario_id, config_path, config_json)?;
    let docker = DockerAdapter::connect().map_err(|source| ScenarioImageError::Docker {
        scenario: scenario_id.to_owned(),
        image_tag: format!("agent-eval/scenarios/{scenario_id}"),
        stage: "connecting to Docker",
        source,
    })?;
    let base_image_name = base_image_name(&scenario.image);
    let sandbox_base = match &scenario.image {
        ResolvedImage::Default | ResolvedImage::Reference(_) => {
            Some(docker.sandbox_base(scenario_id, base_image_name).await?)
        }
        ResolvedImage::Build { contents, .. } if contents.contains(BASE_IMAGE_BUILD_ARG) => Some(
            docker
                .sandbox_base(scenario_id, DEFAULT_DOCKER_IMAGE)
                .await?,
        ),
        ResolvedImage::Build { .. } => None,
    };
    let plan = plan_scenario_image(&scenario, sandbox_base.as_deref(), None)?;
    let built_image = docker.build(&plan).await?;
    let image_tag = built_image.tag_name.clone();

    let result = async {
        let requires_fallback = match &scenario.image {
            ResolvedImage::Build { .. } => {
                if let Some(base_image_tag) = plan.base_image_tag.as_deref() {
                    let image = docker
                        .docker
                        .inspect_image(
                            &image_tag,
                            None::<bollard::query_parameters::InspectImageOptions>,
                        )
                        .await
                        .map_err(|source| ScenarioImageError::Docker {
                            scenario: scenario_id.to_owned(),
                            image_tag: image_tag.clone(),
                            stage: "checking sandbox base labels",
                            source,
                        })?;
                    let labels = image
                        .config
                        .and_then(|config| config.labels)
                        .unwrap_or_default();
                    labels.get(SANDBOX_BASE_LABEL).map(String::as_str) != Some(base_image_tag)
                } else {
                    true
                }
            }
            ResolvedImage::Default | ResolvedImage::Reference(_) => false,
        };
        if !requires_fallback {
            return Ok(image_tag.clone());
        }

        let tools_image = docker.tools_image(scenario_id).await?;
        let build_args = BTreeMap::from([
            ("BASE_IMAGE".to_owned(), image_tag.clone()),
            ("TOOLS_IMAGE".to_owned(), tools_image),
        ]);
        let fallback_tag = format!(
            "agent-eval/scenarios/{}:sandbox-{}",
            scenario.id,
            image_tag_hash(FALLBACK_DOCKERFILE, None, &build_args)
        );
        let context_archive = {
            let mut archive = Builder::new(Vec::new());
            append_bytes(
                &mut archive,
                "Dockerfile",
                FALLBACK_DOCKERFILE.as_bytes(),
                0o644,
            )
            .map_err(|source| ScenarioImageError::Io {
                scenario: scenario_id.to_owned(),
                stage: "packing sandbox layers",
                source,
            })?;
            archive.finish().map_err(|source| ScenarioImageError::Io {
                scenario: scenario_id.to_owned(),
                stage: "finishing sandbox layer context",
                source,
            })?;
            archive
                .into_inner()
                .map_err(|source| ScenarioImageError::Io {
                    scenario: scenario_id.to_owned(),
                    stage: "reading sandbox layer context",
                    source,
                })?
        };
        let fallback_plan = ScenarioBuildPlan {
            scenario_id: scenario.id.clone(),
            image_tag: fallback_tag,
            dockerfile: FALLBACK_DOCKERFILE.to_owned(),
            context_directory: scenario.directory.clone(),
            context_file_count: 1,
            context_bytes: context_archive.len(),
            context_archive,
            build_args,
            labels: BTreeMap::new(),
            base_image_tag: None,
            nocache: false,
        };
        Ok(docker.build(&fallback_plan).await?.tag_name)
    }
    .await;

    match result {
        Ok(image_tag) => Ok(image_tag),
        Err(primary) => {
            if let Some(owner) = built_image.owner.as_deref()
                && let Err(cleanup) = docker.remove_if_owned(scenario_id, &image_tag, owner).await
            {
                return Err(ScenarioImageError::Cleanup {
                    scenario: scenario_id.to_owned(),
                    primary: Box::new(primary),
                    cleanup: Box::new(cleanup),
                });
            }
            Err(primary)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        error::Error,
        fs,
        path::{Path, PathBuf},
        time::{SystemTime, UNIX_EPOCH},
    };

    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Result<Self, Box<dyn Error>> {
            let unique = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
            let directory = std::env::temp_dir().join(format!(
                "agent-eval-scenario-image-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(directory.join("demo"))?;
            Ok(Self(directory))
        }

        fn scenario_directory(&self) -> PathBuf {
            self.0.join("demo")
        }

        fn configure(
            &self,
            image: Option<&str>,
            dockerfile: Option<&str>,
        ) -> Result<PathBuf, Box<dyn Error>> {
            let directory = self.scenario_directory();
            let config_path = directory.join("scenario.config.json");
            let mut config = serde_json::json!({"prompt": "Create a page"});
            if let Some(image) = image {
                config["image"] = serde_json::from_str(image)?;
            }
            fs::write(&config_path, serde_json::to_vec(&config)?)?;
            if let Some(dockerfile) = dockerfile {
                fs::write(directory.join("Dockerfile"), dockerfile)?;
            }
            Ok(config_path)
        }

        fn resolve(
            &self,
            image: Option<&str>,
            dockerfile: Option<&str>,
        ) -> Result<ResolvedScenario, Box<dyn Error>> {
            let config_path = self.configure(image, dockerfile)?;
            let config = fs::read_to_string(&config_path)?;
            Ok(resolve_scenario(&self.0, "demo", &config_path, &config)?)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn image_tag_matches_the_typescript_reference_fixture() -> Result<(), Box<dyn Error>> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            dockerfile: String,
            context: PathBuf,
            buildargs: BTreeMap<String, String>,
            expected_tag: String,
        }
        let fixture: Fixture =
            serde_json::from_str(include_str!("../tests/fixtures/scenario-image-tag.json"))?;
        assert_eq!(
            image_tag_hash(
                &fixture.dockerfile,
                Some(&fixture.context),
                &fixture.buildargs
            ),
            fixture.expected_tag
        );
        Ok(())
    }

    #[test]
    fn image_tag_matches_typescript_locale_order_for_mixed_case_args() {
        let build_args = BTreeMap::from([
            ("B".to_owned(), "upper-b".to_owned()),
            ("a".to_owned(), "lower-a".to_owned()),
            ("A".to_owned(), "upper-a".to_owned()),
            ("b".to_owned(), "lower-b".to_owned()),
        ]);
        assert_eq!(
            image_tag_hash(
                "FROM node:26.10.0-slim\n\nCOPY --chown=node:node . .\n",
                Some(Path::new("/workspace/scenarios/example")),
                &build_args,
            ),
            "dabbbb70411f893d"
        );
    }

    #[test]
    fn default_and_reference_images_generate_the_expected_dockerfile() -> Result<(), Box<dyn Error>>
    {
        let fixture = Fixture::new()?;
        let default = fixture.resolve(None, None)?;
        let plan = plan_scenario_image(&default, Some("agent-eval/sandbox-base:test"), None)?;
        assert_eq!(
            plan.dockerfile,
            "FROM agent-eval/sandbox-base:test\n\nCOPY --chown=node:node . .\n"
        );
        assert_eq!(
            plan.base_image_tag.as_deref(),
            Some("agent-eval/sandbox-base:test")
        );

        let reference = fixture.resolve(Some(r#""postgres:17""#), None)?;
        assert_eq!(base_image_name(&reference.image), "postgres:17");
        let plan = plan_scenario_image(&reference, Some("agent-eval/sandbox-base:postgres"), None)?;
        assert!(
            plan.dockerfile
                .starts_with("FROM agent-eval/sandbox-base:postgres\n")
        );
        Ok(())
    }

    #[test]
    fn custom_dockerfiles_preserve_build_args_and_inject_the_reserved_base_arg()
    -> Result<(), Box<dyn Error>> {
        let fixture = Fixture::new()?;
        let dockerfile = "ARG VERSION\nFROM node:${VERSION}\n";
        let scenario = fixture.resolve(
            Some(r#"{"dockerfile":"Dockerfile","args":{"VERSION":"20"}}"#),
            Some(dockerfile),
        )?;
        let plan = plan_scenario_image(&scenario, None, None)?;
        assert_eq!(plan.dockerfile, dockerfile);
        assert_eq!(
            plan.build_args.get("VERSION").map(String::as_str),
            Some("20")
        );

        let dockerfile = "ARG AGENT_EVAL_BASE_IMAGE\nFROM ${AGENT_EVAL_BASE_IMAGE}\n";
        let scenario = fixture.resolve(
            Some(r#"{"dockerfile":"Dockerfile","args":{"VERSION":"20"}}"#),
            Some(dockerfile),
        )?;
        let plan = plan_scenario_image(&scenario, Some("agent-eval/sandbox-base:default"), None)?;
        assert_eq!(
            plan.build_args
                .get(BASE_IMAGE_BUILD_ARG)
                .map(String::as_str),
            Some("agent-eval/sandbox-base:default")
        );
        assert_eq!(
            plan.build_args.get("VERSION").map(String::as_str),
            Some("20")
        );
        assert!(parse_config(
            ConfigKind::Scenario,
            r#"{"prompt":"hello","image":{"dockerfile":"Dockerfile","args":{"AGENT_EVAL_BASE_IMAGE":"override"}}}"#
        )
        .is_err());
        Ok(())
    }

    #[test]
    fn context_packing_excludes_config_dockerfile_and_default_directories()
    -> Result<(), Box<dyn Error>> {
        let fixture = Fixture::new()?;
        let directory = fixture.scenario_directory();
        fs::write(directory.join("keep.txt"), "keep")?;
        fs::write(directory.join("Dockerfile"), "FROM scratch\n")?;
        fs::create_dir_all(directory.join("src/node_modules/deep"))?;
        fs::write(
            directory.join("src/node_modules/deep/ignored.txt"),
            "ignored",
        )?;
        fs::create_dir_all(directory.join("dist"))?;
        fs::write(directory.join("dist/ignored.txt"), "ignored")?;
        let scenario = fixture.resolve(
            Some(r#"{"dockerfile":"Dockerfile","context":"."}"#),
            Some("FROM scratch\n"),
        )?;
        let plan = plan_scenario_image(&scenario, None, None)?;
        let names = tar::Archive::new(plan.context_archive.as_slice())
            .entries()?
            .map(|entry| Ok(entry?.path()?.to_string_lossy().into_owned()))
            .collect::<Result<Vec<_>, Box<dyn Error>>>()?;
        assert!(names.iter().any(|name| name == "keep.txt"));
        assert!(names.iter().any(|name| name == "Dockerfile"));
        assert!(!names.iter().any(|name| name == "scenario.config.json"));
        assert!(!names.iter().any(|name| name == "dist/ignored.txt"));
        assert!(!names.iter().any(|name| name.contains("node_modules")));
        assert_eq!(names.iter().filter(|name| *name == "Dockerfile").count(), 1);

        let typescript_config = directory.join("scenario.config.ts");
        fs::write(&typescript_config, "export default {}")?;
        let scenario = resolve_scenario(
            &fixture.0,
            "demo",
            &typescript_config,
            r#"{"prompt":"Create a page","image":{"dockerfile":"Dockerfile","context":"."}}"#,
        )?;
        let plan = plan_scenario_image(&scenario, None, None)?;
        let names = tar::Archive::new(plan.context_archive.as_slice())
            .entries()?
            .map(|entry| Ok(entry?.path()?.to_string_lossy().into_owned()))
            .collect::<Result<Vec<_>, Box<dyn Error>>>()?;
        assert!(!names.iter().any(|name| name == "scenario.config.ts"));
        Ok(())
    }

    #[test]
    fn scenario_resolution_requires_paths_and_rejects_directory_traversal()
    -> Result<(), Box<dyn Error>> {
        let fixture = Fixture::new()?;
        let config_path =
            fixture.configure(Some(r#"{"dockerfile":"missing.Dockerfile"}"#), None)?;
        let config = fs::read_to_string(&config_path)?;
        assert!(matches!(
            resolve_scenario(&fixture.0, "demo", &config_path, &config),
            Err(ScenarioImageError::MissingPath {
                expected: "Dockerfile",
                ..
            })
        ));
        assert!(matches!(
            resolve_scenario(
                &fixture.0,
                "../outside",
                Path::new("scenario.config.json"),
                "{}"
            ),
            Err(ScenarioImageError::InvalidScenarioName(_))
        ));
        let missing = fixture.0.join("missing");
        assert!(matches!(
            resolve_scenario(&missing, "demo", &config_path, &config),
            Err(ScenarioImageError::Io { .. }) | Err(ScenarioImageError::MissingPath { .. })
        ));
        Ok(())
    }

    #[test]
    #[ignore = "requires a running Docker daemon"]
    fn docker_integration_builds_and_removes_only_its_scenario_image() -> Result<(), Box<dyn Error>>
    {
        let fixture = Fixture::new()?;
        let directory = fixture.scenario_directory();
        fs::write(
            directory.join("Dockerfile"),
            "FROM scratch\nCOPY payload.txt /payload.txt\n",
        )?;
        fs::write(directory.join("payload.txt"), "scenario")?;
        let scenario = fixture.resolve(
            Some(r#"{"dockerfile":"Dockerfile","context":"."}"#),
            Some("FROM scratch\nCOPY payload.txt /payload.txt\n"),
        )?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let outcome = runtime.block_on(async {
            let docker = DockerAdapter::connect().map_err(|error| error.to_string())?;
            let mut owners = Vec::new();
            let result = async {
                let first_plan = plan_scenario_image(&scenario, None, None)
                    .map_err(|error| error.to_string())?;
                let first = docker
                    .build(&first_plan)
                    .await
                    .map_err(|error| error.to_string())?;
                let first_owner = first
                    .owner
                    .ok_or_else(|| "first build has no build owner".to_owned())?;
                let tag = first.tag_name;
                owners.push((tag.clone(), first_owner.clone()));
                let first_image = docker
                    .docker
                    .inspect_image(&tag, None::<bollard::query_parameters::InspectImageOptions>)
                    .await
                    .map_err(|error| error.to_string())?;

                fs::write(directory.join("payload.txt"), "changed scenario")
                    .map_err(|error| error.to_string())?;
                let second_plan = plan_scenario_image(&scenario, None, None)
                    .map_err(|error| error.to_string())?;
                if second_plan.image_tag != tag {
                    return Err("scenario content unexpectedly changed the image tag".to_owned());
                }
                let second = docker
                    .build(&second_plan)
                    .await
                    .map_err(|error| error.to_string())?;
                let second_owner = second
                    .owner
                    .ok_or_else(|| "second build has no build owner".to_owned())?;
                owners.push((tag.clone(), second_owner.clone()));
                let second_image = docker
                    .docker
                    .inspect_image(&tag, None::<bollard::query_parameters::InspectImageOptions>)
                    .await
                    .map_err(|error| error.to_string())?;
                if first_image.id == second_image.id {
                    return Err("scenario content change did not rebuild the image".to_owned());
                }

                docker
                    .remove_if_owned(&scenario.id, &tag, &first_owner)
                    .await
                    .map_err(|error| error.to_string())?;
                if !docker
                    .image_exists(&tag)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    return Err("cleanup removed an image owned by a different build".to_owned());
                }
                docker
                    .remove_if_owned(&scenario.id, &tag, "different-build-owner")
                    .await
                    .map_err(|error| error.to_string())?;
                if !docker
                    .image_exists(&tag)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    return Err("cleanup removed an image owned by another run".to_owned());
                }
                Ok::<(), String>(())
            }
            .await;
            let mut cleanup_error = None;
            for (tag, owner) in owners.into_iter().rev() {
                if let Err(error) = docker.remove_if_owned(&scenario.id, &tag, &owner).await {
                    cleanup_error.get_or_insert_with(|| error.to_string());
                }
            }
            match (result, cleanup_error) {
                (Err(error), _) => Err(error),
                (Ok(()), Some(error)) => Err(error),
                (Ok(()), None) => Ok(()),
            }
        });
        assert!(outcome.is_ok(), "{outcome:?}");
        Ok(())
    }
}
