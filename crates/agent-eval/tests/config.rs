use agent_eval::{Config, ConfigKind, config::ExperimentTarget, parse_config};

#[test]
fn benchmark_defaults_and_inline_scenarios() -> Result<(), Box<dyn std::error::Error>> {
    let config = parse_config(
        ConfigKind::Benchmark,
        r#"{
        "name":"baseline","description":"","models":["gpt-5.4"],
        "capabilities":[{"name":"ui","scenarios":["button",{"path":"./scenarios/dialog","name":"dialog"}]}]
    }"#,
    )?;
    let Config::Benchmark(config) = config else {
        panic!("wrong config kind")
    };
    assert_eq!(config.runners, vec![agent_eval::config::Runner::CopilotCli]);
    assert_eq!(config.capabilities[0].scenarios.len(), 2);
    Ok(())
}

#[test]
fn experiment_targets_are_exclusive() -> Result<(), Box<dyn std::error::Error>> {
    for target in [r#""scenarios":["button"]"#, r#""benchmark":"baseline""#] {
        let input =
            format!(r#"{{"name":"test","description":"","models":[],"treatments":[],{target}}}"#);
        assert!(matches!(
            parse_config(ConfigKind::Experiment, &input)?,
            Config::Experiment(_)
        ));
    }
    let both = r#"{"name":"test","description":"","models":[],"treatments":[],"scenarios":[],"benchmark":"baseline"}"#;
    assert!(parse_config(ConfigKind::Experiment, both).is_err());
    let missing = r#"{"name":"test","description":"","models":[],"treatments":[]}"#;
    assert!(parse_config(ConfigKind::Experiment, missing).is_err());
    let benchmark =
        r#"{"name":"test","description":"","models":[],"treatments":[],"benchmark":"baseline"}"#;
    let Config::Experiment(config) = parse_config(ConfigKind::Experiment, benchmark)? else {
        panic!("wrong config kind")
    };
    assert!(matches!(config.target, ExperimentTarget::Benchmark { .. }));
    Ok(())
}

#[test]
fn parsing_reports_fields_and_rejects_trailing_data() {
    let input = r#"{"name":"test","description":"","models":[],"treatments":[],"scenarios":[],"attempts":0}"#;
    let Err(error) = parse_config(ConfigKind::Experiment, input) else {
        panic!("accepted zero attempts")
    };
    assert!(error.to_string().contains("attempts"), "{error}");
    assert!(parse_config(ConfigKind::Scenario, r#"{"prompt":"hello"} {}"#).is_err());
    assert!(parse_config(ConfigKind::Scenario, r#"{"prompt":"hello","typo":true}"#).is_err());
}

#[test]
fn duplicate_and_reserved_names_are_errors() {
    for treatments in [
        r#"[{"name":"Control"}]"#,
        r#"[{"name":"same"},{"name":"same"}]"#,
    ] {
        let input = format!(
            r#"{{"name":"test","description":"","models":[],"scenarios":[],"treatments":{treatments}}}"#
        );
        assert!(parse_config(ConfigKind::Experiment, &input).is_err());
    }
    for runners in [r#"[]"#, r#"["copilot-cli","copilot-cli"]"#, r#"["other"]"#] {
        let input = format!(
            r#"{{"name":"test","description":"","models":[],"capabilities":[],"runners":{runners}}}"#
        );
        assert!(parse_config(ConfigKind::Benchmark, &input).is_err());
    }
    let duplicate = r#"{"name":"test","description":"","models":[],"capabilities":[
        {"name":"ui","scenarios":["button",{"path":"./button"}]}]}"#;
    assert!(parse_config(ConfigKind::Benchmark, duplicate).is_err());
}

#[test]
fn scenario_images_and_unsupported_hooks() -> Result<(), Box<dyn std::error::Error>> {
    let Config::Scenario(config) = parse_config(
        ConfigKind::Scenario,
        r#"{
        "prompt":"Create a page","image":{"dockerfile":"Dockerfile","args":{"VERSION":"1"}}
    }"#,
    )?
    else {
        panic!("wrong config kind")
    };
    let Some(agent_eval::config::Image::Build(image)) = config.image else {
        panic!("wrong image kind")
    };
    assert_eq!(image.context.as_str(), ".");
    for input in [
        r#"{"prompt":"hello","checks":[{"name":"check"}]}"#,
        r#"{"prompt":"hello","judges":[{"name":"judge"}]}"#,
        r#"{"prompt":"hello","setup":"ignored?"}"#,
        r#"{"prompt":"hello","image":{"dockerfile":"Dockerfile","args":{"AGENT_EVAL_BASE_IMAGE":"override"}}}"#,
    ] {
        assert!(parse_config(ConfigKind::Scenario, input).is_err());
    }
    Ok(())
}
