# Change closeout and bounded context

The pinned official OpenSpec 2.0.0 CLI applies specification deltas and archives changes. SpecPlanner adds explicit review, bounded reads and observed outcomes. It exposes neither arbitrary commands nor validation-bypass flags. See [README](../README.md) for installation and the [panel guide](panel-guide.md) for user actions.

## State and authority

| State | Evidence | What it does not establish |
| --- | --- | --- |
| Planning artifacts complete | Official schema output files exist | Document correctness or completed implementation |
| Implementation tasks complete | Official apply JSON reports all tracked checkboxes checked, including nested and description-free tasks | Tests ran or requirements were implemented |
| Implementation verified | Explicit caller assessment identifies saved evidence at the reviewed revision | SpecPlanner independently executed or proved those checks |
| Archived | Actual specs and complete archived change match the reviewed fingerprints | Later external edits preserve that state |

Missing tasks and verification are **unknown**. Candidate evidence filenames are discovery hints. Unknown tasks require explicit acknowledgement; incomplete tasks block application until finished or explicitly revised. Validation and checked tasks never invoke archive automatically.

Every archive call requires an absolute `workspacePath` from trusted current-project context. Archive does not accept the environment default. Other tools retain explicit workspace routing, legacy environment fallback and personal-storage behavior. Tool visibility remains host metadata rather than server authentication; normal filesystem access controls still apply.

## Review and archive

1. Orient with `workspace_info` and `list_changes`, then select a change using `change_status` and the `read_change` manifest. Read relevant original documents and exact review comments. Use `read_change_file` for metadata/text evidence and `read_project_document` for current specs or archived documents. The agent runs implementation checks through its authorized development tools; SpecPlanner does not execute arbitrary test commands.
2. Call `archive_change` with `action: "preview"`, `workspacePath` and `id`. Supply `dependsOn` after reviewing proposal/design dependencies. These are caller declarations: dependencies in prose are not extracted by guessing. Omission is reported as unknown; an explicit empty list is a reviewed declaration, not automatic proof that dependencies do not exist.
3. Preview hashes the complete regular-file OpenSpec tree and workspace review comments. It copies the tree into a temporary repository, verifies the copy and source fingerprints, and runs `openspec archive <id> --json --yes` there using the pinned CLI. The real repository is unchanged. The simulation exercises actual delta validation, requirement merging, scenario-loss checks, capability retirement and archive naming. No `--skip-specs` or `--no-validate` option is exposed.
4. Inspect blockers, remaining tasks, saved evidence, delta paths, affected main specs and destination. The `inspect` action provides paginated `files`, `tasks`, `evidence`, `deltaSpecs`, `planningArtifacts`, `overlaps`, `blockers`, `specs` and `diagnostics`. `read` with the spec path and `version: "before"` or `"after"` returns exact current/proposed text. `read` path `$diagnostics` provides bounded complete CLI diagnostics. Original change inputs remain accessible through document/file tools.
5. Any other active change affecting the same capability path is conservatively reported as an overlap, even for disjoint requirements. Supply an `overlapOrder` containing this change and every overlapping active change exactly once. Only the first may proceed. Review all affected originals before choosing the order. Archive predecessors, reconcile remaining deltas against current main specs, and preview again. Declared dependencies must have archive evidence and no longer be active; absent or active dependencies block application. Filenames, dates and task completion do not determine semantic precedence. CLI conflicts remain blocked instead of being resolved through silent replacement.
6. Explicitly call `action: "apply"` with `token`, `dependenciesReviewed: true`, `specDiffsReviewed: true`, and `verification: { summary, evidencePaths }`. Evidence paths must identify saved files in the selected change. The assessment records actual implementation verification performed by the caller. Review confirmations refer to exact dependency context and both sides of every spec change, including potentially newer main-spec wording. Unknown tasks also require `unknownTasksAcknowledged: true`.
7. Under the shared write lock, application rechecks source/comment fingerprints, date and destination, then invokes the same official CLI in the selected real repository. Success requires the proposed spec fingerprints, all original change-file fingerprints at the archive destination, and absence of the active change. No other action invokes this step.

