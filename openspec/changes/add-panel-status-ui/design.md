# Design

## Overview

P2 brings the P0 (`integration_status`) and P1 (`verification_status`, `record_verification`, `project_status`) capabilities into the shared React panel rendered in both native Orca and Codex MCP Apps hosts, without weakening repository isolation, bridge allowlists, or semantic distinctions between planning, Git integration, content equivalence, and target-commit verification.

## Decisions

### D1: Shared `["model", "app"]` tool visibility and strict `OrcaBridge` workspace injection

- **Choice**: Set `_meta.ui.visibility` to `["model", "app"]` on `integration_status`, `verification_status`, `record_verification`, and `project_status` in `src/context-tools.ts`, and add those four tool names to `panelTools` in `src/orca-bridge.ts`. Keep `OrcaBridge`'s existing `workspacePath: session.workspacePath` override unchanged so caller-supplied paths cannot redirect requests and personal-board `workspacePath: null` sessions are rejected by the tools' `explicitWorkspacePathInput` (`z.string().min(1)`) contract.
- **Why it meets the requirements**: Both native Orca and MCP Apps panels call the exact same validated core tools through the same boundary. Personal-board sessions never execute Git commands, foreign workspaces cannot be targeted, and non-allowlisted tools (`propose_board`, etc.) remain blocked.
- **Alternatives considered**:
  - Adding separate panel-only wrapper tools or bypassing `explicitWorkspacePathInput` inside `OrcaBridge`. Rejected because duplicating schemas/handlers creates drift between agent and UI behavior and weakens shared boundary validation.
  - Adding a special-case `session.workspacePath === null` branch inside `OrcaBridge` only for those four tools. Rejected because `OrcaBridge` already delegates workspace validation to the shared core tools (consistent with `archive_change`), keeping authorization and input validation in one place.
- **Trade-offs**: Calling one of the four tools on a personal-board session produces a standard schema/tool error rather than a bridge-specific error string; the UI prevents personal-board calls altogether by gating the Status tab on a connected repository workspace.

### D2: Pure browser-safe status view-model module (`src/status-model.ts`) separate from React UI (`src/status-view.tsx`)

- **Choice**: Extract data normalization, four-dimension card projection, worktree/verification detail formatting, omission and uncertainty aggregation, conditional-read query-key matching, and `record_verification` payload validation/normalization into a pure TypeScript module (`src/status-model.ts`) that imports only TypeScript types (`import type`) from server modules and zero Node built-ins.
- **Why it meets the requirements**: `scripts/build.ts` bundles `src/panel.tsx` for `platform: "browser"`; keeping `src/status-model.ts` free of Node imports guarantees clean browser bundling for both MCP Apps and Orca offline panels while enabling thorough deterministic Node unit tests (`test/panel-status.test.ts`) without requiring a browser DOM harness or adding test dependencies.
- **Alternatives considered**:
  - Putting formatting and validation inline inside `src/status-view.tsx`. Rejected because pure state-transition and validation logic would be harder to test directly without adding DOM test dependencies.
  - Importing `validateEvidencePath` / `validateTaskId` at runtime from `src/verification-store.ts`. Rejected because `src/verification-store.ts` imports `node:crypto`, `node:fs/promises`, and `node:path`, which would break the browser bundle.
- **Trade-offs**: Client-side evidence-path and `task_id` validation patterns mirror `src/verification-store.ts`; server-side validation in `src/verification-status.ts` remains authoritative and is always executed.

### D3: Dedicated Status tab in `PlannerShell` with lazy loading and safe Plan handoff

- **Choice**: Add a `"Status"` tab to `PlannerShell` (`src/planner-shell.tsx`) alongside `"Plan"`, `"Board"`, and `"Decisions"` (keeping `"Board"` as the default tab). Pass `active={tab === "Status"}` to `StatusView` so no Git commands run until the user opens **Status**. Wire an optional `onOpenInPlan(changeId)` callback from `StatusView` to `PlannerShell`, which switches to `"Plan"` and forwards a `{ id, nonce }` request prop to `Plan` (`src/plan.tsx`). `Plan` opens that change only when configured and when no unsaved document/comment drafts exist; active drafts are never discarded.
- **Why it meets the requirements**: Preserves zero startup overhead and all pre-existing Board, Plan, DocumentEditor, ArchiveReview, and workspace-selection behavior, while giving users a one-click jump from a discrepant change in Status to its documents in Plan.
- **Alternatives considered**:
  - Embedding status panels inside `Plan` or `ArchiveReview`. Rejected because the task specifies a dedicated **Status** tab in `PlannerShell` and cross-change rollups span worktrees independent of a single document editor.
  - Eagerly fetching `project_status` when the panel mounts. Rejected because it would invoke Git inspection even when the user only wants to draw on the Board or read a document.
