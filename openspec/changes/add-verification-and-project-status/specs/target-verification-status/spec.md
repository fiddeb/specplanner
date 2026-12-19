# Target verification status

## Purpose

Persist caller-supplied verification assessments outside Git repositories and evaluate verified acceptance strictly against a pinned Git target commit, repository identity, change ID, task scope, and OpenSpec change content digest.

## ADDED Requirements

### Requirement: Explicit workspace and target-commit binding in `record_verification`
`record_verification` SHALL be a write tool (`readOnlyHint: false`, `destructiveHint: false`, `openWorldHint: false`) requiring explicit absolute `workspacePath` (no omission, `null`, personal storage, or env fallback), validated `targetRef` pinned to `target.commit` (including worktree-less targets), `change_id`, optional `task_id`, `outcome` (`verified|failed|inconclusive`), `scope` (`full|partial`), optional `scopeNote`, non-empty `summary`, `evidencePaths`, and optional `checks` and `notes`.

#### Scenario: Record a partial reduced-load assessment on a worker commit
- **WHEN** `record_verification` is called for `acme/demo`, change `add-selective-ingestion`, task `"3.2"`, pinned to a worker commit with `outcome: "verified"`, `scope: "partial"`, `scopeNote: "reduced_load"`, non-empty `summary`, and `evidencePaths: ["verification.md"]`
- **THEN** the tool persists the assessment bound to `repositoryId`, the worker commit SHA, `change_id`, `task_id: "3.2"`, `changeContentDigest`, UTC `assessedAt`, and caller-assessment authority outside the Git repository, leaves Git files untouched, and returns `effectiveTargetStatus: "partial"` and `fullAcceptanceMet: false`

### Requirement: Validated target-tree evidence and atomic private storage
`record_verification` SHALL require `openspec/changes/<change_id>/` to exist cleanly in `targetCommit`'s Git tree, SHALL require at least one evidence path when `outcome` is `"verified"`, SHALL verify every evidence path is a traversal-free relative path resolving to a regular non-symlink blob in `targetCommit`'s tree, and SHALL write records atomically in SpecPlanner's private data directory without mutating repository files or triggering archive.

#### Scenario: Reject invalid workspace, ref, traversal, missing, or symlinked evidence
- **WHEN** `record_verification` is called with an omitted or `null` `workspacePath`, an invalid or unknown `targetRef`, a missing change in `targetCommit`, an evidence path containing `..` or absolute segments, an evidence path absent from `targetCommit`, a symlink blob (`120000`) in `targetCommit`, or empty `evidencePaths` with `outcome: "verified"`
- **THEN** the tool rejects the call with an explicit error and writes neither repository files nor private assessment records

### Requirement: Exact target-commit evaluation in `verification_status`
`verification_status` SHALL be read-only (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`) and require explicit absolute `workspacePath`, validated `targetRef`, `change_id`, and optional `task_id`. It SHALL report `targetStatus: "verified"` (`targetVerified: true`, `fullAcceptanceMet: true`) ONLY when the latest exact match for `(repositoryId, targetCommit, change_id, task_id scope, changeContentDigest)` has `outcome: "verified"` and `scope: "full"`.

#### Scenario: Exact full target-commit assessment establishes verified caller assessment
- **WHEN** a full-scope `"verified"` assessment with valid evidence is recorded on `targetCommit` (including a target ref without a checked-out worktree) and `verification_status` is called for that exact `targetRef`, `change_id`, and `task_id` scope
- **THEN** `verification_status` reports `targetStatus: "verified"`, `targetVerified: true`, `fullAcceptanceMet: true`, returns `latestTargetAssessment`, states explicitly that SpecPlanner records caller assessments rather than executing code or proving checks, and supports unchanged reuse via `knownRevision`

#### Scenario: Partial, failed, and inconclusive target assessments do not establish full acceptance
- **WHEN** the latest exact target-commit assessment has `outcome: "verified"` with `scope: "partial"` (such as `"reduced_load"`), or `outcome: "failed"`, or `outcome: "inconclusive"`
- **THEN** `verification_status` reports `targetStatus` as `"partial"`, `"failed"`, or `"inconclusive"` respectively, with `targetVerified: false` and `fullAcceptanceMet: false`

### Requirement: Non-target assessments, candidate evidence hints, and repository isolation
Assessments on commits other than `target.commit` SHALL NEVER verify `target.commit`; without an exact target assessment, `targetStatus` SHALL remain `"unverified"` (`targetVerified: false`), and non-target records SHALL appear under `otherCommitAssessments` with commit SHA, Git ancestry, digest match flag, and caveat. Candidate evidence files in `target.commit` SHALL be reported separately as unassessed hints, with `omissions`, `uncertainties`, and strict change/repository isolation.

#### Scenario: Worker reduced-load assessment does not verify target `main`
- **WHEN** `acme/demo` has a worker-branch reduced-load assessment on `workerSha` for `add-selective-ingestion` task `"3.2"`, and `verification_status` is called for `targetRef: "main"`, `change_id: "add-selective-ingestion"`, `task_id: "3.2"`
- **THEN** `verification_status` reports `targetStatus: "unverified"`, `targetVerified: false`, `fullAcceptanceMet: false`, `latestTargetAssessment: null`, and lists the worker assessment under `otherCommitAssessments` with `targetCommit: workerSha`, `gitAncestry: "ahead_of_target"`, `scope: "partial"`, `scopeNote: "reduced_load"`, and an explicit non-target caveat

#### Scenario: Advancing target commit or changing OpenSpec content invalidates earlier verification
- **WHEN** a full-scope `"verified"` assessment is recorded for `targetCommit` `T1`, and `main` later advances to commit `T2` (with or without OpenSpec file changes)
- **THEN** calling `verification_status` against `T2` reports `targetStatus: "unverified"`, `targetVerified: false`, `fullAcceptanceMet: false`, and moves the `T1` assessment into `otherCommitAssessments` with `gitAncestry: "merged_ancestor"`

#### Scenario: Repository and change isolation
- **WHEN** assessments exist for another change (such as `update-website-copy`) in `acme/demo` or for `add-selective-ingestion` in a separate repository (`other-owner/demo`)
- **THEN** `verification_status` for `acme/demo` and `add-selective-ingestion` excludes both and reports no cross-change or cross-repository leakage

### Requirement: Wire exact target-commit verification into `integration_status`
`integration_status` SHALL report `verification.targetStatus: "verified"` when the latest exact change-level assessment for `(repositoryId, targetCommit, change_id, changeContentDigest)` has `outcome: "verified"` and `scope: "full"`. Whenever no exact full target-commit assessment exists (including partial, failed, inconclusive, or other-commit assessments), it SHALL keep `verification.targetStatus: "unverified"` and preserve all existing `integration_status` guarantees.

#### Scenario: `integration_status` reflects exact full verification and stays unverified otherwise
- **WHEN** `integration_status` runs with no exact full change-level target-commit assessment (or only a worker-branch or partial assessment)
- **THEN** `change.verification.targetStatus` remains `"unverified"`
- **WHEN** an exact full-scope `"verified"` change-level assessment is recorded for `target.commit`
- **THEN** `integration_status` reports `change.verification.targetStatus: "verified"` with the bound assessment metadata and explicit caller-assessment authority statement
