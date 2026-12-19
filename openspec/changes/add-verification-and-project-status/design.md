# Design

## Context

See [proposal.md](proposal.md) for scope and [target-verification-status/spec.md](specs/target-verification-status/spec.md) and [project-status-rollup/spec.md](specs/project-status-rollup/spec.md) for observable requirements. P0 (`openspec/changes/add-integration-status/`) established read-only Git worktree inspection (`src/integration-status.ts`) and shared MCP tool registration (`src/context-tools.ts`, `src/tool-schemas.ts`).

In the shared two-project architecture:
- Git establishes revision membership (pinned commit SHAs, ancestry, merge bases, blob OIDs).
- SpecPlanner owns OpenSpec requirements, task status, and caller-assessed verification bound to pinned commits and OpenSpec digests.
- Context Store supplies privacy-filtered historical citations joined by the host agent via MCP using `project`, `change_id`, `task_id`, and commit SHAs.

## Goals / Non-Goals

**Goals**:
- Deliver P1 MCP tools: `record_verification`, `verification_status`, and `project_status`.
- Persist target-commit verification assessments strictly outside Git repositories in SpecPlanner's private data directory using atomic writes.
- Enforce strict target-commit and OpenSpec content-digest binding so partial, failed, inconclusive, stale, or other-commit assessments never falsely verify `target.commit`.
- Wire `integration_status` to reflect exact full target-commit verification assessments while preserving all existing P0 behavior when none exists.
- Keep all responses compact, deterministic, bounded, and explicit about omissions, uncertainties, and caller-assessment authority.

**Non-Goals**:
- Native Orca panel UI integration (`src/orca-bridge.ts`, `src/panel.tsx`, etc.) — deferred to P2.
- Executing repository tests/builds, fetching remotes, checking out branches, or triggering OpenSpec archive.
- Embedding a model runtime, managing credentials, or adding npm dependencies.

## Decisions

### D1: Shared explicit-workspace and Git target resolution
Extract and export reusable read-only helpers from `src/integration-status.ts`:
- `resolveRepositoryTarget(workspace, targetRef)` for canonical workspace validation (`OpenSpecWorkspace.identity()`, `OpenSpecWorkspace.checkTree()`), real Git repository verification (`--show-toplevel`, `--git-common-dir`), canonical `repositoryId = sha256(commonDir)`, `project` extraction, and validated `targetRef` resolution to a full commit SHA (including targets without a checked-out worktree).
- `inspectChangesAtCommit` (extended to retain sorted regular non-symlink blob paths and candidate evidence paths per change) and safe `computeAncestrySafe` (handling pruned/missing historical commits as `"unknown"` instead of failing).
- `collectIntegrationData` so `integration_status` and `project_status` share one Git worktree/snapshot pass without duplicating logic or losing exact pre-truncation rollup counts.

All three P1 tools require `workspacePath: z.string().min(1)` and instantiate `new OpenSpecWorkspace(workspacePath)` directly in `src/context-tools.ts`, rejecting omitted/`null` paths, personal storage, and `SPECPLANNER_WORKSPACE` fallbacks.

*Alternatives considered*: Duplicating Git plumbing inside each new module. Rejected because subtle drift in ref validation, symlink handling, or worktree common-dir checks would weaken security boundaries.

### D2: Repository-scoped private verification storage keyed by canonical `commonDir` SHA-256
Persist verification assessments outside every Git repository at `<dataDir>/workspace-<repositoryId>/verifications/<uuid>.json`, where `repositoryId = sha256(canonical commonDir)`. Write atomically via `0o700` directory creation, `0o600` temp file with `flag: "wx"`, and `rename`, matching `ArchiveService`'s `archive-previews/` convention (`src/archive.ts`).

Keying by canonical `commonDir` SHA-256 rather than an individual worktree path allows sibling worktrees of the same Git repository (e.g., `acme-demo-main` and `acme-demo-worker`) to share repository verification records—so a worker-branch assessment recorded from `acme-demo-worker` is visible under `otherCommitAssessments` when inspecting `main` from `acme-demo-main`—while strictly isolating separate repositories (e.g., `other-owner/demo` has a distinct `commonDir` and `repositoryId`). Every read re-validates `record.repositoryId === repositoryId` and reports corrupted JSON records in `uncertainties` rather than crashing read-only tools.

Include a monotonic integer `sequence` per repository alongside UTC `assessedAt` so sequential assessments written within the same millisecond have a deterministic latest order (`assessedAt` desc, `sequence` desc, `id` asc).

*Alternatives considered*: Keying by worktree path (`wsIdentity.id`). Rejected because multi-worktree workflows record assessments from worker or target worktrees interchangeably against the same repository's commits, and per-worktree silos would hide worker assessments from `otherCommitAssessments` or split target assessments across checkouts.

