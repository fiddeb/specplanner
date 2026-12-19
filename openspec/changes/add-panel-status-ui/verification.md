# Verification Record: `add-panel-status-ui`

## Scope and Revision State

- **Repository**: `/Users/fidde/Documents/src/github/fiddeb/specplanner`
- **Branch**: `improve/mcp-tool-contracts`
- **Base commit (`HEAD`)**: `70ed98289e1925fc2cee7f8db62a8f123681b19b` (dirty local working tree containing pre-existing panel/board/document-editor/workspace-selection/server edits, P0 `add-integration-status`, P1 `add-verification-and-project-status`, and P2 `add-panel-status-ui`)
- **Authoring note**: SpecPlanner MCP tools were unavailable in this worker environment; OpenSpec artifacts were authored directly against `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, and validated strictly with the local pinned OpenSpec 2.0.0 CLI.

## Local Checks Executed

| Check | Command | Observed Result |
| --- | --- | --- |
| Type check | `npm run check` (`tsc --noEmit`) | Passed (exit code `0`) |
| Automated tests | `npm test` (`tsx --test test/*.test.ts`) | Passed (`84/84` passed, `0` failed, including all 81 pre-existing tests and 3 new tests in `test/panel-status.test.ts`) |
| Local build | `npm run build` (`tsx scripts/build.ts`) | Passed (exit code `0`; built `dist/server.js`, `dist/orca-worker.js`, `dist/panel.js`, `dist/panel.html`, `dist/orca-panel.js`, `dist/orca-panel.html`, and bundled 230 Excalidraw font sources) |
| Strict OpenSpec validation | `./node_modules/.bin/openspec validate --all --strict --json` | Passed (`4/4` items valid, `0` failed, `0` issues: `add-integration-status`, `add-panel-status-ui`, `add-verification-and-project-status`, `planning-integration`) |

## Automated Test Coverage Added (`test/panel-status.test.ts`)

1. **MCP tool registration metadata**: Confirms `integration_status`, `verification_status`, `record_verification`, and `project_status` publish `_meta.ui.visibility: ["model", "app"]`, while `propose_board` remains `["model"]`.
2. **Native Orca bridge allowlist and workspace boundaries**: Runs `activate(worker)` + `orcaClient` against temporary Git repositories (`acme/demo` with worker worktree + `other-owner/demo`), verifying all four status/verification tools succeed with `session.workspacePath` overriding caller-supplied foreign `workspacePath`, worker reduced-load assessment does not verify `main`, pinned `main` full assessment verifies `main`, personal-board (`workspacePath: null`) calls are rejected cleanly on all four tools, `propose_board` remains blocked, and workspace path changes remain rejected.
3. **Pure status view model (`src/status-model.ts`)**: Verifies `statusPanelMode` gating (`connected`, `personal`, `unconnected`), discrepancies-first four-dimension separation for `acme/demo` (`add-selective-ingestion` task `"3.2"`, unrelated `update-website-copy`), strict isolation of `otherCommitAssessments` from target acceptance, explicit rendering of `omissions`, worktree caveats, and deduplicated `uncertainties`, conditional-read `knownRevision` merges (`unchanged: true`), and `record_verification` payload normalization/validation.

## Separate Verification Boundaries and Remaining Limitations

- **Local implementation vs. package/release/host validation**: The checks above verify local TypeScript compilation, local Node/MCP/OrcaBridge protocol tests, pure status view-model unit tests, local esbuild bundling, and strict OpenSpec schema validation.
- **Not executed in this increment (out of scope)**: `npm run verify:package`, `npm run release:archive`, `orca plugin install`, live native Orca sidebar panel rendering/interaction, live Codex MCP Apps conversation-panel rendering/interaction, Git staging/commits, CI runs, and OpenSpec archive.
- **DOM/browser runtime testing**: `src/status-view.tsx` is type-checked and browser-bundled via esbuild, and its logic is unit-tested through `src/status-model.ts`; interactive browser DOM rendering in an installed Orca or MCP Apps host remains to be validated separately during host verification.
