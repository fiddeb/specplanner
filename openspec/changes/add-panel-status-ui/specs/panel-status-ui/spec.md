# Panel status UI

## Purpose

Expose cross-worktree Git integration, target-commit verification, explicit caller verification recording, and four-dimension project status rollups in both the native Orca panel and the Codex MCP Apps panel while preserving workspace boundaries, revision reuse, and semantic separation between planning, Git integration, content equivalence, and target acceptance.

## ADDED Requirements

### Requirement: Panel tool visibility and Orca bridge allowlist
`integration_status`, `verification_status`, `record_verification`, and `project_status` SHALL publish `_meta.ui.visibility: ["model", "app"]` in `src/context-tools.ts`. `OrcaBridge` (`src/orca-bridge.ts`) SHALL allowlist those four tools in `panelTools` and inject `session.workspacePath` on every call. Personal-board (`null`) calls SHALL be rejected by the tools, and non-allowlisted tools, foreign workspaces, and oversized transfers SHALL remain rejected.

#### Scenario: Native Orca panel bound to a repository calls all four status and verification tools
- **WHEN** an Orca panel is connected to a local Git repository and calls `project_status`, `integration_status`, `verification_status`, and `record_verification` through `OrcaBridge`, even if caller arguments pass a foreign `workspacePath`
- **THEN** `OrcaBridge` allows each call, overwrites `workspacePath` with `session.workspacePath`, and returns bounded results strictly scoped to the bound repository

#### Scenario: Personal-board Orca session rejects Git-repository status tools cleanly
- **WHEN** an Orca panel connected in personal-board mode (`workspacePath: null`) calls `project_status`, `integration_status`, `verification_status`, or `record_verification`
- **THEN** `OrcaBridge` injects `workspacePath: null` and the call fails cleanly without executing Git commands or accessing any repository

#### Scenario: Non-allowlisted tools and MCP discovery metadata preserve boundaries
- **WHEN** an MCP client lists tools and an Orca panel attempts to call a non-allowlisted tool such as `propose_board`
- **THEN** MCP tool metadata reports `_meta.ui.visibility: ["model", "app"]` for `integration_status`, `verification_status`, `record_verification`, and `project_status`, and `OrcaBridge` rejects `propose_board` with `"This tool is not available to the Orca panel."`

### Requirement: Dedicated Status tab with non-error personal and preview gating
`PlannerShell` (`src/planner-shell.tsx`) SHALL provide a **Status** tab alongside **Plan**, **Board**, and **Decisions** without altering existing **Board**, **Plan**, `DocumentEditor`, `ArchiveReview`, or workspace-selection behavior. In personal-board (`workspacePath === null`) or preview/unconnected mode, the **Status** tab SHALL display a non-error notice explaining that cross-worktree Git integration and verification require a connected local Git repository, without calling status tools.

#### Scenario: Personal-board or preview mode shows non-error repository requirement
- **WHEN** the user opens the **Status** tab in personal-board mode (`workspacePath: null`) or standalone preview mode
- **THEN** the view displays a non-error explanation that cross-worktree Git integration and target verification require a connected local Git repository and issues zero calls to `project_status`, `integration_status`, `verification_status`, or `record_verification`

### Requirement: Four-dimension discrepancies-first project status view
In a connected repository workspace, the **Status** tab SHALL provide a `targetRef` input (default `"main"`), a **Refresh** action reusing `knownRevision` when query parameters are unchanged, and an `includeMatched` toggle. It SHALL render discrepancies-first `project_status` counts and changes keeping four dimensions distinct—target planning/tasks, cross-worktree Git integration, content equivalence, and target verification—never collapsing them into one `"done"` badge.

#### Scenario: Synthetic `acme/demo` discrepancy keeps all four dimensions distinct
- **WHEN** `project_status` renders `acme/demo` change `add-selective-ingestion` against `main` (`7/8` tasks checked, task `"3.2"` open) with a worker branch at `8/8` and a `partial` (`reduced_load`) assessment on the worker commit
- **THEN** the view model and UI display target tasks (`7/8 incomplete`), Git integration (`ahead_of_target`, `task_mismatch`, differing task `"3.2"`, 1 unintegrated worktree), content equivalence (`1 different`), and target verification (`unverified`, `fullAcceptanceMet: false`, 1 other-commit assessment) in four separate sections and never present `main` as verified or done

#### Scenario: Refresh reuses `knownRevision` without dropping rendered state
- **WHEN** the user clicks **Refresh** without changing `targetRef` or `includeMatched` and the server returns `unchanged: true`
- **THEN** the view retains the previously rendered `project_status` summary and change list and reports that status is up to date

### Requirement: Per-change integration, verification, omissions, and Plan handoff
Selecting a change SHALL load `integration_status` (per-worktree branch, commit, ancestry, content equivalence, differing task IDs, local uncommitted changes) and `verification_status` (exact target-commit assessments separated from `otherCommitAssessments` with commit SHA, ancestry, and caveat, plus unassessed candidate evidence hints). All non-zero `omissions`, worktree caveats, and `uncertainties` SHALL be rendered explicitly, with an optional **Open in Plan** action.

#### Scenario: Per-change inspection isolates non-target assessments and renders omissions
- **WHEN** the user selects `add-selective-ingestion` in `acme/demo` where a worker branch has a reduced-load assessment on a non-target commit and `project_status` or detail responses contain non-zero `omissions` or `uncertainties`
- **THEN** the detail view shows the worker assessment exclusively under other-commit assessments with its commit SHA, ancestry, and caveat, lists candidate evidence as unassessed hints, renders all omission counts and uncertainties explicitly, and allows jumping to **Plan** when no unsaved Plan drafts block navigation

### Requirement: Explicit opt-in target verification recording in the panel
For a selected change present in `target.commit`, the **Status** tab SHALL provide a collapsible, closed-by-default **Record target verification** form bound to `target.commit`, `change_id`, and optional `task_id`. Users SHALL choose `outcome`, `scope`, optional `scopeNote`, `summary`, optional `notes`, and validated target `evidencePaths`, with an explicit notice that recording stores caller assessment and never runs code or triggers archive. Status SHALL refresh cleanly after recording.

#### Scenario: Opt-in verification recording pins `target.commit` and refreshes status
- **WHEN** the user expands **Record target verification**, enters a valid summary, chooses `outcome: "verified"` and `scope: "full"`, selects validated target evidence path `verification.md`, and submits
- **THEN** the client validates and normalizes the payload using the exact pinned `target.commit` SHA as `targetRef`, invokes `record_verification`, displays the recorded effective status and any returned uncertainties, and refreshes `project_status`, `integration_status`, and `verification_status` without reusing the pre-record `knownRevision`

#### Scenario: Invalid verification input is rejected before calling the tool
- **WHEN** the user submits an empty summary, `outcome: "verified"` with no evidence paths, an invalid `task_id`, or a traversal/prefixed evidence path such as `../secret` or `openspec/changes/x/verification.md`
- **THEN** client-side validation rejects the submission with a clear error message and does not invoke `record_verification`