### D3: Strict binding and evidence validation for `record_verification` and `verification_status`
Each persisted `VerificationAssessment` binds: `schemaVersion: 1`, `id`, `sequence`, `project`, `repositoryId`, `targetCommit`, `targetRefAtRecord`, `change_id`, `task_id` (`string | null`), `changeContentDigest`, `outcome` (`"verified" | "failed" | "inconclusive"`), `scope` (`"full" | "partial"`), `scopeNote` (`string | null`), `summary`, `evidencePaths`, `checks`, `notes`, `assessedAt`, and explicit `authority` prose stating that SpecPlanner records caller assessments and never executes repository code or independently proves checks.

Evidence path validation rejects absolute paths, backslashes, control characters, empty/`.`/`..` segments, and `openspec/changes/` prefixes, and verifies each path exists as a regular non-symlink Git blob (`mode !== "120000"`, `type === "blob"`) under `openspec/changes/<change_id>/` in `targetCommit`'s Git tree. Recording `outcome: "verified"` requires at least one validated evidence path; `"failed"` and `"inconclusive"` allow zero or more validated paths.

Evaluation in `verification_status` partitions repository assessments for `change_id`:
- Exact target-commit matches require `repositoryId`, `targetCommit`, `change_id`, exact `task_id` scope (`assessment.task_id === requestedTaskId`), and `changeContentDigest === targetSnap.contentDigest`.
- `targetStatus` is computed from the latest exact match: `"verified"` (`targetVerified: true`, `fullAcceptanceMet: true`) ONLY for `outcome === "verified" && scope === "full"`; `"partial"` for `outcome === "verified" && scope === "partial"`; `"failed"` or `"inconclusive"` for those outcomes; `"unverified"` when no exact match exists.
- When `requestedTaskId === null`, task-scoped assessments on `targetCommit` are reported in `targetTaskAssessments` without ever marking the change `"verified"`.
- Assessments on any commit `!== targetCommit` (for the requested `task_id`, or any `task_id` in the change when queried at change level) are reported in `otherCommitAssessments` with `gitAncestry`, `mergeBase`, `contentDigestMatchesTarget`, and an explicit caveat; they never verify `targetCommit`.

### D4: Minimal, backward-compatible wiring into `integration_status`
Pass optional `dataDir?: string` into `integrationStatus` (supplied by `registerContextTools` in `src/context-tools.ts`). For each active change, evaluate exact change-level (`task_id: null`) verification against `(repoId, targetCommit, change_id, targetSnap.contentDigest)`. Report `change.verification.targetStatus: "verified"` ONLY when an exact full-scope `"verified"` assessment is the latest exact match; in all other cases (absent, partial, failed, inconclusive, or other-commit only), keep `change.verification.targetStatus: "unverified"` with the existing unverified basis so all existing P0 tests and callers remain intact, while surfacing compact optional `latestTargetAssessment`, `assessmentNote`, and `otherCommitAssessmentCount` metadata when relevant. Include verification output inside the `knownRevision` digest so recording an assessment invalidates cached responses.

### D5: Four-dimension `project_status` rollup
`project_status` (`src/project-status.ts`) runs `collectIntegrationData` once and combines it with repository verification assessments across all discovered active changes. Every per-change entry separates:
1. `target`: target planning/task checklist state at `target.commit`.
2. `integration`: cross-worktree discrepancy kinds, unintegrated/diverged/dirty/behind/matched worktree counts, bounded union of `differingTaskIds`, and bounded `discrepantWorktrees`.
3. `contentEquivalence`: counts across `identical`, `different`, `source_only`, `target_only`, `both_absent`, `unknown`, and `content_equivalent_diverged`.
4. `verification`: `targetStatus`, `targetVerified`, `fullAcceptanceMet`, `basis`, `authority`, `latestTargetAssessment`, `targetTaskAssessmentsCount`, `otherCommitAssessmentCount`, `hasCandidateEvidence`, `targetCandidateEvidenceCount`, and `otherCommitCandidateEvidenceCount`.

Discrepancies-first ordering places changes with integration discrepancies first, followed by explicit non-verified target assessments (`failed`/`inconclusive`/`partial`), incomplete target planning/tasks, unverified target status, and matched/verified changes last (tie-breaking by `change_id`). When `includeMatched: false`, only changes that are cleanly matched across worktrees, complete in target planning and tasks, and `"verified"` on `target.commit` are omitted and counted in `omissions.matchedChangesOmitted`.

## Risks / Trade-offs

- **Corrupted or hand-edited files in private `verifications/` directory** -> Mitigated by validating each record on load and surfacing invalid filenames in `uncertainties` without crashing read-only tools.
- **Pruned or GC'd historical commits referenced by older assessments** -> Mitigated by verifying commit existence in `computeAncestrySafe` and reporting `gitAncestry: "unknown"` with a caveat instead of failing `verification_status` or `project_status`.
- **Concurrent `record_verification` writes** -> Mitigated by unique temp filenames (`<id>.<uuid>.tmp` with `flag: "wx"`) and atomic `rename`; each assessment is an immutable append-only record so writers never overwrite each other's files.

## Migration Plan

Additive MCP tools and private storage directory (`workspace-<repositoryId>/verifications/`). Existing tools, panel views, repository files, and private board/review/archive-preview stores require no migration.