The CLI's local `YYYY-MM-DD-<id>` convention is retained. Already date-prefixed names are not prefixed again. Archive-name validation allows the prefix added to a 100-character active ID. Existing destinations, including empty directories, are never replaced. All original change files are retained, including `.openspec.yaml`, verification artifacts, other formats and binary evidence. Metadata warnings remain available in diagnostics.

The panel exposes the same preview/review/apply sequence. It loads requested review pages and both sides of each proposed spec before enabling review confirmation. Document/comment drafts prevent preview and application. Archive requests lock document editing and change navigation until completion. The parent keeps the success receipt visible after the active change disappears.

## Concurrency, preservation and recovery

Document saves, comment publication and archive share `openspec/.specplanner-write-lock` across processes. Contending writes fail visibly, retaining UI drafts. Comment paths are resolved after lock acquisition, preventing publication during an archive. A crash can leave the lock behind; remove it only after confirming that no writer is active.

Previews and operation receipts live outside repositories in `workspace-<canonical-path-hash>/archive-previews/`. They persist reviewed manifests, exact proposed specs, CLI diagnostics and verification assessments across MCP server instances. Do not commit this local planning data. This release does not automatically clean up previews or provide a receipt browser. A changed local date requires a new preview before application.

Repeat calls with the same token and unchanged archived files and review identity are idempotent. An operation interrupted after CLI completion can be recognized from exact source/destination/spec fingerprints and the original change identity. A copy/remove archive interrupted before saving its identity binding requires manual reconciliation; matching bytes alone do not establish ownership. A token whose operation ran but no longer matches is not blindly replayed.

Results distinguish `archived`, `partial` and `failed`. `changed` and `remaining` are pages; continue through `inspect` sections `changes` and `remaining`. `$diagnostics` contains the command result/error. `result` returns the receipt plus a fresh observation of source presence, archived-file fingerprints, changed files and pending specs. Fresh continuation sections are `observedChanges` and `pendingSpecs`. Inspection failures explicitly mark the mutation set unknown. Reconcile partial changes against actual files and the preview before creating a new preview; do not blindly reapply uncertain deltas.

External editors do not honor the lock. Before/after fingerprints and the CLI's checks detect ordinary concurrent edits; changed evidence during the CLI yields a partial outcome while preserving its actual archived bytes. Node does not provide a repository-wide atomic compare-and-swap or an OS sandbox against malicious concurrent path swaps. Filesystem/process failures can require manual reconciliation. Results report observed state rather than promising an atomic multi-file transaction.

If final receipt storage fails after the CLI ran, the response still reports observed file changes with `receiptSaved: false` and recovery instructions. An intent-storage failure occurs before CLI execution and explicitly reports that no repository files were changed.

Original review text, language, quotes, UTF-16 offsets, revisions and snapshots remain in workspace-scoped storage. `read_document` accepts the original `id` plus `archiveName`. The project reader uses successful receipts to show archived comments automatically. For external archives without receipts, original review identity is reported as unknown; callers can supply the original ID explicitly through `read_document`.

## Context contracts

MCP discovery describes each input parameter's meaning, origin and continuation rules. Document readers publish output schemas for `structuredContent.result`; board and connection tools with output schemas return their data directly unless the schema declares a `result` wrapper. These schemas validate successful MCP responses. The descriptions identify tool-selection boundaries, panel-only operations and conflict recovery without granting additional permissions.

