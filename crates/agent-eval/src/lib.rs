//! Declarative configuration for the experimental Rust engine.
//! Execution and JavaScript callbacks remain in the TypeScript implementation.

pub mod config;

pub use config::{Config, ConfigError, ConfigKind, parse_config};
