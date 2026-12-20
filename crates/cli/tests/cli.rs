use agent_eval_cli::run;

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
