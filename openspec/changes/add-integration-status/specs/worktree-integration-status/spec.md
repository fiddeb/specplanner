# Worktree integration status

## Purpose

Provide a read-only, bounded, deterministic comparison of active OpenSpec changes across a Git repository's registered worktrees against a pinned target commit without conflating checklists, Git ancestry, content equivalence, uncommitted edits, or target verification.

## ADDED Requirements

### Requirement: Explicit workspace and pinned target resolution
`integration_status` SHALL require an explicit absolute `workspacePath` and a `targetRef` string. It SHALL validate `workspacePath` through SpecPlanner's shared workspace validation, verify that it is a real Git repository root, reject store-only external OpenSpec pointers and symlinks in `openspec/`, validate `targetRef` against unsafe syntax, and pin `targetRef` to a full Git commit SHA with zero repository writes, fetches, checkouts, or code execution.

#### Scenario: Target commit without a checked-out worktree
- **WHEN** `integration_status` is called with a valid `workspacePath` and a `targetRef` (branch, ref, or commit SHA) that has no checked-out worktree
- **THEN** the tool pins `target.commit` to the resolved commit SHA, reads active OpenSpec changes directly from Git object storage at that commit, reports `target.checkedOutInWorktrees` as empty, and completes without modifying the repository

#### Scenario: Invalid ref or non-Git workspace
- **WHEN** `integration_status` is called with a missing or null `workspacePath`, a non-Git directory, a fake `.git` directory, an unknown ref, or an unsafe `targetRef` such as `--all`, `main..HEAD`, `HEAD~1`, or shell metacharacters
- **THEN** the tool rejects the call with an explicit error and performs no mutations

### Requirement: Cross-worktree OpenSpec change comparison
`integration_status` SHALL inspect only worktrees registered to the repository's Git common directory and derive `project` (`owner/repo`) only from unambiguous `origin` URLs (else `null`). It SHALL compare active `openspec/changes/<change_id>/` trees using `change_status` semantics, extract unambiguous `task_id` values, and use merge bases to separate unintegrated work from older copies without false certainty on cherry-picks or squashes.

#### Scenario: Shared task discrepancy on worker branch (`acme/demo`)
- **WHEN** repository `acme/demo` has active change `add-selective-ingestion` with 7 of 8 tasks checked on target `main` (task `"3.2"` unchecked) and 8 of 8 tasks checked on a worker branch worktree (task `"3.2"` checked), plus an unrelated newer website change on another branch and a separate repository `other-owner/demo`
- **THEN** calling `integration_status` for `acme/demo` with `change_id: "add-selective-ingestion"` reports `project: "acme/demo"`, pinned target and worker commit SHAs, target tasks `7/8` (`incomplete`), worker committed tasks `8/8` (`complete`), `differingTaskIds: ["3.2"]`, and excludes both the unrelated website change and `other-owner/demo`

#### Scenario: Merge base filters older untouched copies
- **WHEN** a diverged or behind worktree has an older copy of an active change that matches the merge base byte-for-byte while the target commit advanced that change
- **THEN** the tool classifies that worktree entry as `behind_target` rather than unintegrated new work and does not report it as a discrepancy unless it also has local uncommitted edits to that change

#### Scenario: Cherry-pick or squash merge content equivalence
- **WHEN** a worker branch and the target commit diverged from their merge base, both changed an active OpenSpec change from the merge base, and the resulting committed OpenSpec files match byte-for-byte
- **THEN** the tool reports `gitAncestry: "diverged"`, `contentEquivalence: "identical"`, and `syncState: "content_equivalent_diverged"` with an explicit caveat that Git ancestry does not prove the worker commit or non-OpenSpec code is integrated into the target

### Requirement: Separate local uncommitted state and verification authority
`integration_status` SHALL report local uncommitted edits under `openspec/changes/<change_id>/` separately from committed `HEAD` vs `target.commit` comparisons, keep workspace identity and commit SHAs separate from OpenSpec content digests, and omit non-OpenSpec dirty paths and private session/review data. It SHALL report `verification.targetStatus: "verified"` only when an exact full-scope change-level target-commit assessment exists, and `"unverified"` otherwise.

#### Scenario: Dirty worktree edits stay separate from pinned target commit
- **WHEN** a worktree (including one checked out at `target.commit`) has uncommitted or untracked edits to `openspec/changes/<change_id>/tasks.md`
- **THEN** committed status still reflects `HEAD` vs `target.commit`, while `localUncommitted` reports `changeDirty: true`, bounded changed paths relative to the change directory, working-tree task counts, and task IDs differing from `HEAD` and `target.commit`

#### Scenario: Worker verification evidence remains unverified for target
- **WHEN** a worker branch contains a verification file documenting approval at reduced load and all tasks are checked (`8/8`)
- **THEN** `verification.targetStatus` remains `"unverified"` for `target.commit` with an explicit basis stating that checklists and worker/historical evidence do not establish target acceptance

### Requirement: Bounded, read-only, deterministic MCP responses
`integration_status` SHALL return a compact, deterministic, discrepancies-first response by default (omitting clean matched changes and worktrees unless `includeMatched: true` or selected via `change_id`). It SHALL enforce explicit bounds on changes, worktrees, task diffs, and dirty files, report all omissions and uncertainties explicitly, support conditional reuse via `knownRevision`, and leave repository files, Git state, and existing tools unchanged.

#### Scenario: Inaccessible, detached, or bounded inputs report explicit omissions and uncertainties
- **WHEN** a repository contains a detached HEAD worktree, a missing/prunable or unreadable worktree, or more differing changes/tasks than the configured bound
- **THEN** the tool still inspects accessible worktrees without failing the whole call, marks detached worktrees explicitly, lists missing/inaccessible worktrees in `worktrees` and `uncertainties`, and reports exact omitted counts in `omissions`
