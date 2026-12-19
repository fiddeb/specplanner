# Proposal

## Why

Active OpenSpec changes in multi-worktree Git workflows frequently advance on worker branches before landing on the target branch. Existing SpecPlanner tools (`list_changes`, `change_status`) inspect only one checkout at a time and cannot tell a host agent whether a change or task checked off in another worktree is integrated into a pinned target commit, merely an older untouched copy, uncommitted locally, or only content-equivalent across diverged commits.

## What Changes

- Add a read-only MCP tool `integration_status` using SpecPlanner's existing shared tool registration and workspace validation.
- Require an explicit absolute `workspacePath` and a `targetRef` (branch, ref, or commit SHA, including a target with no checked-out worktree), validate `targetRef`, and pin it to a full Git commit SHA.
- Compare active OpenSpec changes across all registered Git worktrees of that repository using merge bases, separating planning/checklist state, Git ancestry, OpenSpec content equivalence, local uncommitted edits, and target verification status.
- Return a compact, deterministic, discrepancies-first structured response with an optional single `change_id` filter, bounded task-ID diffs, explicit omissions, and explicit uncertainties for inaccessible, dirty, detached, missing, or ambiguous data.
- Document a compact response example and practical usage guidance in `docs/closeout-and-context.md`.

### Scope Exclusions

- `verification_status`, `project_status`, and native Orca/MCP panel UI views are follow-up work outside P0.
- This change adds no external service dependencies, embedded model runtime, network operations, credentials, Git writes, checkouts, fetches, or automatic code execution.
- Local package installation, plugin release packaging, CI edits, Git commits, and archiving this change are excluded.

## Capabilities

### New Capabilities

- `worktree-integration-status`: Read-only cross-worktree OpenSpec change comparison against a pinned Git target commit with explicit boundaries between Git ancestry, content equivalence, task checklists, uncommitted local edits, and unverified target acceptance.

### Modified Capabilities

None. Existing `planning-integration`, `change_status`, document/review, board, and archive contracts remain unchanged.

## Impact

- **Codex / MCP server**: Adds `integration_status` to the shared MCP tool surface (`src/context-tools.ts`, `src/tool-schemas.ts`, and a new `src/integration-status.ts` module). Existing tools and schemas are unchanged.
- **Native Orca panel**: Unaffected in P0; `src/orca-bridge.ts` panel tool allowlist and panel views are unchanged.
- **Storage and compatibility**: No board, review, or repository storage format changes. No new package dependencies.
- **Note on authoring environment**: SpecPlanner MCP tools were unavailable in this worker environment, so these OpenSpec artifacts were authored directly against `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, and validated locally with the pinned OpenSpec 2.0.0 CLI.