- **Trade-offs**: Opening a change that exists only on another worktree (and not in the bound workspace's working tree) surfaces `Plan`'s standard error alert rather than switching worktrees, preserving the read-only Git boundary.

### D4: Query-scoped `knownRevision` reuse and explicit refresh invalidation

- **Choice**: Track the last loaded query signature (`targetRef`, `includeMatched`) and `revision` for `project_status`, and (`targetRef`, `change_id`, `task_id`, `includeMatched`) plus separate revisions for `integration_status` and `verification_status`. When the user clicks **Refresh** with unchanged query parameters, send `knownRevision`; if the tool returns `unchanged: true`, retain the current payload in state and report `"Up to date (unchanged)"`. When query parameters change or immediately after `record_verification` succeeds, omit `knownRevision` so a complete fresh snapshot is loaded.
- **Why it meets the requirements**: Minimizes redundant payload transfer over Orca's chunked 64 KiB bridge and MCP Apps transport without risking stale UI after parameter changes or new verification recordings.
- **Alternatives considered**:
  - Always fetching full payloads without `knownRevision`. Rejected because it ignores the conditional-read contract designed in P0/P1.
  - Caching across different `targetRef` values. Rejected because branch/ref changes must always reflect the newly requested target.
- **Trade-offs**: Small amount of client state (`loadedQueryKey`, `revision`) maintained in `StatusView` using pure helper functions in `src/status-model.ts`.

### D5: Collapsible opt-in `record_verification` form pinned to `target.commit`

- **Choice**: Render **Record target verification** inside a closed-by-default `<details>` element in the selected change's detail panel, visible only when the change is present with a valid `contentDigest` in `target.commit`. Submit `targetRef: detailTargetCommit` (the exact 40/64-char SHA inspected by the user) rather than the mutable branch name (e.g. `"main"`). Allow choosing `outcome`, `scope`, optional `scopeNote`, `summary`, optional `task_id`, optional `notes`, and selecting evidence paths from `candidateEvidence.files` checkboxes plus optional comma/newline-separated relative paths under `openspec/changes/<change_id>/`. Display an explicit notice that this records caller assessment in private local storage and never executes repository code or triggers archive.
- **Why it meets the requirements**: Pinning `target.commit` prevents a TOCTOU race where a branch advances between inspection and submission, ensuring the assessment binds to the exact commit reviewed. Explicit opt-in disclosure prevents accidental verification writes.
- **Alternatives considered**:
  - Passing the editable `targetRef` string (such as `"main"`) to `record_verification`. Rejected because `"main"` could move between read and write, binding the caller's assessment to an uninspected commit.
- **Trade-offs**: If the user intentionally wants to assess a newer commit on `"main"`, they refresh first to inspect the new `target.commit` and then record against it.

## Boundaries and Security

- **Shared core vs host adapters**: `StatusView` communicates exclusively through `PanelClient.callServerTool`, identical for MCP Apps (`bindWorkspace`) and native Orca (`orcaClient` → `OrcaBridge`).
- **Workspace routing & authorization**: `OrcaBridge` injects `session.workspacePath` and rechecks workspace path/local host on every `planner.execute`; MCP Apps injects bound `workspacePath` via `bindWorkspace`. Neither host can query a foreign workspace or bypass `explicitWorkspacePathInput`.
- **Read-only vs explicit write**: Viewing and refreshing status invoke only read-only tools (`project_status`, `integration_status`, `verification_status`). Only explicit submission of the opt-in form invokes `record_verification`, which writes exclusively to SpecPlanner's private data directory outside the Git repository.
- **Embedded iframe scrolling**: `src/panel.css` includes `html[data-embedded="true"] .status-view` in the flex-scroll container rules so both narrow Orca sidebars and MCP Apps iframes scroll smoothly without clipping.
