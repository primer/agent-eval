use std::io::{self, Write};

fn main() -> std::process::ExitCode {
    agent_eval_cli::init_tracing();
    let output = agent_eval_cli::run(std::env::args_os().skip(1));
    if let Err(error) = io::stdout().lock().write_all(output.stdout.as_bytes()) {
        eprintln!("error: could not write stdout: {error}");
        return std::process::ExitCode::FAILURE;
    }
    if let Err(error) = io::stderr().lock().write_all(output.stderr.as_bytes()) {
        eprintln!("error: could not write stderr: {error}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::from(output.exit_code)
}
