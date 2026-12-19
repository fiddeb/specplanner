# Design

## Context

See [proposal.md](proposal.md) for the problem and scope and [spec.md](specs/worktree-integration-status/spec.md) for observable requirements. SpecPlanner is a local TypeScript MCP server and native Orca plugin that delegates model work to the host agent, enforces workspace and authorization boundaries in code, and separates planning checklists from verified acceptance (`docs/planning-contract.md`, `docs/closeout-and-context.md`).

In the shared two-project architecture:
- Git establishes revision membership (commits, ancestry, merge bases, blob hashes).
- SpecPlanner owns OpenSpec requirements, task status, and assessed verification.
- Context Store supplies privacy-filtered historical citations, joined by the host agent via MCP using `project`, `change_id`, `task_id`, and commit SHAs.

## Goals / Non-Goals

**Goals**:
- Deliver P0 read-only `integration_status` across registered Git worktrees of an explicitly selected repository.
- Guarantee zero Git mutations, zero shell interpolation, zero network/credential access, and bounded deterministic responses.
- Preserve all existing MCP tools, schemas, storage formats, and pre-existing checkout edits.

**Non-Goals** (explicit follow-up work):
- `verification_status` and persisted target-commit verification assessments.
- `project_status` cross-change rollups.
- Native Orca panel UI integration (`src/orca-bridge.ts` panel allowlist and panel React views).
- Automatic merging, cherry-picking, rebasing, fetching, or archive invocation.

## Decisions

