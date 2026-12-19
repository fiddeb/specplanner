# Proposal

## Why

P0 (`add-integration-status`) and P1 (`add-verification-and-project-status`) added `integration_status`, `verification_status`, `record_verification`, and `project_status` as MCP tools, but they were restricted to model-only visibility (`_meta.ui.visibility: ["model"]`) and excluded from the native Orca bridge allowlist (`panelTools` in `src/orca-bridge.ts`). As a result, neither the native Orca sidebar panel nor the Codex MCP Apps panel could display cross-worktree Git integration discrepancies, target-commit verification assessments, or four-dimension project rollups, nor let the user explicitly record a commit-bound verification assessment from the panel UI.

Without a dedicated panel UI backed by these four tools, users inspecting active OpenSpec changes in Orca or MCP Apps must rely solely on chat output and risk confusing branch-local task checkboxes or reduced-load worker approvals with full verified acceptance on the target commit.

## What Changes

- Update `_meta.ui.visibility` on `integration_status`, `verification_status`, `record_verification`, and `project_status` in `src/context-tools.ts` from `["model"]` to `["model", "app"]` so both native Orca panels and MCP Apps panels can invoke them.
- Add `"integration_status"`, `"verification_status"`, `"record_verification"`, and `"project_status"` to `panelTools` in `src/orca-bridge.ts` while preserving strict `session.workspacePath` injection, clean rejection of personal-board (`workspacePath: null`) calls by these Git-repository tools, and continued rejection of non-allowlisted tools, foreign workspaces, and oversized transfers.
- Add a pure TypeScript status view-model module (`src/status-model.ts`) and shared React view (`src/status-view.tsx`) wired into `PlannerShell` (`src/planner-shell.tsx`) as a dedicated **Status** tab alongside existing **Plan**, **Board**, and **Decisions** tabs, styled in `src/panel.css`.
- In personal-board (`workspacePath === null`) or preview/unconnected mode, render a clear non-error message stating that cross-worktree Git integration and target verification status require a connected local Git repository.
- In a connected repository workspace, expose a `targetRef` input (default `"main"`), **Refresh** action reusing `knownRevision` cleanly when query state is unchanged, and `includeMatched` toggle; render discrepancies-first `project_status` summary counts and per-change entries keeping all four dimensions visually and semantically distinct (target planning and tasks, cross-worktree Git integration, content equivalence, and target verification); load per-change `integration_status` and `verification_status` details on selection (separating exact target-commit assessments from `otherCommitAssessments` and unassessed candidate evidence hints); explicitly render omissions and uncertainties; provide an optional **Open in Plan** handoff; and provide a collapsible, opt-in **Record target verification** form bound to the pinned `target.commit` that refreshes status cleanly after recording.
- Update `docs/panel-guide.md` and `docs/closeout-and-context.md` to document the **Status** tab, the four separated dimensions, explicit panel verification recording, and updated tool visibility.
- Add automated tests (`test/panel-status.test.ts`) covering Orca bridge allowlist and boundary enforcement, MCP tool visibility metadata, and pure status view-model logic including the shared `acme/demo` (`add-selective-ingestion`, task `"3.2"`) synthetic scenario.

### Scope Exclusions

- Existing `openspec/changes/add-integration-status/` and `openspec/changes/add-verification-and-project-status/` proposals remain untouched.
- Existing **Board**, **Plan**, `DocumentEditor`, `ArchiveReview`, and workspace-selection behavior remain preserved.
- SpecPlanner never executes repository code, runs tests, fetches remotes, checks out branches, embeds a model runtime, manages credentials, or triggers archive from the **Status** tab or verification recording.
- Package installation, plugin release packaging, CI edits, Git commits, and archiving this change are excluded from this increment.

## Capabilities

### New Capabilities

- `panel-status-ui`: Panel tool visibility and Orca bridge allowlist for integration, verification, and project status tools, plus the shared native Orca and MCP Apps **Status** tab view model, four-dimension presentation, per-change inspection, omission/uncertainty rendering, and opt-in commit-bound verification recording.

### Modified Capabilities

None. Existing `planning-integration` baseline requirements and active P0/P1 proposals remain preserved; this change extends panel tool visibility, Orca bridge allowlisting, and shared panel UI views.

## Impact

- **Codex / MCP Apps host**: Updates `_meta.ui.visibility` to `["model", "app"]` for `integration_status`, `verification_status`, `record_verification`, and `project_status` in `src/context-tools.ts`, and adds the shared **Status** tab to `PlannerShell`.
- **Native Orca plugin**: Adds those four tool names to `panelTools` in `src/orca-bridge.ts` without weakening `session.workspacePath` injection or transfer/host boundaries, and renders the same shared **Status** tab in the offline Orca sidebar panel bundle.
- **Storage and compatibility**: No new storage formats, no repository Git mutations, and no new package dependencies. Reuses the existing private verification store and read-only Git inspection backend.
- **Note on authoring environment**: SpecPlanner MCP tools were unavailable in this worker environment, so these OpenSpec artifacts were authored directly against `openspec/config.yaml`, `docs/planning-contract.md`, and `src/writing-policy.ts`, and validated locally with the pinned OpenSpec 2.0.0 CLI.