| Tool | Default | Explicit detail |
| --- | --- | --- |
| `workspace_info` | Identity and counts; inventories omitted | Listing tools; `knownRevision` checks this summary, not document bodies |
| `list_changes` | 20 sorted IDs | Cursor and limit up to 100 |
| `list_project_documents` | 20 project guidance entries | `specification`, `archive` or `all` category; cursor/limit |
| `read_change` | `documents` manifest page and review count; no bodies | Follow its page, then fetch relevant files |
| `change_status` | Separate planning/tasks/verification state and review counts | `knownRevision`; evidence/delta section pages; archive preview for remaining task text |
| `integration_status` | Discrepancies-first cross-worktree active-change comparison against pinned `targetRef` | `change_id`, `includeMatched`, `maxChanges`/`maxWorktrees`/`maxTaskDiffs`, `knownRevision` |
| `record_verification` | Persist caller verification assessment bound to pinned `target.commit`, `change_id`, optional `task_id`, and OpenSpec digest in private storage | `outcome`, `scope`, `scopeNote`, `summary`, validated `evidencePaths`, optional `checks`/`notes` |
| `verification_status` | Read-only target-commit verification evaluation for pinned `targetRef`, `change_id`, and optional `task_id` | Separates exact target assessments, `otherCommitAssessments` with Git ancestry/caveats, unassessed `candidateEvidence`, `maxOtherAssessments`, `knownRevision` |
| `project_status` | Discrepancies-first cross-change rollup separating target checklists, Git integration, content equivalence, and target verification | `includeMatched`, `maxChanges`/`maxWorktrees`/`maxTaskDiffs`, `knownRevision` |
| `read_change_file` | Exact text slice, default 12,000 UTF-16 units | `nextOffset`, `expectedRevision`, `knownRevision` |
| `read_document` | Exact Markdown slice and original comments page | Independent text/comment continuation and revisions |
| `read_project_document` | Exact library text slice | Text and available archived-review continuation |
| `planning_instructions` | Shared writing policy without a change; official artifact or apply/archive guidance when both `id` and `artifact` are supplied | `knownRevision` for the whole result; `knownContextRevision` and `knownWritingPolicyRevision` for unchanged context/policy across phases |
| `archive_change` | Explicit preview summary | Inspect/read/apply/result; no automatic application |
| `read_board` | Complete saved scene and numeric revision | Historical `revision`; scoped `cacheRevision` reused as `knownRevision` |
| `propose_board` | Receipt: ID, base revision, summary, element count | Original scene retained; fetch through `read_board_proposal` |
| `list_board_proposals` | Page of 20 proposal summaries | Cursor/limit up to 100; no scene bodies |
| `read_board_proposal` | Complete selected proposal | Explicit proposal ID and workspace |

Lists include `total`, `hasMore` and `nextCursor`. Cursors bind workspace, query/section, complete listing revision and position. Foreign or changed listings require a restart, never silent skipping. Archive `affectedSpecs` continues through section `specs`; other preview sections use their matching name. Text includes `total`, `offset`, `hasMore` and `nextOffset`; slices after offset zero require `expectedRevision`. UTF-16 units match editor/comment offsets and preserve Unicode when concatenated, including a split surrogate pair. Maximum text slices are 64,000 units. Files above 1 MB and binary evidence require repository file tools. Inspection rejects trees above 10,000 entries or 64 MB instead of returning an incomplete manifest. Symlinks and non-regular entries are rejected.

Document writes require the saved SHA-256 content revision and `expectedIdentity` from the read result. Text/comment continuations should also send `expectedIdentity`, rejecting a replaced change even when the bytes are identical. Comment text and quote fields are complete up to 512 UTF-16 units each; longer fields have `textPage` or `quotePage` continuations. Retrieve the original through the same read tool using `commentId`, `commentField`, `offset` and that field's `expectedRevision`. The UI reconstructs every field before displaying it; storage never truncates comments or quotes.

The panel reuses `knownCommentsRevision` on later text slices; only explicit comment continuations fetch the remaining original comments. Conditional document reads send both `knownRevision` and workspace/document-bound `knownCommentsRevision`. Unchanged content with new comments omits only the content. If both match, the response is compact and marked unchanged. A foreign project's revision cannot suppress a document. Comments have a separate cursor that rejects concurrent changes. Status revisions include review fingerprints. No document cache is used: filesystem reads detect panel changes, direct agent edits and other processes.

Board `cacheRevision` includes workspace identity and board bytes, independently of the numeric saved revision. Instruction revisions include the workspace, selected artifact or operation, and policy. Matching `knownContextRevision` or `knownWritingPolicyRevision` omits only that unchanged content; official templates, rules and operation guidance remain present. Reuse any known revision only while its complete earlier content remains available to the caller; after context loss, fetch it again.

Structured content is the data contract; full payloads are no longer serialized a second time in text blocks. Clients must expose MCP `structuredContent` to agents/panels. SDK and packaged stdio tests cover this contract; text-only legacy consumers require adaptation. The panel explicitly assembles only requested document/review pages instead of sending its entire library to the model.

