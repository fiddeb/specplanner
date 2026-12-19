# Local Verification Record

## Scope and Revision State

- **Change**: `add-verification-and-project-status` (SpecPlanner P1: `record_verification`, `verification_status`, `project_status`, and exact target-commit verification wiring in `integration_status`)
- **Branch**: `improve/mcp-tool-contracts`
- **Base commit (`HEAD`)**: `70ed98289e1925fc2cee7f8db62a8f123681b19b` (dirty local working tree containing preserved pre-existing tracked/untracked edits, P0 `add-integration-status`, and P1 changes; no Git commits, staging, resets, or archive operations were performed)
- **Environment**: Local macOS checkout using pinned `@fission-ai/openspec` `2.0.0` and local Node.js toolchain

## Commands and Observed Results

1. `npm run check` (`tsc --noEmit`)
   - **Result**: Passed (exit code `0`, zero errors).
2. `npm test` (`tsx --test test/*.test.ts`)
   - **Result**: Passed (`81` tests, `81` passed, `0` failed, exit code `0`).
   - Covers all 3 new temporary Git-fixture tests in `test/verification-and-project-status.test.ts` (shared `acme/demo` / `add-selective-ingestion` / task `"3.2"` MCP scenario, isolation of `update-website-copy` and `other-owner/demo`, exact target-commit `verified` vs `partial` vs `failed` vs `inconclusive` vs task-scoped assessments, `integration_status` wiring, staleness on commit advance / OpenSpec content edit / digest mismatch, diverged commit ancestry, target without checked-out worktree, `project_status` four-dimension rollup + `includeMatched` + bounds/omissions + `knownRevision`, invalid workspace/ref/evidence/symlink rejection, zero repository mutations), all 6 existing `test/integration-status.test.ts` tests, and all 72 existing SpecPlanner core/MCP/Orca-contract tests.
3. `npm run build` (`tsx scripts/build.ts`)
   - **Result**: Passed (exit code `0`; bundled `dist/server.js`, `dist/orca-worker.js`, `dist/panel.html`, `dist/orca-panel.html`, and 230 Excalidraw font sources).
4. `node ./node_modules/@fission-ai/openspec/bin/openspec.js validate add-verification-and-project-status --type change --strict --json --no-interactive`
   - **Result**: Passed (`valid: true`, `issues: []`, exit code `0`).
5. `node ./node_modules/@fission-ai/openspec/bin/openspec.js validate add-integration-status --type change --strict --json --no-interactive`
   - **Result**: Passed (`valid: true`, `issues: []`, exit code `0`; confirms P0 OpenSpec proposal was preserved intact).

## Limitations and Separation of Stages

- **Authoring environment**: SpecPlanner MCP tools were unavailable in this worker environment, so OpenSpec artifacts were authored directly against `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, and validated strictly with the local pinned OpenSpec 2.0.0 CLI.
- **Local implementation vs. host installation / release**: These checks establish local TypeScript compilation, local protocol/in-memory MCP and Git-fixture tests, local bundle build, and local OpenSpec schema validation only. They do NOT establish plugin packaging (`verify:package`), release archiving (`release:archive`), installed Codex/Orca host integration, native Orca panel UI (deferred to P2), CI execution, or reviewed OpenSpec closeout/archive.
- **Authority boundary**: SpecPlanner records caller-supplied verification assessments in private local storage and never executes repository code or independently proves checks.