### D1: Shared MCP registration with explicit required `workspacePath`
Register `integration_status` inside `registerContextTools` (`src/context-tools.ts`), which `createServer` (`src/server.ts`) already invokes. Require `workspacePath: z.string().min(1)` (rejecting omission and `null`, matching `archive_change`'s explicit-workspace boundary so `SPECPLANNER_WORKSPACE` or server cwd can never silently supply a repository) and validate it through the shared `required(workspacePath)` callback (`OpenSpecWorkspace.identity()` and `OpenSpecWorkspace.checkTree()`).

*Alternatives considered*: Allowing optional `workspacePath` fallback to `SPECPLANNER_WORKSPACE`. Rejected because cross-worktree Git queries must always bind to the caller's explicit project context (`AGENTS.md` Workspace routing).

### D2: Read-only Git plumbing via `execFile` with code-execution guards
Invoke `git` solely through `node:child_process.execFile` (never a shell) with fixed arguments, `--no-optional-locks`, `--no-pager`, `-c core.fsmonitor=false`, `-c gc.auto=0`, `-c color.ui=never`, `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=""`, `GIT_SSH_COMMAND=false`, bounded timeouts, and bounded output buffers. Validate `targetRef` before passing it to `git rev-parse --verify --end-of-options <ref>^{commit}`, rejecting leading `-`, whitespace, control characters, range operators (`..`, `...`), revision suffixes (`~`, `^`, `:`, `@{`), wildcards, and `.lock` suffixes. Discover worktrees only via `git worktree list --porcelain -z`, canonicalize paths with `realpath`, verify each accessible worktree's `git rev-parse --git-common-dir` matches the repository's canonical common dir, and read committed OpenSpec trees directly from Git object storage (`git ls-tree -r -l -z` + `git cat-file --batch`) so targets without a checked-out worktree require no temporary checkout.

*Alternatives considered*: Copying each commit into a temporary directory and invoking the OpenSpec CLI per commit and worktree. Rejected because it writes temporary trees, scales poorly across many worktrees/changes, and is unnecessary for read-only committed-tree inspection.

### D3: Three-way merge-base comparison without false certainty
For each accessible worktree commit `S` and pinned target commit `T`, resolve all merge bases via `git merge-base --all <S> <T>`:
- `S === T` -> `same_commit`.
- Exit code 1 (no common ancestor) -> `unrelated`.
- Multiple merge bases -> `mergeBaseAmbiguous: true` (do not claim stale/behind status without certainty).
- Single merge base `B`: `B === S` -> `merged_ancestor`; `B === T` -> `ahead_of_target`; otherwise `diverged`.

Compare committed change content digests `S_digest`, `T_digest`, and `B_digest`:
- If `S_digest === T_digest` and `gitAncestry === "diverged"` (with `S_digest !== B_digest` or `B` unknown/ambiguous), classify as `content_equivalent_diverged` (`hasDiscrepancy: true`) with an explicit note that cherry-pick or squash merge cannot be proven to integrate non-OpenSpec code or commit ancestry.
- If `S_digest !== T_digest` and (`gitAncestry === "merged_ancestor"` or (`gitAncestry === "diverged"` and single `B` with `S_digest === B_digest`)), classify as `behind_target` (`hasDiscrepancy: false` unless dirty locally) so untouched older copies are never reported as new unintegrated work.
- Otherwise classify explicitly as `ahead_of_target`, `removed_ahead_of_target`, `diverged_change`, or `uncertain`.

*Alternatives considered*: Two-way diff (`S` vs `T` only). Rejected because any worktree branched before a target update would falsely report older copies as unintegrated discrepancies.

### D4: Reuse `change_status` semantics and conservative `task_id` extraction
Match OpenSpec 2.0.0's checkbox grammar (all CommonMark list markers, nested indentation, single-token bracket guard excluding Markdown links, only `x`/`X` counted as checked, continuation lines joined onto descriptions, `total === 0` or unreadable tracking files reported as `status: "unknown"`). Evaluate `spec-driven` planning artifacts (`proposal.md`, `specs/**/*.md` unless `skip_specs: true`, `design.md`, `tasks.md`), evidence-candidate pattern `/(?:verif|test|check|review|evidence)/i`, and delta spec pattern `specs/**/spec.md`. Flag custom or malformed `.openspec.yaml` schemas as `unknown` rather than guessing.

Extract structured `task_id` only from unambiguous leading identifiers matching dotted hierarchical IDs (`3.2`, `1.1.2`) or uppercase-prefixed IDs (`T-3`) followed by delimiter or end-of-line, avoiding false IDs from quantities like `"2 retries"`. Keep `checked`/`total` counts across all checkboxes, report duplicate `task_id`s or unnumbered task diffs explicitly (`unidentifiedTaskDiffCount`, `taskComparisonNote`), and keep uncommitted working-tree edits under `openspec/changes/<change_id>/` in a separate `localUncommitted` object without exposing file paths outside `openspec/changes/` or reading private SpecPlanner stores.

*Alternatives considered*: Matching tasks solely by line number or raw description text. Rejected because line numbers shift across edits and callers join SpecPlanner results with Context Store using stable `task_id` strings.

### D5: Separate identity, Git revision, OpenSpec content digest, and verification
Keep `project` (strictly parsed canonical `owner/repo` from `origin` remote URL, else `null`), `repository` (`workspacePath`, `commonDir`, SHA-256 `id`), Git commits (`target.commit`, `sourceCommit`, `mergeBase`), OpenSpec `contentDigest` / `workingTreeContentDigest` (SHA-256 of normalized change files), and MCP conditional-read `revision` in distinct fields. Always report `verification.targetStatus: "unverified"` in P0 with explicit basis explaining that checklists, ancestry, content equivalence, and evidence files from worker or other builds do not prove target acceptance.

### D6: Discrepancies-first bounded responses with conditional reuse
Default to discrepancies-first ordering and omit clean matched changes and clean matched/unchanged worktrees unless `includeMatched: true` or the change is explicitly requested via `change_id`. Enforce explicit bounds (`maxChanges` 1–50 default 20, `maxWorktrees` 1–50 default 20, `maxTaskDiffs` 1–100 default 20, dirty file paths capped at 20 per change) and report every omitted count and non-fatal caveat in `omissions` and `uncertainties`. Support `knownRevision` to return a compact `{ unchanged: true, revision }` response when the pinned repository, target commit, worktree states, and inputs are unchanged.

## Risks / Trade-offs

- **Custom OpenSpec schemas in committed trees** -> Cannot run arbitrary schema resolution without checkout; mitigated by explicitly marking custom-schema changes `unknown` and instructing the caller to inspect the worktree directly with `change_status`.
- **Large blobs or trees in Git history** -> Mitigated by checking entry count (<= 10,000) and blob byte size (<= 1 MB) from `git ls-tree -l` before invoking `git cat-file --batch`, and never reading symlinks (`120000`) or submodules (`160000`).
- **Local remote URL variations** -> Non-standard or local-path remotes cannot unambiguously identify `owner/repo`; mitigated by returning `project: null` instead of guessing from directory names.
- **Worktree state changing concurrently during scan** -> Mitigated by pinning `targetRef` to `target.commit` once at the start and keeping `workingTree` inspection separate from committed snapshots.

## Migration Plan

Additive, read-only MCP tool. Existing MCP tools, panel behavior, and storage files remain compatible without migration. Local verification covers `npm run check`, `npm test`, `npm run build`, and OpenSpec strict validation; packaging, host installation, and release are separate follow-up steps.