## Worktree integration status

`integration_status` is a read-only MCP tool for comparing active OpenSpec changes across a repository's registered Git worktrees against a pinned target ref or commit SHA. It requires an explicit absolute `workspacePath` (personal storage and environment defaults are rejected) and a validated single `targetRef` (branch, ref, or commit SHA, including a target without its own checked-out worktree). It never fetches, checks out, writes repository files, executes repository hooks (`core.hooksPath=/dev/null`), fsmonitor, or submodule status scans (`--ignore-submodules=all`), or reads private board/review session data; repository-local Git clean/smudge filters remain part of the local Git trust boundary. When private target-commit verification assessments exist for the repository, it reflects an exact full-scope `"verified"` assessment for `target.commit` while keeping `targetStatus: "unverified"` in all other cases.

### Practical usage

1. **Orient across worktrees**: Call `integration_status` with `{ workspacePath, targetRef: "main" }` (or a pinned commit SHA). By default, clean matched changes and worktrees are omitted and counted in `omissions` so discrepancies appear first.
2. **Focus on one change**: Supply `change_id` (for example `"add-selective-ingestion"`) to inspect one change even when matched, without unrelated changes from other branches appearing in `changes`.
3. **Interpret the four dimensions separately**:
   - **Git ancestry** (`gitAncestry`, `sourceCommit`, `targetCommit`, `mergeBase`): Uses `git merge-base --all` so untouched older copies classify as `behind_target` rather than unintegrated work. Diverged commits with identical OpenSpec bytes report `content_equivalent_diverged` rather than claiming a cherry-pick or squash merge integrated the commit or code.
   - **Content equivalence** (`contentEquivalence`, `contentDigest`): SHA-256 of OpenSpec change files, distinct from Git commit SHAs and repository identity.
   - **Planning and task checklists** (`committed.planning`, `committed.tasks`, `differingTaskIds`, `differingTasks`): Reuses `change_status` semantics and reports unnumbered or duplicate task IDs explicitly. Local uncommitted edits under `openspec/changes/<change_id>/` appear strictly inside `localUncommitted` without exposing non-OpenSpec dirty file paths.
   - **Verification** (`verification.targetStatus`): Reports `"verified"` only when an exact full-scope change-level caller assessment matches `(repositoryId, target.commit, change_id, contentDigest)` with `outcome: "verified"`; otherwise remains `"unverified"`. Checked tasks, partial/failed assessments, and candidate evidence files from worker branches or other builds never establish target acceptance.
4. **Join externally**: Host agents can join `project` (`owner/repo` when unambiguously parsed from `origin`, else `null`), `change_id`, `task_id`, and pinned commit SHAs with external citations (such as Context Store) and follow up with `change_status` or `read_document` on a selected worktree. Reuse `revision` as `knownRevision` only while the prior response remains in context.

### Compact response example

Example call: `integration_status({ workspacePath: "/path/to/acme-demo", targetRef: "main", change_id: "add-selective-ingestion" })` where `main` has 7/8 tasks checked (task `"3.2"` open) and a worker worktree has 8/8 tasks checked plus a branch-local `verification.md`:

```json
{
  "project": "acme/demo",
  "repository": {
    "workspacePath": "/path/to/acme-demo",
    "commonDir": "/path/to/acme-demo/.git",
    "id": "<sha256-of-commonDir>"
  },
  "target": {
    "ref": "main",
    "fullRef": "refs/heads/main",
    "commit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
    "checkedOutInWorktrees": ["/path/to/acme-demo"]
  },
  "summary": {
    "worktreesTotal": 2,
    "worktreesAccessible": 2,
    "worktreesInaccessible": 0,
    "worktreesDirty": 0,
    "worktreesDetached": 0,
    "activeChangesTotal": 1,
    "changesWithDiscrepancies": 1,
    "changesMatched": 0,
    "behindTargetWorktreeEntries": 0
  },
  "worktrees": [
    {
      "worktreePath": "/path/to/acme-demo",
      "branch": "refs/heads/main",
      "headCommit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
      "detached": false,
      "bare": false,
      "locked": false,
      "prunable": false,
      "unborn": false,
      "accessible": true,
      "worktreeDirty": false,
      "gitAncestry": "same_commit",
      "mergeBase": "17ed2982cf1adff9261757ff4317e4debfecf6de",
      "mergeBaseAmbiguous": false
    },
    {
      "worktreePath": "/path/to/acme-demo-worker",
      "branch": "refs/heads/feat/selective-ingestion",
      "headCommit": "52551edc86578b6f8ae0ccf453cf1c48eb3df5d0",
      "detached": false,
      "bare": false,
      "locked": false,
      "prunable": false,
      "unborn": false,
      "accessible": true,
      "worktreeDirty": false,
      "gitAncestry": "ahead_of_target",
      "mergeBase": "17ed2982cf1adff9261757ff4317e4debfecf6de",
      "mergeBaseAmbiguous": false
    }
  ],
  "changes": [
    {
      "change_id": "add-selective-ingestion",
      "hasDiscrepancy": true,
      "discrepancyKinds": ["ahead_of_target", "task_mismatch"],
      "target": {
        "present": true,
        "commit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
        "contentDigest": "<sha256-of-target-change-files>",
        "planning": { "status": "complete", "missingArtifacts": [] },
        "tasks": { "status": "incomplete", "checked": 7, "total": 8, "remaining": 1, "unreadable": 0 },
        "evidenceCandidateCount": 0,
        "deltaSpecCount": 1,
        "archiveCandidates": []
      },
      "verification": {
        "targetStatus": "unverified",
        "basis": "Checked tasks, planning artifacts, Git ancestry, content equivalence, and evidence files from this or other branches/builds do not establish verified acceptance on target.commit. Explicit target-commit verification assessment is required.",
        "sourceEvidenceNote": "Candidate evidence files on non-target commits are historical/branch-local and remain unverified for target.commit."
      },
      "worktrees": [
        {
          "worktreePath": "/path/to/acme-demo-worker",
          "branch": "refs/heads/feat/selective-ingestion",
          "detached": false,
          "sourceCommit": "52551edc86578b6f8ae0ccf453cf1c48eb3df5d0",
          "targetCommit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
          "mergeBase": "17ed2982cf1adff9261757ff4317e4debfecf6de",
          "mergeBaseAmbiguous": false,
          "gitAncestry": "ahead_of_target",
          "contentEquivalence": "different",
          "syncState": "ahead_of_target",
          "hasDiscrepancy": true,
          "committed": {
            "present": true,
            "contentDigest": "<sha256-of-worker-change-files>",
            "planning": { "status": "complete", "missingArtifacts": [] },
            "tasks": { "status": "complete", "checked": 8, "total": 8, "remaining": 0, "unreadable": 0 },
            "evidenceCandidateCount": 1,
            "deltaSpecCount": 1,
            "differingTaskIds": ["3.2"],
            "differingTasks": [{ "task_id": "3.2", "sourceDone": true, "targetDone": false }],
            "omittedDifferingTasks": 0,
            "unidentifiedTaskDiffCount": 0
          },
          "localUncommitted": {
            "worktreeDirty": false,
            "changeDirty": false,
            "dirtyOutsideChange": false,
            "changedFiles": [],
            "omittedChangedFiles": 0,
            "workingTreeContentDigest": null,
            "matchesTargetContent": null,
            "tasks": null,
            "differingTaskIdsVsHead": [],
            "differingTaskIdsVsTarget": [],
            "omittedDifferingTasksVsTarget": 0
          },
          "notes": [
            "Evidence candidate file(s) exist on this worktree's commit, but evidence from another branch/build remains unverified for target.commit."
          ]
        }
      ],
      "omittedWorktrees": { "unchangedOrMatched": 1, "truncated": 0 }
    }
  ],
  "omissions": {
    "matchedChangesOmitted": 0,
    "changesTruncated": 0,
    "worktreeEntriesOmittedAsUnchanged": 1,
    "worktreeEntriesTruncated": 0,
    "differingTasksTruncated": 0,
    "dirtyFilesTruncated": 0
  },
  "uncertainties": [],
  "revision": "<sha256-conditional-read-revision>",
  "unchanged": false
}
```

## Target verification and project status

