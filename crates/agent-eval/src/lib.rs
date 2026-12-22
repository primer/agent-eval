//! Declarative configuration for the experimental Rust engine.
//! Execution and JavaScript callbacks remain in the TypeScript implementation.

pub mod config;
pub mod scenario_image;

pub use config::{Config, ConfigError, ConfigKind, parse_config};
