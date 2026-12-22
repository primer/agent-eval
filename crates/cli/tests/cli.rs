use agent_eval_cli::run;
use std::{
    error::Error,
    fs,
    io::{self, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tracing_subscriber::{EnvFilter, fmt::MakeWriter};

struct TestWriter(Arc<Mutex<Vec<u8>>>);

struct TestWriterGuard(Arc<Mutex<Vec<u8>>>);

impl<'a> MakeWriter<'a> for TestWriter {
    type Writer = TestWriterGuard;

    fn make_writer(&'a self) -> Self::Writer {
        TestWriterGuard(Arc::clone(&self.0))
    }
}

impl Write for TestWriterGuard {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0
            .lock()
            .map_err(|_| io::Error::other("test writer lock poisoned"))?
            .write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0
            .lock()
            .map_err(|_| io::Error::other("test writer lock poisoned"))?
            .flush()
    }
}

struct TempDirectory(PathBuf);

impl TempDirectory {
    fn new() -> Result<Self, Box<dyn Error>> {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "agent-eval-cli-image-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&directory)?;
        Ok(Self(directory))
    }
}

impl Drop for TempDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn help_and_parse_errors_do_not_exit_the_host() {
    let help = run(["--help"]);
    assert_eq!(help.exit_code, 0);
    assert!(help.stdout.contains("config"));
    assert!(help.stderr.is_empty());
    let invalid = run(["unknown"]);
    assert_eq!(invalid.exit_code, 2);
    assert!(invalid.stdout.is_empty());
    assert!(invalid.stderr.contains("unrecognized subcommand"));
}

#[test]
fn unfinished_commands_are_not_success_shaped() {
    for args in [
        vec!["experiment", "run", "example"],
        vec!["benchmark", "plan", "create", "example"],
        vec!["benchmark", "plan", "run"],
        vec!["experiment", "merge"],
        vec!["scenario", "run", "example"],
        vec!["scenario", "image", "clean"],
        vec!["sandbox", "image", "build"],
        vec!["agent", "setup"],
    ] {
        let output = run(args);
        assert_eq!(output.exit_code, 1);
        assert!(output.stdout.is_empty());
        assert!(output.stderr.contains("TODO"));
    }
}

#[test]
fn scenario_image_build_resolves_json_and_returns_errors_without_exiting()
-> Result<(), Box<dyn Error>> {
    let temp = TempDirectory::new()?;
    let scenarios = temp.0.join("scenarios");
    let scenario = scenarios.join("demo");
    fs::create_dir_all(&scenario)?;
    fs::write(
        scenario.join("scenario.config.json"),
        r#"{"prompt":"Create a page","image":{"dockerfile":"missing.Dockerfile"}}"#,
    )?;
    let scenarios = scenarios.to_string_lossy().into_owned();
    let output = run([
        "scenario",
        "image",
        "build",
        "demo",
        "--scenarios",
        &scenarios,
    ]);
    assert_eq!(output.exit_code, 1);
    assert!(output.stdout.is_empty());
    assert!(output.stderr.contains("Dockerfile"));
    Ok(())
}

#[test]
fn scenario_resolution_traces_do_not_pollute_cli_stdout() -> Result<(), Box<dyn Error>> {
    let temp = TempDirectory::new()?;
    let scenarios = temp.0.join("scenarios");
    let scenario = scenarios.join("demo");
    fs::create_dir_all(&scenario)?;
    fs::write(
        scenario.join("scenario.config.json"),
        r#"{"prompt":"Create a page","image":{"dockerfile":"missing.Dockerfile"}}"#,
    )?;
    let scenarios = scenarios.to_string_lossy().into_owned();
    let capture = Arc::new(Mutex::new(Vec::new()));
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::new("trace"))
        .with_writer(TestWriter(Arc::clone(&capture)))
        .with_ansi(false)
        .with_span_events(tracing_subscriber::fmt::format::FmtSpan::NEW)
        .finish();
    let output = std::thread::spawn(move || {
        tracing::subscriber::with_default(subscriber, || {
            run([
                "scenario",
                "image",
                "build",
                "demo",
                "--scenarios",
                &scenarios,
            ])
        })
    })
    .join()
    .map_err(|_| io::Error::other("trace capture thread panicked"))?;
    assert_eq!(output.exit_code, 1);
    assert!(output.stdout.is_empty());
    assert!(output.stderr.contains("Dockerfile"));
    let trace = String::from_utf8(
        capture
            .lock()
            .map_err(|_| "test writer lock poisoned")?
            .clone(),
    )?;
    assert!(trace.contains("scenario_image_build"), "{trace}");
    assert!(trace.contains("scenario_id=demo"), "{trace}");
    Ok(())
}

#[test]
fn config_errors_include_path_and_cause() {
    let missing = run(["config", "scenario", "does-not-exist.json"]);
    assert_eq!(missing.exit_code, 1);
    assert!(
        missing
            .stderr
            .contains("could not read config does-not-exist.json")
    );
    let module = run(["config", "experiment", "example.ts"]);
    assert_eq!(module.exit_code, 1);
    assert!(module.stderr.contains("module loading"));
}
