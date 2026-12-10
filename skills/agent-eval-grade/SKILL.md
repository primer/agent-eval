---
name: agent-eval-grade
description: 'Use when choosing, writing, or verifying a scenario check or judge in agent-eval, or calibrating a judge against labeled trials. Do not use to select the scenario target, diagnose why a model behaved a certain way, or test the evaluation library itself.'
---

# Grade an agent-eval scenario

Start with the expected behavior, acceptable alternatives, and a concrete
failure. If the target is still unclear, use `agent-eval-design` before
implementing a grader. Read the checks reference and, only when needed, the
judges reference via `node_modules/@primer/agent-eval/docs/AGENTS.md`. In the
agent-eval repository, use `packages/agent-eval/docs/AGENTS.md`.

## Choose the narrowest reliable grader

| What establishes the target?                                         | Where to grade                                              |
| :------------------------------------------------------------------- | :---------------------------------------------------------- |
| An objective artifact, runtime result, or recorded event             | A deterministic scenario `checks` hook                      |
| A meaning or quality distinction a competent reviewer must interpret | A scenario `judges` rubric for that criterion               |
| Both kinds of evidence                                               | Separate outcomes, using a judge only for the semantic part |

- Read artifacts or session events directly when possible. Use a real command
  or test runner only if the behavior needs execution. An invocation proves
  the action happened, not that it helped the user; a passing build does not
  establish task quality unless building is the target.
- For a new judge, start with two configured scores, such as `0` (fail) and
  `1` (pass). Name the exact evidence to inspect, explain the decision boundary
  and acceptable alternatives, and require a rationale grounded in that
  evidence. Use separate judges for independent criteria. Fix the judge model
  and effort for comparisons. If visual evidence is necessary, arrange it
  before judging; automatic walkthrough capture runs later.
- Declare private grader inputs in its `files`. Keep grading criteria out of
  the implementation prompt beyond the user's genuine requirements. Never
  score based on the treatment name. Require exact wording only when the task
  calls for it.
- Grade a specific library choice only when that choice is part of the
  evaluation target. For example, a discovery scenario can ask for an icon
  without naming a library, then check actual use of the expected library in
  the private grader.

**Example:** For a project search scenario, a runtime check can establish
whether a failed request renders a state distinct from an empty result. If the
target also includes communicating a useful next step, a judge can inspect
what the user actually sees and accept either clear retry instructions or a
labeled retry action. It should fail a generic "No projects" message on a
failed request, not penalize an unrelated layout choice.

## Verify the signal

1. Exercise a known failure, a known pass, and a relevant boundary or
   alternative. For an implementation criterion, confirm the untouched starter
   fails for the intended reason and a correct implementation passes, then
   restore the starter. For an event criterion, contrast the target event with
   missing or unrelated events. Reuse existing verification tools.
2. Distinguish a failed criterion from a grader that could not determine the
   result. A readable event log with no required event can be a failure; an
   unreadable log is an evaluation error. Check the outcome and its evidence
   in the saved result, not just command completion.
3. For a judge, compare judgments with independent human labels before relying
   on them. If only a few examples exist, report this as a smoke test rather
   than a calibrated judge. Keep grader configuration and private references
   fixed across treatments. If the grader changes, use the new version for
   both sides of any reported comparison.

The FAQ's [evaluator selection](https://hamel.dev/blog/posts/evals-faq/how-many-examples-do-i-need-for-an-eval.html)
distinguishes objective rules from failures that require human judgment.
In agent-eval, that distinction determines whether to write a check or a judge.

## References

| Reference                                            | When to load                                                                |
| :--------------------------------------------------- | :-------------------------------------------------------------------------- |
| [Judge calibration](references/judge-calibration.md) | Labeling trials, refining a rubric, or measuring held-out judge reliability |
