import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { digest } from "../src/context.js";
import { createServer } from "../src/server.js";
import { OpenSpecWorkspace } from "../src/openspec.js";
import {
  contentDigestFromEntries,
  integrationStatus,
  parseCanonicalProject,
  validateTargetRef,
  type IntegrationStatusResult,
} from "../src/integration-status.js";
import { recordVerification } from "../src/verification-status.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[], envExtra?: Record<string, string>) {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_TERMINAL_PROMPT: "0",
      ...envExtra,
    },
  });
  return stdout.trim();
}

async function initGitRepo(root: string, originUrl?: string) {
  await mkdir(root, { recursive: true });
  await git(root, ["init", "-b", "main"]);
  if (originUrl) {
    await git(root, ["remote", "add", "origin", originUrl]);
  }
}

async function writeChange(
  root: string,
  id: string,
  tasksMarkdown: string,
  extraFiles: Record<string, string> = {},
) {
  const base = join(root, "openspec", "changes", id);
  await mkdir(join(base, "specs", "core"), { recursive: true });
  await writeFile(join(base, ".openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-01\n");
  await writeFile(join(base, "proposal.md"), `# Proposal\n\nChange ${id}.\n`);
  await writeFile(join(base, "design.md"), `# Design\n\nDesign for ${id}.\n`);
  await writeFile(join(base, "specs", "core", "spec.md"), "## ADDED Requirements\n\n### Requirement: Core\nThe system SHALL behave deterministically.\n");
  await writeFile(join(base, "tasks.md"), tasksMarkdown);
  for (const [rel, content] of Object.entries(extraFiles)) {
    const target = join(base, rel);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
  }
}

const SELECTIVE_TASKS_TARGET = `# Tasks

## 1. Ingestion core
- [x] 1.1 Define selective filter contract
- [x] 1.2 Parse repository allowlist

## 2. Queueing
- [x] 2.1 Persist batch checkpoints
- [x] 2.2 Handle retry backoff
- [x] 2.3 Bound memory usage

## 3. Rollout
- [x] 3.1 Emit ingestion metrics
- [ ] 3.2 Verify full-load backpressure limit
- [x] 3.3 Update operator documentation
`;

const SELECTIVE_TASKS_WORKER = SELECTIVE_TASKS_TARGET.replace(
  "- [ ] 3.2 Verify full-load backpressure limit",
  "- [x] 3.2 Verify full-load backpressure limit",
);

test("shared acme/demo synthetic scenario over MCP isolates project, change_id, task 3.2, and unverified worker evidence", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-shared-"));
  const previousData = process.env.SPECPLANNER_DATA_DIR;
  process.env.SPECPLANNER_DATA_DIR = join(baseDir, "data");
  const acmeMain = join(baseDir, "acme-demo-main");
  const acmeWorker = join(baseDir, "acme-demo-worker");
  const acmeWebsite = join(baseDir, "acme-demo-website");
  const otherOwnerMain = join(baseDir, "other-owner-demo");

  const server = createServer("<html></html>");
  const client = new Client({ name: "integration-status-test", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();

  try {
    // 1. Initialize acme/demo main with add-selective-ingestion at 7/8 (task 3.2 open).
    await initGitRepo(acmeMain, "https://github.com/acme/demo.git");
    await writeChange(acmeMain, "add-selective-ingestion", SELECTIVE_TASKS_TARGET);
    await git(acmeMain, ["add", "."]);
    await git(acmeMain, ["commit", "-m", "Add selective ingestion change (7/8)"]);
    const mainSha = await git(acmeMain, ["rev-parse", "HEAD"]);

    // 2. Worker worktree checks task 3.2 (8/8) and saves historical reduced-load verification evidence.
    await git(acmeMain, ["worktree", "add", "-b", "feat/selective-ingestion", acmeWorker, "main"]);
    await writeChange(acmeWorker, "add-selective-ingestion", SELECTIVE_TASKS_WORKER, {
      "verification.md": "# Verification\nWorker approved at reduced load on feature branch.\n",
    });
    await git(acmeWorker, ["add", "."]);
    await git(acmeWorker, ["commit", "-m", "Complete task 3.2 on worker branch"], {
      GIT_AUTHOR_DATE: "2026-12-10T10:00:00Z",
      GIT_COMMITTER_DATE: "2026-12-10T10:00:00Z",
    });
    const workerSha = await git(acmeWorker, ["rev-parse", "HEAD"]);

    // 3. Unrelated newer website worktree with its own newer change and task.
    await git(acmeMain, ["worktree", "add", "-b", "feat/website-refresh", acmeWebsite, "main"]);
    await writeChange(acmeWebsite, "update-website-copy", "# Tasks\n- [x] 1.1 Refresh landing page headline\n");
    await git(acmeWebsite, ["add", "."]);
    await git(acmeWebsite, ["commit", "-m", "Newer unrelated website task"], {
      GIT_AUTHOR_DATE: "2026-12-15T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-12-15T12:00:00Z",
    });

    // 4. Another owner with the same repository name (other-owner/demo).
    await initGitRepo(otherOwnerMain, "https://github.com/other-owner/demo.git");
    await writeChange(otherOwnerMain, "add-selective-ingestion", SELECTIVE_TASKS_WORKER);
    await git(otherOwnerMain, ["add", "."]);
    await git(otherOwnerMain, ["commit", "-m", "Other owner demo commit"]);

    await server.connect(st);
    await client.connect(ct);

    // Discover tool metadata and verify read-only annotations.
    const { tools } = await client.listTools();
    const tool = tools.find(item => item.name === "integration_status");
    assert.ok(tool, "integration_status must be discoverable via MCP");
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.annotations?.destructiveHint, false);

    // Record pre-call Git state to verify read-only guarantee.
    const refsBefore = await git(acmeMain, ["show-ref"]);
    const statusBefore = await git(acmeMain, ["status", "--porcelain"]);

    const call = async (args: Record<string, unknown>) => {
      const response = await client.callTool({ name: "integration_status", arguments: args });
      assert.equal(response.isError, undefined, JSON.stringify(response));
      return (response.structuredContent as { result: IntegrationStatusResult }).result;
    };

    // Filtered query for add-selective-ingestion on acme/demo against main.
    const filtered = await call({
      workspacePath: acmeMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
    });

    assert.equal(filtered.project, "acme/demo");
    assert.equal(filtered.target.ref, "main");
    assert.equal(filtered.target.fullRef, "refs/heads/main");
    assert.equal(filtered.target.commit, mainSha);
    assert.deepEqual(filtered.target.checkedOutInWorktrees, [await realpath(acmeMain)]);
    assert.equal(filtered.unchanged, false);
    assert.equal(filtered.changes?.length, 1);

    const change = filtered.changes![0];
    assert.equal(change.change_id, "add-selective-ingestion");
    assert.equal(change.hasDiscrepancy, true);
    assert.deepEqual(change.discrepancyKinds, ["ahead_of_target", "task_mismatch"]);
    assert.equal(change.target.present, true);
    assert.equal(change.target.commit, mainSha);
    assert.deepEqual(change.target.tasks, { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 });
    assert.equal(change.verification.targetStatus, "unverified");
    assert.match(change.verification.basis, /do not establish verified acceptance/i);
    assert.match(change.verification.sourceEvidenceNote ?? "", /unverified for target\.commit/i);

    // Only the discrepant worker worktree is listed (main & website are clean/matched on add-selective-ingestion).
    assert.equal(change.worktrees.length, 1);
    assert.equal(change.omittedWorktrees.unchangedOrMatched, 2);
    const workerReport = change.worktrees[0];
    assert.equal(workerReport.worktreePath, await realpath(acmeWorker));
    assert.equal(workerReport.branch, "refs/heads/feat/selective-ingestion");
    assert.equal(workerReport.sourceCommit, workerSha);
    assert.equal(workerReport.targetCommit, mainSha);
    assert.equal(workerReport.mergeBase, mainSha);
    assert.equal(workerReport.gitAncestry, "ahead_of_target");
    assert.equal(workerReport.contentEquivalence, "different");
    assert.equal(workerReport.syncState, "ahead_of_target");
    assert.deepEqual(workerReport.committed.tasks, { status: "complete", checked: 8, total: 8, remaining: 0, unreadable: 0 });
    assert.deepEqual(workerReport.committed.differingTaskIds, ["3.2"]);
    assert.deepEqual(workerReport.committed.differingTasks, [{ task_id: "3.2", sourceDone: true, targetDone: false }]);
    assert.equal(workerReport.committed.evidenceCandidateCount, 1);
    assert.equal(workerReport.localUncommitted.changeDirty, false);
    assert.notEqual(workerReport.committed.contentDigest, workerSha);
    assert.notEqual(change.target.contentDigest, mainSha);
    assert.notEqual(filtered.repository.id, change.target.contentDigest);

    // Unrelated website change and other-owner/demo must not contaminate the filtered result.
    const serialized = JSON.stringify(filtered);
    assert.ok(!serialized.includes("update-website-copy"));
    assert.ok(!serialized.includes("other-owner"));

    // Conditional reuse via knownRevision returns compact unchanged payload.
    const cached = await call({
      workspacePath: acmeMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
      knownRevision: filtered.revision,
    });
    assert.equal(cached.unchanged, true);
    assert.equal(cached.revision, filtered.revision);
    assert.equal(cached.changes, undefined);

    // Separate repo with same name is isolated and reports its own canonical owner/repo.
    const otherRes = await call({
      workspacePath: otherOwnerMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
    });
    assert.equal(otherRes.project, "other-owner/demo");
    assert.notEqual(otherRes.repository.id, filtered.repository.id);
    assert.equal(otherRes.changes![0].hasDiscrepancy, false);
    assert.deepEqual(otherRes.changes![0].target.tasks, { status: "complete", checked: 8, total: 8, remaining: 0, unreadable: 0 });

    // Existing change_status tool behavior remains unchanged.
    const legacyStatus = await client.callTool({
      name: "change_status",
      arguments: { workspacePath: acmeMain, id: "add-selective-ingestion" },
    });
    assert.equal(legacyStatus.isError, undefined);
    const statusResult = (legacyStatus.structuredContent as { result: { tasks: { total: number; completed: number; status: string } } }).result;
    assert.equal(statusResult.tasks.total, 8);
    assert.equal(statusResult.tasks.completed, 7);
    assert.equal(statusResult.tasks.status, "incomplete");

    // Verify zero repository mutations occurred.
    assert.equal(await git(acmeMain, ["show-ref"]), refsBefore);
    assert.equal(await git(acmeMain, ["status", "--porcelain"]), statusBefore);
  } finally {
    await client.close();
    await server.close();
    if (previousData === undefined) delete process.env.SPECPLANNER_DATA_DIR;
    else process.env.SPECPLANNER_DATA_DIR = previousData;
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("merge-base comparison filters older untouched copies and avoids false certainty on cherry-picks/squash merges", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-ancestry-"));
  const mainDir = join(baseDir, "main");
  const behindMergedDir = join(baseDir, "behind-merged");
  const divergedStaleDir = join(baseDir, "diverged-stale");
  const divergedConflictDir = join(baseDir, "diverged-conflict");
  const cherryPickDir = join(baseDir, "cherry-pick");

  try {
    await initGitRepo(mainDir, "git@github.com:acme/demo.git");
    await writeChange(mainDir, "change-alpha", "# Tasks\n- [ ] 1.1 Base step\n- [ ] 1.2 Next step\n");
    await writeChange(mainDir, "change-beta", "# Tasks\n- [ ] 1.1 Beta step\n");
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Base commit"]);

    // Branch 1: merged ancestor that stays behind after main moves on.
    await git(mainDir, ["worktree", "add", "-b", "feat/merged-old", behindMergedDir, "main"]);

    // Branch 2: diverged branch editing unrelated code only (untouched older copy of change-alpha).
    await git(mainDir, ["worktree", "add", "-b", "feat/diverged-unrelated", divergedStaleDir, "main"]);
    await writeFile(join(divergedStaleDir, "README.md"), "Unrelated edit.\n");
    await git(divergedStaleDir, ["add", "README.md"]);
    await git(divergedStaleDir, ["commit", "-m", "Unrelated diverged commit"]);

    // Branch 3: diverged branch editing change-beta concurrently with main.
    await git(mainDir, ["worktree", "add", "-b", "feat/diverged-beta", divergedConflictDir, "main"]);
    await writeChange(divergedConflictDir, "change-beta", "# Tasks\n- [x] 1.1 Beta step\n- [ ] 1.2 Worker extra\n");
    await git(divergedConflictDir, ["add", "."]);
    await git(divergedConflictDir, ["commit", "-m", "Worker modifies change-beta"]);

    // Branch 4: creates change-gamma; main will cherry-pick the exact same OpenSpec change (diverged commits, identical bytes).
    await git(mainDir, ["worktree", "add", "-b", "feat/cherry-gamma", cherryPickDir, "main"]);
    await writeChange(cherryPickDir, "change-gamma", "# Tasks\n- [x] 1.1 Gamma step\n");
    await git(cherryPickDir, ["add", "."]);
    await git(cherryPickDir, ["commit", "-m", "Add change-gamma on worker"]);
    const gammaCommit = await git(cherryPickDir, ["rev-parse", "HEAD"]);

    // Now advance main: update change-alpha (1.1 done), update change-beta differently, and cherry-pick gamma.
    await writeChange(mainDir, "change-alpha", "# Tasks\n- [x] 1.1 Base step\n- [ ] 1.2 Next step\n");
    await writeChange(mainDir, "change-beta", "# Tasks\n- [ ] 1.1 Beta step\n- [x] 1.3 Main extra\n");
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Main advances alpha and beta"]);
    await git(mainDir, ["cherry-pick", gammaCommit]);

    // Default discrepancies-first view:
    // - change-alpha has NO discrepancies (behind-merged and diverged-stale are both older untouched copies -> behind_target!).
    // - change-beta has diverged_change discrepancy.
    // - change-gamma has content_equivalent_diverged discrepancy (cherry-pick caution!).
    const discrepancies = await integrationStatus(new OpenSpecWorkspace(mainDir), { targetRef: "main" });
    assert.equal(discrepancies.project, "acme/demo");
    assert.deepEqual(
      discrepancies.changes?.map(item => item.change_id),
      ["change-beta", "change-gamma"],
    );
    assert.equal(discrepancies.omissions?.matchedChangesOmitted, 1);

    const beta = discrepancies.changes!.find(item => item.change_id === "change-beta")!;
    assert.equal(beta.worktrees.length, 1);
    assert.equal(beta.worktrees[0].syncState, "diverged_change");
    assert.equal(beta.worktrees[0].gitAncestry, "diverged");
    assert.deepEqual(beta.worktrees[0].committed.differingTaskIds, ["1.1", "1.2", "1.3"]);

    const gamma = discrepancies.changes!.find(item => item.change_id === "change-gamma")!;
    assert.equal(gamma.worktrees.length, 1);
    assert.equal(gamma.worktrees[0].gitAncestry, "diverged");
    assert.equal(gamma.worktrees[0].contentEquivalence, "identical");
    assert.equal(gamma.worktrees[0].syncState, "content_equivalent_diverged");
    assert.equal(gamma.worktrees[0].hasDiscrepancy, true);
    assert.ok(gamma.worktrees[0].notes.some(note => /cherry-pick|squash/i.test(note)));

    // Inspecting change-alpha with includeMatched confirms behind_target classification for both stale worktrees.
    const alphaFull = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      change_id: "change-alpha",
      includeMatched: true,
    });
    assert.equal(alphaFull.changes![0].hasDiscrepancy, false);
    const mergedEntry = alphaFull.changes![0].worktrees.find(wt => wt.branch === "refs/heads/feat/merged-old")!;
    const staleEntry = alphaFull.changes![0].worktrees.find(wt => wt.branch === "refs/heads/feat/diverged-unrelated")!;
    assert.equal(mergedEntry.gitAncestry, "merged_ancestor");
    assert.equal(mergedEntry.syncState, "behind_target");
    assert.equal(mergedEntry.hasDiscrepancy, false);
    assert.equal(staleEntry.gitAncestry, "diverged");
    assert.equal(staleEntry.syncState, "behind_target");
    assert.equal(staleEntry.hasDiscrepancy, false);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("target ref without its own checked-out worktree resolves by branch name or raw commit SHA without mutations", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-no-checkout-"));
  const repoDir = join(baseDir, "repo");

  try {
    await initGitRepo(repoDir);
    await writeChange(repoDir, "add-selective-ingestion", SELECTIVE_TASKS_TARGET);
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Target commit on release-target"]);
    await git(repoDir, ["branch", "release-target"]);
    const targetSha = await git(repoDir, ["rev-parse", "release-target"]);

    // Move the only checkout onto a worker branch so release-target has NO worktree.
    await git(repoDir, ["checkout", "-b", "feat/worker"]);
    await writeChange(repoDir, "add-selective-ingestion", SELECTIVE_TASKS_WORKER);
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Worker completes 3.2"]);

    const byBranch = await integrationStatus(new OpenSpecWorkspace(repoDir), { targetRef: "release-target" });
    assert.equal(byBranch.project, null); // no origin remote -> explicit null
    assert.equal(byBranch.target.fullRef, "refs/heads/release-target");
    assert.equal(byBranch.target.commit, targetSha);
    assert.deepEqual(byBranch.target.checkedOutInWorktrees, []);
    assert.deepEqual(byBranch.changes![0].target.tasks, { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 });
    assert.deepEqual(byBranch.changes![0].worktrees[0].committed.differingTaskIds, ["3.2"]);

    // Also resolve directly by raw commit SHA.
    const bySha = await integrationStatus(new OpenSpecWorkspace(repoDir), { targetRef: targetSha });
    assert.equal(bySha.target.fullRef, null);
    assert.equal(bySha.target.commit, targetSha);
    assert.deepEqual(bySha.target.checkedOutInWorktrees, []);
    assert.deepEqual(bySha.changes![0].worktrees[0].committed.differingTaskIds, ["3.2"]);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("dirty worktrees report local uncommitted OpenSpec edits separately without leaking non-OpenSpec paths", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-dirty-"));
  const mainDir = join(baseDir, "main");

  try {
    await initGitRepo(mainDir, "https://github.com/acme/demo.git");
    await writeChange(mainDir, "add-selective-ingestion", SELECTIVE_TASKS_TARGET);
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Commit 7/8 on main"]);

    // Dirty edits on the target checkout itself: check task 3.2 locally + create an unrelated secret file outside openspec/ + create an untracked local-only change.
    await writeFile(join(mainDir, "openspec", "changes", "add-selective-ingestion", "tasks.md"), SELECTIVE_TASKS_WORKER);
    await writeFile(join(mainDir, "private-secret-token.txt"), "do-not-expose-path");
    await writeChange(mainDir, "local-draft", "# Tasks\n- [ ] 1.1 Draft task\n");

    const res = await integrationStatus(new OpenSpecWorkspace(mainDir), { targetRef: "main" });
    assert.equal(res.summary?.worktreesDirty, 1);

    const selective = res.changes!.find(item => item.change_id === "add-selective-ingestion")!;
    assert.equal(selective.hasDiscrepancy, true);
    assert.deepEqual(selective.discrepancyKinds, ["local_uncommitted"]);
    assert.deepEqual(selective.target.tasks, { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 });
    assert.equal(selective.worktrees.length, 1);
    const wt = selective.worktrees[0];
    // Committed view still reflects pinned HEAD === targetCommit (7/8, matched).
    assert.deepEqual(wt.committed.tasks, { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 });
    assert.deepEqual(wt.committed.differingTaskIds, []);
    // Local uncommitted view reports the dirty tasks.md separately.
    assert.equal(wt.localUncommitted.worktreeDirty, true);
    assert.equal(wt.localUncommitted.changeDirty, true);
    assert.equal(wt.localUncommitted.dirtyOutsideChange, true);
    assert.deepEqual(wt.localUncommitted.changedFiles, [{ path: "tasks.md", status: " M" }]);
    assert.deepEqual(wt.localUncommitted.tasks, { status: "complete", checked: 8, total: 8, remaining: 0, unreadable: 0 });
    assert.deepEqual(wt.localUncommitted.differingTaskIdsVsHead, ["3.2"]);
    assert.deepEqual(wt.localUncommitted.differingTaskIdsVsTarget, ["3.2"]);
    assert.equal(wt.localUncommitted.matchesTargetContent, false);

    // Local-only untracked change is reported cleanly.
    const draft = res.changes!.find(item => item.change_id === "local-draft")!;
    assert.equal(draft.target.present, false);
    assert.equal(draft.worktrees[0].syncState, "local_only");
    assert.equal(draft.worktrees[0].committed.present, false);
    assert.equal(draft.worktrees[0].localUncommitted.changeDirty, true);

    // Non-OpenSpec filename must never leak anywhere in the response.
    assert.ok(!JSON.stringify(res).includes("private-secret-token.txt"));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("detached, missing/prunable, symlinked, custom-schema, and bounded inputs surface explicit uncertainties and omissions", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-edge-"));
  const mainDir = join(baseDir, "main");
  const detachedDir = join(baseDir, "detached");
  const missingDir = join(baseDir, "missing");

  try {
    await initGitRepo(mainDir, "https://github.com/acme/demo.git");
    await writeChange(mainDir, "change-one", "# Tasks\n- [ ] 1.1 First\n- [ ] 1.2 Second\n- [ ] Unnumbered item\n");
    await writeChange(mainDir, "change-two", "# Tasks\n- [ ] 1.1 Alpha\n");
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Base changes"]);

    // Detached HEAD worktree modifying both changes + introducing a custom-schema change.
    await git(mainDir, ["worktree", "add", "--detach", detachedDir, "main"]);
    await writeChange(detachedDir, "change-one", "# Tasks\n- [x] 1.1 First\n- [x] 1.2 Second\n- [x] Unnumbered item\n");
    await writeChange(detachedDir, "change-two", "# Tasks\n- [x] 1.1 Alpha\n");
    await writeChange(detachedDir, "change-custom", "# Tasks\n- [x] 1.1 Custom\n", {
      ".openspec.yaml": "schema: custom-workflow\n",
    });
    await git(detachedDir, ["add", "."]);
    await git(detachedDir, ["commit", "-m", "Detached commits"]);

    // Add a linked worktree and then remove its directory to simulate a missing/prunable worktree.
    await git(mainDir, ["worktree", "add", "-b", "feat/gone", missingDir, "main"]);
    await rm(missingDir, { recursive: true, force: true });

    // Add a symlink inside a dirty change in detachedDir to verify symlink rejection without crash.
    const outsideSecret = join(baseDir, "outside.txt");
    await writeFile(outsideSecret, "outside-content");
    await symlink(outsideSecret, join(detachedDir, "openspec", "changes", "change-two", "linked.md"));

    // Query with tight bounds (maxChanges: 1, maxTaskDiffs: 1).
    const bounded = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      maxChanges: 1,
      maxTaskDiffs: 1,
    });

    assert.equal(bounded.summary?.worktreesTotal, 3);
    assert.equal(bounded.summary?.worktreesAccessible, 2);
    assert.equal(bounded.summary?.worktreesInaccessible, 1);
    assert.equal(bounded.summary?.worktreesDetached, 1);
    assert.equal(bounded.changes?.length, 1);
    assert.equal(bounded.omissions?.changesTruncated, 2);
    assert.ok(bounded.uncertainties?.some(msg => /detached HEAD/i.test(msg)));
    assert.ok(bounded.uncertainties?.some(msg => /inaccessible|prunable|does not exist/i.test(msg)));

    // Inspect change-one with maxTaskDiffs: 1 -> verifies truncation + unnumbered diff reporting.
    const one = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      change_id: "change-one",
      maxTaskDiffs: 1,
    });
    const oneWt = one.changes![0].worktrees[0];
    assert.equal(oneWt.detached, true);
    assert.equal(oneWt.branch, null);
    assert.deepEqual(oneWt.committed.differingTaskIds, ["1.1"]);
    assert.equal(oneWt.committed.omittedDifferingTasks, 1);
    assert.equal(oneWt.committed.unidentifiedTaskDiffCount, 1);
    assert.match(oneWt.committed.taskComparisonNote ?? "", /lack an unambiguous task_id/i);

    // Inspect custom schema change -> marked unknown, never falsely complete.
    const custom = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      change_id: "change-custom",
    });
    assert.equal(custom.changes![0].worktrees[0].committed.planning.status, "unknown");
    assert.equal(custom.changes![0].worktrees[0].committed.tasks.status, "unknown");

    // Inspect change-two with dirty symlink -> flagged as unsafe without reading outsideSecret.
    const two = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      change_id: "change-two",
    });
    assert.ok(two.changes![0].worktrees[0].notes.some(note => /symlink|non-regular/i.test(note)));
    assert.ok(!JSON.stringify(two).includes("outside-content"));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("validation rejects invalid refs, non-Git workspaces, fake .git dirs, missing/null workspacePath, and unsafe remotes", async () => {
  // Ref validation unit checks.
  for (const bad of ["", "  main", "--all", "-n", "main..HEAD", "HEAD~1", "HEAD^{tree}", "HEAD:file", "a b", "main;id", "refs/heads/a.lock", "a//b", "/main", "main/"]) {
    assert.throws(() => validateTargetRef(bad), `Expected targetRef '${bad}' to be rejected`);
  }
  for (const good of ["main", "HEAD", "refs/heads/main", "origin/release/v1.0", "0123456789abcdef0123456789abcdef01234567"]) {
    assert.equal(validateTargetRef(good), good);
  }

  // Canonical project parser unit checks (never leaks credentials or guesses from local paths).
  assert.equal(parseCanonicalProject("https://github.com/acme/demo.git"), "acme/demo");
  assert.equal(parseCanonicalProject("git@github.com:acme/demo.git"), "acme/demo");
  assert.equal(parseCanonicalProject("https://user:secret@github.com/acme/demo.git"), "acme/demo");
  assert.equal(parseCanonicalProject("ssh://git@github.com:22/acme/demo.git"), "acme/demo");
  assert.equal(parseCanonicalProject("/tmp/acme/demo"), null);
  assert.equal(parseCanonicalProject("file:///tmp/acme/demo.git"), null);
  assert.equal(parseCanonicalProject("https://gitlab.com/group/sub/demo.git"), null);
  assert.equal(parseCanonicalProject(null), null);

  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-invalid-"));
  const nonGitDir = join(baseDir, "non-git");
  const fakeGitDir = join(baseDir, "fake-git");
  const realGitDir = join(baseDir, "real-git");

  const server = createServer("<html></html>", undefined, new OpenSpecWorkspace(realGitDir));
  const client = new Client({ name: "invalid-test", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();

  try {
    await mkdir(nonGitDir, { recursive: true });
    await mkdir(join(fakeGitDir, ".git"), { recursive: true });
    await initGitRepo(realGitDir);
    await writeFile(join(realGitDir, "README.md"), "init\n");
    await git(realGitDir, ["add", "."]);
    await git(realGitDir, ["commit", "-m", "Init"]);

    await server.connect(st);
    await client.connect(ct);

    // Omitting workspacePath or passing null is rejected even when server has a fallback workspace.
    const omitted = await client.callTool({ name: "integration_status", arguments: { targetRef: "main" } });
    assert.equal(omitted.isError, true);
    const nullWs = await client.callTool({ name: "integration_status", arguments: { workspacePath: null, targetRef: "main" } });
    assert.equal(nullWs.isError, true);

    // Non-Git directory and fake empty .git directory fail cleanly.
    const nonGit = await client.callTool({ name: "integration_status", arguments: { workspacePath: nonGitDir, targetRef: "main" } });
    assert.equal(nonGit.isError, true);
    const fakeGit = await client.callTool({ name: "integration_status", arguments: { workspacePath: fakeGitDir, targetRef: "main" } });
    assert.equal(fakeGit.isError, true);

    // Unknown or unsafe ref fails cleanly.
    const missingRef = await client.callTool({ name: "integration_status", arguments: { workspacePath: realGitDir, targetRef: "does-not-exist" } });
    assert.equal(missingRef.isError, true);
    const unsafeRef = await client.callTool({ name: "integration_status", arguments: { workspacePath: realGitDir, targetRef: "--all" } });
    assert.equal(unsafeRef.isError, true);
  } finally {
    await client.close();
    await server.close();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("dirtyOutsideAnyChange handles collapsed untracked openspec/ and cross-boundary renames accurately", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-dirty-"));
  const repoDir = join(baseDir, "repo");

  try {
    await initGitRepo(repoDir, "https://github.com/acme/dirty-demo.git");
    await writeFile(join(repoDir, "README.md"), "# Demo\n");
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Initial commit without openspec"]);

    // 1. Completely untracked openspec/ containing ONLY files inside an active change -> dirtyOutsideChange MUST be false.
    await writeChange(repoDir, "untracked-change", "# Tasks\n- [ ] 1.1 Draft\n");
    const onlyChange = await integrationStatus(new OpenSpecWorkspace(repoDir), {
      targetRef: "main",
      change_id: "untracked-change",
    });
    const onlyChangeWt = onlyChange.changes![0].worktrees[0];
    assert.equal(onlyChangeWt.localUncommitted.changeDirty, true);
    assert.equal(onlyChangeWt.localUncommitted.dirtyOutsideChange, false);

    // 2. Adding an untracked file under openspec/ outside any change (still collapsed into '?? openspec/') -> dirtyOutsideChange MUST be true.
    await writeFile(join(repoDir, "openspec", "config.yaml"), "schema: spec-driven\n");
    const withConfig = await integrationStatus(new OpenSpecWorkspace(repoDir), {
      targetRef: "main",
      change_id: "untracked-change",
    });
    const withConfigWt = withConfig.changes![0].worktrees[0];
    assert.equal(withConfigWt.localUncommitted.changeDirty, true);
    assert.equal(withConfigWt.localUncommitted.dirtyOutsideChange, true);

    // 3. Cross-boundary renames (change -> outside AND outside -> change) MUST both flag dirtyOutsideChange: true.
    await mkdir(join(repoDir, "docs"), { recursive: true });
    await writeFile(join(repoDir, "docs", "outside-note.md"), "Unique content for rename detection outside change.\n");
    await writeFile(
      join(repoDir, "openspec", "changes", "untracked-change", "inside-note.md"),
      "Unique content for rename detection inside change.\n",
    );
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Commit baseline for rename checks"]);

    // Move inside -> outside
    await git(repoDir, ["mv", "openspec/changes/untracked-change/inside-note.md", "docs/moved-out.md"]);
    const movedOut = await integrationStatus(new OpenSpecWorkspace(repoDir), {
      targetRef: "main",
      change_id: "untracked-change",
    });
    const movedOutWt = movedOut.changes![0].worktrees[0];
    assert.equal(movedOutWt.localUncommitted.changeDirty, true);
    assert.equal(movedOutWt.localUncommitted.dirtyOutsideChange, true);

    // Reset and move outside -> inside
    await git(repoDir, ["reset", "--hard", "HEAD"]);
    await git(repoDir, ["mv", "docs/outside-note.md", "openspec/changes/untracked-change/moved-in.md"]);
    const movedIn = await integrationStatus(new OpenSpecWorkspace(repoDir), {
      targetRef: "main",
      change_id: "untracked-change",
    });
    const movedInWt = movedIn.changes![0].worktrees[0];
    assert.equal(movedInWt.localUncommitted.changeDirty, true);
    assert.equal(movedInWt.localUncommitted.dirtyOutsideChange, true);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("workingTreeContentDigest excludes Git-ignored files, stream-hashes >1 MB blobs, and sorts by deterministic code points", async () => {
  // Deterministic code-point sorting independent of locale ('Z' (90) < 'a-b' (97,45) < 'a.md' (97,46) < 'a_b' (97,95)).
  const ordered = [
    { relPath: "Z.md", oid: "1".repeat(40) },
    { relPath: "a-b.md", oid: "2".repeat(40) },
    { relPath: "a.md", oid: "3".repeat(40) },
    { relPath: "a_b.md", oid: "4".repeat(40) },
  ];
  const expectedDigest = digest(JSON.stringify(ordered.map(item => [item.relPath, item.oid])));
  const shuffled = [ordered[3], ordered[1], ordered[0], ordered[2]];
  assert.equal(contentDigestFromEntries(shuffled), expectedDigest);
  assert.equal(contentDigestFromEntries(ordered), expectedDigest);

  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-digest-"));
  const mainDir = join(baseDir, "main");
  const workerDir = join(baseDir, "worker");

  try {
    await initGitRepo(mainDir, "https://github.com/acme/digest-demo.git");
    await writeFile(join(mainDir, ".gitignore"), ".DS_Store\n*.tmp\n");
    const oversizedPayload = Buffer.alloc(1_050_000, 0x41).toString("utf8");
    await writeChange(mainDir, "add-digest", "# Tasks\n- [ ] 1.1 Check digest\n", {
      "large-evidence.bin": oversizedPayload,
    });
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Baseline with .gitignore and >1MB blob"]);

    await git(mainDir, ["worktree", "add", "-b", "feat/digest", workerDir, "main"]);
    // Commit a change on worker, then edit tasks.md back in the working tree so working tree matches main while HEAD differs.
    await writeFile(join(workerDir, "openspec", "changes", "add-digest", "tasks.md"), "# Tasks\n- [x] 1.1 Check digest\n");
    await git(workerDir, ["add", "."]);
    await git(workerDir, ["commit", "-m", "Worker marks 1.1 done"]);

    // Restore tasks.md in working tree to match main AND drop a Git-ignored .DS_Store inside the change directory.
    await writeFile(join(workerDir, "openspec", "changes", "add-digest", "tasks.md"), "# Tasks\n- [ ] 1.1 Check digest\n");
    await writeFile(join(workerDir, "openspec", "changes", "add-digest", ".DS_Store"), "finder-metadata");

    const res = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: "main",
      change_id: "add-digest",
    });
    const change = res.changes![0];
    const workerReport = change.worktrees.find(wt => wt.branch === "refs/heads/feat/digest");
    assert.ok(workerReport);
    assert.equal(workerReport.localUncommitted.changeDirty, true);
    assert.equal(workerReport.localUncommitted.workingTreeContentDigest, change.target.contentDigest);
    assert.equal(workerReport.localUncommitted.matchesTargetContent, true);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("committed symlink mode 120000 directly at openspec/changes/<id> is flagged as unsafe/uncertain rather than absent", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-symlink-root-"));
  const dataDir = join(baseDir, "data");
  const mainDir = join(baseDir, "main");
  const symDir = join(baseDir, "sym-branch");

  try {
    await initGitRepo(mainDir, "https://github.com/acme/symlink-demo.git");
    await writeChange(mainDir, "clean-change", "# Tasks\n- [x] 1.1 Clean\n");
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Clean main baseline"]);

    // Create a branch where openspec/changes/symlink-change is directly a committed symlink (mode 120000).
    await git(mainDir, ["worktree", "add", "-b", "feat/symlink-change", symDir, "main"]);
    await symlink("clean-change", join(symDir, "openspec", "changes", "symlink-change"));
    await git(symDir, ["add", "openspec/changes/symlink-change"]);
    await git(symDir, ["commit", "-m", "Commit symlink directly at openspec/changes/symlink-change"]);
    const symSha = await git(symDir, ["rev-parse", "HEAD"]);

    // Unfiltered integration_status against main MUST discover symlink-change and flag it uncertain/unsafe.
    const againstMain = await integrationStatus(new OpenSpecWorkspace(mainDir), { targetRef: "main" });
    const symReport = againstMain.changes?.find(c => c.change_id === "symlink-change");
    assert.ok(symReport, "symlink-change must be discovered rather than silently treated as absent");
    assert.equal(symReport.hasDiscrepancy, true);
    assert.equal(symReport.worktrees.length, 1);
    assert.equal(symReport.worktrees[0].syncState, "uncertain");
    assert.equal(symReport.worktrees[0].contentEquivalence, "unknown");
    assert.equal(symReport.worktrees[0].committed.present, true);
    assert.equal(symReport.worktrees[0].committed.contentDigest, null);
    assert.equal(symReport.worktrees[0].committed.planning.status, "unknown");
    assert.ok(symReport.worktrees[0].notes.some(note => /symlink|non-regular/i.test(note)));

    // Inspecting symSha as the targetRef MUST flag target_tree_unsafe and reject recordVerification.
    const againstSym = await integrationStatus(new OpenSpecWorkspace(mainDir), {
      targetRef: symSha,
      change_id: "symlink-change",
    });
    assert.equal(againstSym.changes![0].target.present, true);
    assert.equal(againstSym.changes![0].target.contentDigest, null);
    assert.ok(againstSym.changes![0].discrepancyKinds.includes("target_tree_unsafe"));

    await assert.rejects(
      () => recordVerification(
        new OpenSpecWorkspace(mainDir),
        {
          targetRef: symSha,
          change_id: "symlink-change",
          outcome: "failed",
          scope: "full",
          summary: "Should fail on symlink change root",
          evidencePaths: [],
        },
        dataDir,
      ),
      /symlink|non-regular|cannot be assessed/i,
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("criss-cross multiple merge bases report mergeBaseAmbiguous and uncertain syncState", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-crisscross-"));
  const b1Dir = join(baseDir, "b1");
  const b2Dir = join(baseDir, "b2");

  try {
    await initGitRepo(b1Dir, "https://github.com/acme/crisscross-demo.git");
    await writeChange(b1Dir, "criss-cross", "# Tasks\n- [ ] 1.1 Base task\n");
    await git(b1Dir, ["add", "."]);
    await git(b1Dir, ["commit", "-m", "Base commit A"]);

    await git(b1Dir, ["worktree", "add", "-b", "b2", b2Dir, "main"]);

    // Diverging commits B1 on main and B2 on b2.
    await writeFile(join(b1Dir, "b1.txt"), "from b1\n");
    await git(b1Dir, ["add", "."]);
    await git(b1Dir, ["commit", "-m", "Commit B1"]);
    const b1Sha = await git(b1Dir, ["rev-parse", "HEAD"]);

    await writeFile(join(b2Dir, "b2.txt"), "from b2\n");
    await git(b2Dir, ["add", "."]);
    await git(b2Dir, ["commit", "-m", "Commit B2"]);
    const b2Sha = await git(b2Dir, ["rev-parse", "HEAD"]);

    // Criss-cross merges: main merges B2 -> M1, b2 merges B1 -> M2.
    await git(b1Dir, ["merge", "--no-ff", "-m", "Merge B2 into main", b2Sha]);
    await git(b2Dir, ["merge", "--no-ff", "-m", "Merge B1 into b2", b1Sha]);

    // Advance b2's change so content differs under ambiguous merge bases.
    await writeFile(join(b2Dir, "openspec", "changes", "criss-cross", "tasks.md"), "# Tasks\n- [x] 1.1 Base task\n");
    await git(b2Dir, ["add", "."]);
    await git(b2Dir, ["commit", "-m", "Update criss-cross task on b2"]);

    const mergeBases = (await git(b1Dir, ["merge-base", "--all", "HEAD", "b2"])).split(/\r?\n/).filter(Boolean);
    assert.equal(mergeBases.length, 2, "Test setup must produce exactly two criss-cross merge bases");

    const res = await integrationStatus(new OpenSpecWorkspace(b1Dir), {
      targetRef: "main",
      change_id: "criss-cross",
    });
    const b2Overview = res.worktrees?.find(wt => wt.branch === "refs/heads/b2");
    assert.ok(b2Overview);
    assert.equal(b2Overview.mergeBaseAmbiguous, true);
    assert.equal(b2Overview.gitAncestry, "diverged");
    assert.ok(res.uncertainties?.some(msg => /Multiple merge bases/i.test(msg)));

    const b2Report = res.changes![0].worktrees.find(wt => wt.branch === "refs/heads/b2");
    assert.ok(b2Report);
    assert.equal(b2Report.mergeBaseAmbiguous, true);
    assert.equal(b2Report.gitAncestry, "diverged");
    assert.equal(b2Report.syncState, "uncertain");
    assert.equal(b2Report.hasDiscrepancy, true);
    assert.ok(b2Report.notes.some(note => /Multiple merge bases/i.test(note)));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("unrelated orphan history and unborn worktree are reported explicitly without failing", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-int-orphan-"));
  const mainDir = join(baseDir, "main");
  const unbornDir = join(baseDir, "unborn");
  const unrelatedDir = join(baseDir, "unrelated");

  try {
    await initGitRepo(mainDir, "https://github.com/acme/orphan-demo.git");
    await writeChange(mainDir, "main-change", "# Tasks\n- [ ] 1.1 Main task\n");
    await git(mainDir, ["add", "."]);
    await git(mainDir, ["commit", "-m", "Main commit"]);

    // 1. Unborn orphan worktree (no commits at all).
    await git(mainDir, ["worktree", "add", "--orphan", "-b", "orphan/unborn", unbornDir]);

    // 2. Unrelated orphan worktree with its own root commit and change.
    await git(mainDir, ["worktree", "add", "--orphan", "-b", "orphan/unrelated", unrelatedDir]);
    await writeChange(unrelatedDir, "unrelated-change", "# Tasks\n- [x] 1.1 Unrelated task\n");
    await git(unrelatedDir, ["add", "."]);
    await git(unrelatedDir, ["commit", "-m", "Unrelated root commit"]);

    const res = await integrationStatus(new OpenSpecWorkspace(mainDir), { targetRef: "main" });

    const unbornOverview = res.worktrees?.find(wt => wt.branch === "refs/heads/orphan/unborn");
    assert.ok(unbornOverview);
    assert.equal(unbornOverview.accessible, true);
    assert.equal(unbornOverview.unborn, true);
    assert.equal(unbornOverview.headCommit, null);
    assert.equal(unbornOverview.gitAncestry, "unknown");
    assert.ok(res.uncertainties?.some(msg => /unborn branch/i.test(msg)));

    const unrelatedOverview = res.worktrees?.find(wt => wt.branch === "refs/heads/orphan/unrelated");
    assert.ok(unrelatedOverview);
    assert.equal(unrelatedOverview.accessible, true);
    assert.equal(unrelatedOverview.unborn, false);
    assert.equal(unrelatedOverview.gitAncestry, "unrelated");
    assert.equal(unrelatedOverview.mergeBase, null);
    assert.equal(unrelatedOverview.mergeBaseAmbiguous, false);

    const unrelatedChange = res.changes?.find(c => c.change_id === "unrelated-change");
    assert.ok(unrelatedChange);
    assert.equal(unrelatedChange.hasDiscrepancy, true);
    const unrelatedWt = unrelatedChange.worktrees.find(wt => wt.branch === "refs/heads/orphan/unrelated");
    assert.ok(unrelatedWt);
    assert.equal(unrelatedWt.gitAncestry, "unrelated");
    assert.equal(unrelatedWt.syncState, "uncertain");
    assert.ok(unrelatedWt.notes.some(note => /no common Git ancestor/i.test(note)));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
