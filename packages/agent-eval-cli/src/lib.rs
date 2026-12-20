use napi_derive::napi;

#[napi(object)]
pub struct CliOutput {
    pub exit_code: u32,
    pub stdout: String,
    pub stderr: String,
}

#[napi]
pub fn run(args: Vec<String>) -> CliOutput {
    let output = agent_eval_cli::run(args);
    CliOutput {
        exit_code: u32::from(output.exit_code),
        stdout: output.stdout,
        stderr: output.stderr,
    }
}
