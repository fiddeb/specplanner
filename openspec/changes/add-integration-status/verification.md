# Verification

## Scope and build identity

- **Branch**: `improve/mcp-tool-contracts`
- **Base HEAD commit**: `70ed98289e1925fc2cee7f8db62a8f123681b19b` (dirty local checkout containing preserved pre-existing panel/board/server edits plus this P0 `integration_status` increment)
- **Runtime**: Node.js `v26.10.0`, Git `2.56.0`, pinned `@fission-ai/openspec@2.0.0`
- **Verification boundary**: Local source type-check, unit/MCP/temporary-Git-fixture tests, local bundle build, and local OpenSpec strict validation only. Plugin packaging, host installation (Codex / Orca), live host integration checks, release archiving, and OpenSpec archive were NOT run and remain separate steps.

## Commands and observed outcomes

| Command | Outcome | Observed result |
| --- | --- | --- |
| `npm run check` | Passed | `tsc --noEmit` exited 0 with strict compiler flags (`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `allowUnreachableCode: false`). |
| `npm test` | Passed | 78/78 tests passed (72 existing + 6 new tests in `test/integration-status.test.ts`), duration ~23.3s. |
| `npm run build` | Passed | Built `dist/server.js`, `dist/orca-worker.js`, `dist/panel.html`, `dist/orca-panel.html` (`Bundled 230 Excalidraw font sources for Orca's offline panel.`). |
| `OPENSPEC_NO_UPDATE_CHECK=1 OPENSPEC_TELEMETRY=0 DO_NOT_TRACK=1 node node_modules/@fission-ai/openspec/bin/openspec.js validate add-integration-status --type change --strict --json --no-interactive` | Passed | `valid: true`, `issues: []`, `passed: 1`, `failed: 0`. |

## Coverage highlights (`test/integration-status.test.ts`)

1. Shared synthetic `acme/demo` / `add-selective-ingestion` / task `"3.2"` scenario over real MCP (`InMemoryTransport` + `createServer`): target `main` `7/8` (`incomplete`), worker branch `8/8` (`complete`) with `differingTaskIds: ["3.2"]`, branch-local reduced-load `verification.md` kept `verification.targetStatus: "unverified"`, unrelated newer `update-website-copy` excluded, `other-owner/demo` isolated, `knownRevision` reuse verified, `change_status` preserved, zero Git mutations.
2. Three-way merge-base behavior: merged ancestor and diverged untouched older copies classified as `behind_target` (not unintegrated work); concurrent edits classified as `diverged_change`; cherry-pick/squash-merge byte-identical OpenSpec files across diverged commits classified as `content_equivalent_diverged` with explicit caveat.
3. Target ref without its own checked-out worktree resolved cleanly by both branch ref and raw commit SHA (`target.checkedOutInWorktrees: []`).
4. Dirty worktrees (including target checkout) report uncommitted `openspec/changes/<id>/` edits in `localUncommitted` separately from `committed`, without exposing non-OpenSpec dirty file paths, and detect untracked `local_only` changes.
5. Detached HEAD, missing/prunable worktree, dirty symlink rejection, custom schema (`status: "unknown"`), unnumbered task diff reporting, and `maxChanges`/`maxTaskDiffs` truncation bounds.
6. Validation and security boundaries: rejects omitted/`null` `workspacePath` (even with fallback workspace), relative paths, non-Git and fake `.git` directories, missing/unsafe `targetRef` syntax (`--all`, `main..HEAD`, `HEAD~1`, `HEAD^{tree}`, shell metacharacters, `.lock`), and local-path/ambiguous `origin` URLs (`project: null`) without leaking credentials.

## Limitations and follow-up work

- SpecPlanner MCP tools were not available in this worker session, so OpenSpec artifacts were authored directly in local files following `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, then validated with the local pinned OpenSpec 2.0.0 CLI.
- Custom OpenSpec schemas (other than `spec-driven`) cannot be evaluated from committed Git trees without checkout; `integration_status` marks them `unknown` and directs callers to inspect the worktree via `change_status`.
- Target verification remains `"unverified"` in P0; persisted target-commit verification assessment (`verification_status`), cross-change rollups (`project_status`), and native panel integration are deferred follow-up work.
- Installed Codex/Orca host validation, `npm run verify:package`, `orca plugin check/test`, and change closeout/archive have not been performed.