`record_verification`, `verification_status`, and `project_status` require an explicit absolute `workspacePath` (rejecting omission, `null`, personal storage, and environment defaults) and a validated `targetRef` pinned to a full Git commit SHA (including targets without a checked-out worktree). Together with `integration_status`, all four tools publish `_meta.ui.visibility: ["model", "app"]` and are allowlisted in the native Orca bridge (`src/orca-bridge.ts`), which injects the bound `session.workspacePath` (so personal-board `null` sessions continue to be rejected cleanly and foreign workspaces remain blocked). Both the native Orca panel and MCP Apps hosts expose them through the shared **Status** tab (see [panel guide](panel-guide.md#status-integration-and-verification)). SpecPlanner records caller-supplied assessments in private local storage (`workspace-<canonical-commonDir-hash>/verifications/`, written atomically outside every Git repository) and never mutates repository files, executes repository code, independently proves checks, or triggers archive.

### Practical usage

1. **Record a commit-bound assessment (`record_verification`)**: After running checks through the host agent's own authorized tools and committing evidence under `openspec/changes/<change_id>/`, record the outcome (`verified`, `failed`, or `inconclusive`), scope (`full` or `partial` with optional `scopeNote` such as `"reduced_load"`), `summary`, and `evidencePaths`. Every evidence path must be a traversal-free relative path resolving to a regular non-symlink blob in `target.commit`'s Git tree; `outcome: "verified"` requires at least one validated evidence path.
2. **Evaluate target acceptance (`verification_status`)**: Query a pinned `targetRef`, `change_id`, and optional `task_id`. `targetStatus` is `"verified"` (`targetVerified: true`, `fullAcceptanceMet: true`) only when the latest exact assessment matching `(repositoryId, targetCommit, change_id, task_id scope, changeContentDigest)` has `outcome: "verified"` and `scope: "full"`. Partial assessments on `target.commit` report `targetStatus: "partial"` (`fullAcceptanceMet: false`). Assessments recorded on other commits (worker branches, merged ancestors after `target` advances, or diverged commits) never verify `target.commit` and are listed under `otherCommitAssessments` with commit SHA, Git ancestry, content-digest match indicator, and an explicit caveat. Candidate evidence files in `target.commit` appear separately as unassessed discovery hints.
3. **Roll up across active changes (`project_status`)**: Inspect all active changes against pinned `target.commit` in one discrepancies-first call. Each per-change entry keeps four dimensions separate—`target` (planning/tasks), `integration` (cross-worktree Git discrepancies and bounded `differingTaskIds`), `contentEquivalence` (content digest distribution), and `verification` (`targetStatus`, `latestTargetAssessment`, `otherCommitAssessmentCount`, `hasCandidateEvidence`)—without collapsing them into a single `"done"` flag. By default (`includeMatched: false`), only changes that are cleanly matched across worktrees, complete in target planning and tasks, and `"verified"` on `target.commit` are omitted and counted in `omissions.matchedChangesOmitted`. Reuse `revision` as `knownRevision` only while the prior payload remains in context.

### Compact response examples

Example `verification_status({ workspacePath: "/path/to/acme-demo", targetRef: "main", change_id: "add-selective-ingestion", task_id: "3.2" })` after a worker branch recorded a `partial` (`reduced_load`) assessment on its worker commit while `main` still has task `"3.2"` open:

```json
{
  "project": "acme/demo",
  "repository": {
    "workspacePath": "/path/to/acme-demo",
    "commonDir": "/path/to/acme-demo/.git",
    "id": "<sha256-of-commonDir>"
  },
  "target": {
    "ref": "main",
    "fullRef": "refs/heads/main",
    "commit": "17ed2982cf1adff9261757ff4317e4debfecf6de"
  },
  "change_id": "add-selective-ingestion",
  "task_id": "3.2",
  "targetChange": {
    "present": true,
    "contentDigest": "<sha256-of-target-change-files>",
    "planning": { "status": "complete", "missingArtifacts": [] },
    "tasks": { "status": "incomplete", "checked": 7, "total": 8, "remaining": 1, "unreadable": 0 },
    "taskFoundInTarget": true,
    "taskCheckedInTarget": false
  },
  "verification": {
    "targetStatus": "unverified",
    "targetVerified": false,
    "fullAcceptanceMet": false,
    "basis": "Checked tasks, planning artifacts, Git ancestry, content equivalence, and evidence files from this or other branches/builds do not establish verified acceptance on target.commit. Explicit target-commit verification assessment is required.",
    "authority": "SpecPlanner records caller-supplied verification assessments in private local storage; it never executes repository code or independently proves checks.",
    "latestTargetAssessment": null,
    "targetAssessmentsCount": 0,
    "targetTaskAssessmentsCount": 0
  },
  "targetAssessments": [],
  "otherCommitAssessments": [
    {
      "id": "<assessment-uuid>",
      "targetCommit": "52551edc86578b6f8ae0ccf453cf1c48eb3df5d0",
      "change_id": "add-selective-ingestion",
      "task_id": "3.2",
      "changeContentDigest": "<sha256-of-worker-change-files>",
      "outcome": "verified",
      "scope": "partial",
      "scopeNote": "reduced_load",
      "summary": "Backpressure check passed on worker branch under reduced load only.",
      "evidencePaths": ["verification.md"],
      "checks": [{ "name": "backpressure-reduced-load", "status": "passed", "detail": "10% load profile only" }],
      "notes": null,
      "assessedAt": "2026-12-19T08:45:00.000Z",
      "gitAncestry": "ahead_of_target",
      "mergeBase": "17ed2982cf1adff9261757ff4317e4debfecf6de",
      "mergeBaseAmbiguous": false,
      "contentDigestMatchesTarget": false,
      "caveat": "Recorded partial-scope (reduced_load) assessment on commit 52551edc8657 (ahead_of_target), not target.commit (17ed2982cf1a). Non-target assessments never verify target.commit."
    }
  ],
  "candidateEvidence": {
    "files": [],
    "omitted": 0,
    "note": "Candidate evidence filenames in target.commit are unassessed discovery hints only; file presence does not establish verification or acceptance."
  },
  "omissions": {
    "targetAssessmentsTruncated": 0,
    "targetTaskAssessmentsTruncated": 0,
    "otherCommitAssessmentsTruncated": 0,
    "candidateEvidenceTruncated": 0
  },
  "uncertainties": [],
  "revision": "<sha256-conditional-read-revision>",
  "unchanged": false
}
```

Example `project_status({ workspacePath: "/path/to/acme-demo", targetRef: "main" })` excerpt for `add-selective-ingestion`:

```json
{
  "project": "acme/demo",
  "target": {
    "ref": "main",
    "fullRef": "refs/heads/main",
    "commit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
    "checkedOutInWorktrees": ["/path/to/acme-demo"]
  },
  "summary": {
    "worktreesTotal": 3,
    "worktreesAccessible": 3,
    "worktreesInaccessible": 0,
    "worktreesDirty": 0,
    "worktreesDetached": 0,
    "activeChangesTotal": 2,
    "changesWithIntegrationDiscrepancies": 2,
    "changesMatchedAcrossWorktrees": 0,
    "changesByTargetTaskStatus": { "complete": 0, "incomplete": 1, "unknown": 0, "absent": 1 },
    "changesByVerificationStatus": { "verified": 0, "partial": 0, "failed": 0, "inconclusive": 0, "unverified": 2 },
    "changesFullyMatchedAndVerified": 0
  },
  "changes": [
    {
      "change_id": "add-selective-ingestion",
      "target": {
        "present": true,
        "commit": "17ed2982cf1adff9261757ff4317e4debfecf6de",
        "contentDigest": "<sha256-of-target-change-files>",
        "planning": { "status": "complete", "missingArtifacts": [] },
        "tasks": { "status": "incomplete", "checked": 7, "total": 8, "remaining": 1, "unreadable": 0 },
        "deltaSpecCount": 1,
        "archiveCandidates": []
      },
      "integration": {
        "hasDiscrepancy": true,
        "discrepancyKinds": ["ahead_of_target", "task_mismatch"],
        "worktreesTotal": 3,
        "unintegratedWorktrees": 1,
        "divergedWorktrees": 0,
        "dirtyWorktrees": 0,
        "behindTargetWorktrees": 0,
        "matchedWorktrees": 2,
        "differingTaskIds": ["3.2"],
        "omittedDifferingTaskIds": 0,
        "unidentifiedTaskDiffCount": 0,
        "worktrees": [
          {
            "worktreePath": "/path/to/acme-demo-worker",
            "branch": "refs/heads/feat/selective-ingestion",
            "detached": false,
            "sourceCommit": "52551edc86578b6f8ae0ccf453cf1c48eb3df5d0",
            "gitAncestry": "ahead_of_target",
            "syncState": "ahead_of_target",
            "changeDirty": false,
            "committedTasks": { "status": "complete", "checked": 8, "total": 8, "remaining": 0, "unreadable": 0 },
            "differingTaskIds": ["3.2"],
            "omittedDifferingTasks": 0
          }
        ],
        "omittedWorktrees": { "unchangedOrMatched": 2, "truncated": 0 }
      },
      "contentEquivalence": {
        "targetContentDigest": "<sha256-of-target-change-files>",
        "identicalWorktrees": 2,
        "differentWorktrees": 1,
        "sourceOnlyWorktrees": 0,
        "targetOnlyWorktrees": 0,
        "bothAbsentWorktrees": 0,
        "unknownWorktrees": 0,
        "contentEquivalentDivergedWorktrees": 0
      },
      "verification": {
        "targetStatus": "unverified",
        "targetVerified": false,
        "fullAcceptanceMet": false,
        "latestTargetAssessment": null,
        "targetTaskAssessmentsCount": 0,
        "otherCommitAssessmentCount": 1,
        "hasCandidateEvidence": false,
        "targetCandidateEvidenceCount": 0,
        "otherCommitCandidateEvidenceCount": 1
      }
    }
  ],
  "omissions": {
    "matchedChangesOmitted": 0,
    "changesTruncated": 0,
    "worktreeEntriesOmittedAsUnchanged": 4,
    "worktreeEntriesTruncated": 0,
    "differingTaskIdsTruncated": 0
  },
  "uncertainties": [],
  "revision": "<sha256-conditional-read-revision>",
  "unchanged": false
}
```

## Compatibility and verification

Clients expecting full workspace inventories, `read_change` document bodies, complete scenes in proposal listings or writes without document identity must adapt to the contracts above. The bundled panel and package verifier use these contracts. Update external clients together with the server; rebuilding source does not replace an installed plugin.

Tests use temporary repositories and the real pinned CLI. Coverage includes delta/no-delta archive, unknown/incomplete tasks, missing verification, spec conflicts, overlaps/order/dependencies, collisions, retries, concurrent plugin writes, external changes before/during apply, binary/metadata preservation, long IDs, exact reviews, partial errors, workspace/symlink boundaries, compact/full reads, conditional revisions, stable pages and project isolation. Package verification includes preview/sync/apply/retry and archived reviews from an installation directory with spaces.

See [verification](validation-0.5.1.md) for build and host evidence and [history](history/README.md) for earlier measurements and review outcomes. Native installed-host sizing, message delivery and tool presentation require their own checks.

Review history uses physical change directory identity (device, inode, birth time) and original change ID. In-place edits and normal renames preserve that identity. SpecPlanner records an explicit association after an archive, including copy/remove operations. Creating a new directory with the same name creates a new history. Direct file edits keep SHA-256 content revisions. Old panel drafts and stale archive previews cannot target a replacement directory.

Legacy `documents/` records remain intact. The first unambiguous read records an immutable owner; concurrent reads agree on that owner. A known archive's authoritative original ID takes precedence over its date-prefixed filename. Ambiguous pre-existing reuse stops with an ownership error instead of silently attaching old comments to new work. Only comments count toward review inspection limits; retained revision snapshots are not scanned as comments.

This is local filesystem identity, not a portable project ID. Copying or restoring a repository directory can create a new identity; its original history remains on disk but is not automatically reattached. Back up the repository together with its private SpecPlanner data. Resolving ambiguous legacy ownership or interrupted copy/remove archives is currently a manual operation; preserve the original files and receipts before reconciliation. No automatic history merge is provided.

Dependency checks require exact recorded original IDs from archive bindings or successful matching receipts. Unknown dated external archives do not prove which original ID they came from, so they cannot automatically satisfy a dependency. A filename suffix alone never establishes completion.
