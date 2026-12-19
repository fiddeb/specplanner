# Project status rollup

## Purpose

Provide a single read-only, bounded, deterministic cross-change rollup combining target planning/task checklists, cross-worktree Git integration, OpenSpec content equivalence, and target-commit verification against a pinned Git target commit.

## ADDED Requirements

### Requirement: Cross-change rollup with four separated dimensions
`project_status` SHALL be read-only (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`), require explicit absolute `workspacePath` and validated `targetRef` pinned to `target.commit`, and return canonical `project` (`owner/repo` or `null`), `repository`, `target`, `summary`, and per-change entries keeping four dimensions separate: target planning/tasks, Git integration, content equivalence, and target verification. It SHALL NOT collapse them into a single "done" flag.

#### Scenario: Shared `acme/demo` rollup keeps dimensions and projects separate
- **WHEN** `project_status` is called for `acme/demo` with `targetRef: "main"`, where `add-selective-ingestion` is `7/8` on `main` (task `"3.2"` open), `8/8` on a worker branch with a reduced-load assessment on `workerSha`, `update-website-copy` is an unrelated newer change on another branch, and `other-owner/demo` is a separate repository
- **THEN** `project_status` reports `project: "acme/demo"`, pinned `target.commit`, zero contamination from `other-owner/demo`, separate entries for `add-selective-ingestion` and `update-website-copy`, and for `add-selective-ingestion` shows target tasks `7/8` (`incomplete`), integration discrepancy `ahead_of_target` and `task_mismatch` with `differingTaskIds: ["3.2"]` and `unintegratedWorktrees: 1`, content equivalence showing `differentWorktrees: 1`, and verification `targetStatus: "unverified"` with `fullAcceptanceMet: false`, `latestTargetAssessment: null`, `otherCommitAssessmentCount: 1`, and `hasCandidateEvidence: false`

#### Scenario: Read-only execution and targets without checked-out worktrees
- **WHEN** `project_status` is called with a valid `targetRef` that has no checked-out worktree
- **THEN** the tool pins `target.commit`, evaluates active changes directly from Git object storage and private verification records, and performs no fetching, checkout, repository writes, or code execution

### Requirement: Bounded discrepancies-first pagination and conditional reuse
`project_status` SHALL support `includeMatched` (default `false`), `maxChanges` (1–50, default 20), `maxWorktrees` (1–50, default 20), `maxTaskDiffs` (1–100, default 20), and `knownRevision`. By default, only clean matched changes whose target planning and tasks are complete and whose `target.commit` is `"verified"` SHALL be omitted and counted in `omissions.matchedChangesOmitted`. All truncations and caveats SHALL appear in `omissions` and `uncertainties`.

#### Scenario: Matched and verified changes are omitted by default and reused via `knownRevision`
- **WHEN** a repository contains both a discrepant/unverified change and a clean matched change whose target tasks are complete and whose `target.commit` has a full-scope `"verified"` assessment
- **THEN** calling `project_status` with default options omits the matched verified change (counting it in `omissions.matchedChangesOmitted`), calling with `includeMatched: true` includes it, and calling again with the returned `revision` as `knownRevision` returns a compact `unchanged: true` payload
