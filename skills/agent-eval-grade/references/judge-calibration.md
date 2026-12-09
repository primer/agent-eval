# Calibrate a scenario judge

## Table of Contents

- [Label the same evidence](#label-the-same-evidence), L:9
- [Separate revision from validation](#separate-revision-from-validation), L:22
- [Report misses and false alarms](#report-misses-and-false-alarms), L:33

## Label the same evidence

Run a focused set of scenarios that spans correct alternatives, clear
failures, and boundary cases. From each saved trial, pair the configured
judge score (mapped to pass or fail) with a reviewer label for the same
criterion. Have someone who knows the task label the evidence without seeing
the judge verdict and, when possible, without knowing the treatment.

Record the trial ID, evidence location, label, and reason. Resolve disputed
labels with the reviewer rather than using the judge to break the tie. Use
the workspace or session artifacts from the scored trial, not a later agent
run: a new output needs its own label. There is no judge-only CLI command.

## Separate revision from validation

- If examples are needed in the judge instructions, take them from a small
  separate set. Never include development or held-out examples in instructions.
- Use a labeled development set to compare judgments, inspect disagreements,
  and clarify the rubric or the evidence it receives. Keep closely related
  variants of the same output together when splitting the data.
- Freeze the rubric, model, and effort before scoring untouched held-out
  examples. If those results inform another revision, use fresh held-out data
  for the next validation claim.

## Report misses and false alarms

Treat the **failure** as the positive class. On examples with a valid judge
verdict, report both rates and their counts:

| Metric                                  | Calculation                                                               |
| :-------------------------------------- | :------------------------------------------------------------------------ |
| Failure detection (true positive rate)  | Human-labeled failures the judge failed / scorable human-labeled failures |
| Correct acceptance (true negative rate) | Human-labeled passes the judge passed / scorable human-labeled passes     |

For example, catching 8 of 10 failures and accepting 18 of 20 passes gives
80% failure detection and 90% correct acceptance, respectively. Report
grader errors and missing evidence separately, including how many labeled
examples could not be scored. If a class has no scorable examples, its rate is
unavailable. Do not use aggregate agreement in place of both rates: always
passing will look accurate on a set with few failures.

Decide what is adequate based on the costs of a miss and a false alarm.
Report limited sample size or coverage as uncertainty; use manual review
rather than claiming the judge is reliable when evidence is insufficient.
Recheck alignment when the rubric, judge model, or task distribution changes.

Adapted from [How do I know if I can trust my automated eval?](https://hamel.dev/blog/posts/evals-faq/how-do-i-know-if-i-can-trust-my-automated-eval.html)
in the AI Evals FAQ.
