# Proposal

## Why

P0 (`add-integration-status`) introduced `integration_status` to compare active OpenSpec changes across registered Git worktrees against a pinned target commit, but it always reported `verification.targetStatus: "unverified"` because SpecPlanner had no private target-commit verification assessment store, no read-only tool to evaluate target-commit verification against pinned commit SHAs and OpenSpec content digests, and no single cross-change rollup combining integration state with target verification.

Without commit-bound verification assessments and a structured project rollup, host agents must inspect each change separately and risk conflating branch-local or reduced-load verification notes, checked tasks, or Git ancestry with verified acceptance on the target commit.

## What Changes

- Add repository-scoped private target-commit verification assessment storage outside the Git repository under SpecPlanner's private data directory (`workspace-<canonical-commonDir-hash>/verifications/`), using atomic writes and never mutating repository Git files or triggering archive.
- Add MCP tool `record_verification` (`readOnlyHint: false`, `destructiveHint: false`) to persist caller-supplied verification assessments bound to `(repositoryId, targetCommit, change_id, task_id, changeContentDigest)` with validated evidence paths verified as regular non-symlink blobs in `targetCommit`'s Git tree.
- Add read-only MCP tool `verification_status` (`readOnlyHint: true`, `destructiveHint: false`) to evaluate target-commit verification for a pinned `targetRef`, `change_id`, and optional `task_id`, keeping partial, failed, inconclusive, stale, and other-commit assessments distinct from full target-commit acceptance and surfacing candidate evidence files as unassessed hints.
- Wire `integration_status` to reflect exact full-scope verified target-commit assessments when present, while keeping `targetStatus: "unverified"` whenever no exact full target-commit assessment exists and preserving all existing `integration_status` behavior and tests.
- Add read-only MCP tool `project_status` (`readOnlyHint: true`, `destructiveHint: false`) to combine `integration_status` and `verification_status` across active OpenSpec changes against a pinned `target.commit` in one compact, deterministic, discrepancies-first rollup keeping all four dimensions (target planning/tasks, cross-worktree Git integration, content equivalence, and target verification) separate.
- Document compact response examples and practical usage guidance in `docs/closeout-and-context.md`.

### Scope Exclusions

- Native Orca panel UI views (`src/orca-bridge.ts`, `src/panel.tsx`, and related panel files) remain untouched for P2 follow-up.
- SpecPlanner records caller assessments and never executes repository code, runs tests, fetches remotes, checks out branches, embeds a model runtime, manages credentials, or triggers archive.
- Existing `openspec/changes/add-integration-status/`, `change_status`, document/review, board, and archive contracts remain preserved.
- Package installation, plugin release packaging, CI edits, Git commits, and archiving this change are excluded.

## Capabilities

### New Capabilities

- `target-verification-status`: Repository-scoped private target-commit verification assessment persistence (`record_verification`), read-only target-commit evaluation (`verification_status`), and exact target-commit verification wiring into `integration_status`.
- `project-status-rollup`: Read-only cross-change rollup (`project_status`) combining target planning/tasks, cross-worktree Git integration, OpenSpec content equivalence, and target-commit verification without collapsing them into a single completion flag.

### Modified Capabilities

None. Existing `planning-integration`, `change_status`, document/review, board, and archive contracts remain unchanged; `integration_status` preserves its contract while reflecting exact full target-commit verification assessments when recorded.

## Impact

- **Codex / MCP server**: Registers `record_verification`, `verification_status`, and `project_status` in `src/context-tools.ts` using shared schemas in `src/tool-schemas.ts`, shared Git/OpenSpec helpers in `src/integration-status.ts`, and new modules `src/verification-status.ts` and `src/project-status.ts`.
- **Native Orca panel**: Unaffected in P1; `src/orca-bridge.ts`, `src/panel.tsx`, and panel build entrypoints remain unchanged.
- **Storage and compatibility**: Additive private JSON records under `<dataDir>/workspace-<repositoryId>/verifications/`; zero repository Git mutations, zero board/review/archive format changes, and no new package dependencies.
- **Note on authoring environment**: SpecPlanner MCP tools were unavailable in this worker environment, so these OpenSpec artifacts were authored directly against `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, and validated locally with the pinned OpenSpec 2.0.0 CLI.
