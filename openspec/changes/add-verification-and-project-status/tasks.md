# Tasks

## 1. Shared repository and Git inspection helpers

- [x] 1.1 Refactor and export shared read-only Git target resolution (`resolveRepositoryTarget`), commit change inspection (retaining regular non-symlink blob paths and candidate evidence lists), safe commit ancestry (`computeAncestrySafe`), and pre-truncation worktree integration collection (`collectIntegrationData`) in `src/integration-status.ts` per [D1](design.md#d1-shared-explicit-workspace-and-git-target-resolution). Verify existing `test/integration-status.test.ts` behavior remains unchanged.

## 2. Target-commit verification storage and MCP tools

- [x] 2.1 Implement repository-scoped private verification assessment storage, `record_verification`, and `verification_status` in `src/verification-status.ts` per [Explicit workspace and target-commit binding in `record_verification`](specs/target-verification-status/spec.md#requirement-explicit-workspace-and-target-commit-binding-in-record_verification), [Validated target-tree evidence and atomic private storage](specs/target-verification-status/spec.md#requirement-validated-target-tree-evidence-and-atomic-private-storage), [Exact target-commit evaluation in `verification_status`](specs/target-verification-status/spec.md#requirement-exact-target-commit-evaluation-in-verification_status), [Non-target assessments, candidate evidence hints, and repository isolation](specs/target-verification-status/spec.md#requirement-non-target-assessments-candidate-evidence-hints-and-repository-isolation), [D2](design.md#d2-repository-scoped-private-verification-storage-keyed-by-canonical-commondir-sha-256), and [D3](design.md#d3-strict-binding-and-evidence-validation-for-record_verification-and-verification_status). Verify via temporary Git fixture tests covering worker reduced-load non-verification of `main`, exact target verified vs partial vs failed/inconclusive, commit/content staleness, targets without worktrees, invalid inputs/evidence/symlinks, `knownRevision` reuse, and zero repository mutations.
- [x] 2.2 Wire optional private verification store loading into `integration_status` (`src/integration-status.ts`) per [Wire exact target-commit verification into `integration_status`](specs/target-verification-status/spec.md#requirement-wire-exact-target-commit-verification-into-integration_status) and [D4](design.md#d4-minimal-backward-compatible-wiring-into-integration_status). Verify exact full target-commit assessments report `targetStatus: "verified"` while partial/failed/other-commit/absent states keep `targetStatus: "unverified"` and all existing `integration_status` tests pass.

## 3. Cross-change `project_status` rollup and MCP registration

- [x] 3.1 Implement `project_status` in `src/project-status.ts` per [Cross-change rollup with four separated dimensions](specs/project-status-rollup/spec.md#requirement-cross-change-rollup-with-four-separated-dimensions), [Bounded discrepancies-first pagination and conditional reuse](specs/project-status-rollup/spec.md#requirement-bounded-discrepancies-first-pagination-and-conditional-reuse), and [D5](design.md#d5-four-dimension-project_status-rollup). Verify four separated dimensions, shared `acme/demo` scenario, isolation of `update-website-copy` and `other-owner/demo`, `includeMatched`, bounds/omissions, and `knownRevision` reuse.
- [x] 3.2 Add shared Zod schemas in `src/tool-schemas.ts` and register `record_verification`, `verification_status`, and `project_status` (plus pass `data` into `integration_status`) in `src/context-tools.ts` per [D1](design.md#d1-shared-explicit-workspace-and-git-target-resolution), keeping `src/orca-bridge.ts`, `src/panel.tsx`, and existing tools untouched. Verify MCP discovery, tool annotations, and explicit `workspacePath` enforcement.

## 4. Documentation and local verification

- [x] 4.1 Update `docs/closeout-and-context.md` with context contract rows, compact response examples, and practical usage guidance for `record_verification`, `verification_status`, and `project_status` per [proposal.md](proposal.md).
- [x] 4.2 Run `npm run check`, `npm test`, `npm run build`, and strict local OpenSpec validation for `add-verification-and-project-status`, confirming zero unexpected workspace mutations and recording exact commands, results, revision state, and limitations in `verification.md`.

## Workflow follow-up

- Implement native Orca panel UI views in P2 follow-up.
- Perform plugin packaging, host installation, and reviewed closeout/archive only when separately authorized.
