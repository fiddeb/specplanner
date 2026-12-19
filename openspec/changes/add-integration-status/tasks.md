# Tasks

## 1. Core Git worktree and OpenSpec change inspection

- [x] 1.1 Implement read-only Git plumbing, `targetRef` validation/pinning, canonical `owner/repo` extraction, worktree discovery, and three-way merge-base classification in `src/integration-status.ts` per [Explicit workspace and pinned target resolution](specs/worktree-integration-status/spec.md#requirement-explicit-workspace-and-pinned-target-resolution), [Cross-worktree OpenSpec change comparison](specs/worktree-integration-status/spec.md#requirement-cross-worktree-openspec-change-comparison), [D2](design.md#d2-read-only-git-plumbing-via-execfile-with-code-execution-guards), and [D3](design.md#d3-three-way-merge-base-comparison-without-false-certainty). Verify via temporary Git fixture tests covering target without checkout, merge-base filtering, diverged edits, cherry-pick/squash caution, detached/missing worktrees, and invalid refs.
- [x] 1.2 Implement committed and working-tree OpenSpec change parsing, `change_status`-aligned planning/task/evidence/delta-spec semantics, conservative `task_id` diffing, separate `localUncommitted` reporting, unverified target verification boundary, and bounded discrepancies-first assembly in `src/integration-status.ts` per [Separate local uncommitted state and verification authority](specs/worktree-integration-status/spec.md#requirement-separate-local-uncommitted-state-and-verification-authority), [Bounded, read-only, deterministic MCP responses](specs/worktree-integration-status/spec.md#requirement-bounded-read-only-deterministic-mcp-responses), [D4](design.md#d4-reuse-change_status-semantics-and-conservative-task_id-extraction), [D5](design.md#d5-separate-identity-git-revision-openspec-content-digest-and-verification), and [D6](design.md#d6-discrepancies-first-bounded-responses-with-conditional-reuse). Verify via unit and MCP tests including the `acme/demo` `add-selective-ingestion` task `"3.2"` fixture and dirty worktree fixtures.

## 2. Shared MCP tool registration and documentation

- [x] 2.1 Add shared schema definitions in `src/tool-schemas.ts` and register read-only `integration_status` in `src/context-tools.ts` per [D1](design.md#d1-shared-mcp-registration-with-explicit-required-workspacepath) without altering `change_status` or existing tools. Verify MCP discovery, read-only annotations, explicit `workspacePath` enforcement, and `knownRevision` reuse in `test/integration-status.test.ts`.
- [x] 2.2 Document `integration_status` in `docs/closeout-and-context.md` with a compact response example and practical usage guidance per [proposal.md](proposal.md). Verify the documented example matches actual tool output shape.

## 3. Local verification

- [x] 3.1 Run `npm run check`, `npm test`, `npm run build`, and strict OpenSpec validation for `add-integration-status`, confirming zero unexpected workspace mutations and recording exact commands, results, revision state, and limitations in `verification.md`.

## Workflow follow-up

- Implement follow-up tools (`verification_status`, `project_status`) and native panel views in separate changes.
- Perform plugin packaging, host installation, and reviewed closeout/archive only when separately authorized.
