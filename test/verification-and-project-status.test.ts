import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { OpenSpecWorkspace } from "../src/openspec.js";
import type { IntegrationStatusResult } from "../src/integration-status.js";
import {
  recordVerification,
  verificationStatus,
  type RecordVerificationResult,
  type VerificationStatusResult,
} from "../src/verification-status.js";
import { projectStatus, type ProjectStatusResult } from "../src/project-status.js";
import {
  evaluateTargetVerification,
  loadRepositoryAssessments,
  verificationsDirectory,
  type VerificationAssessment,
} from "../src/verification-store.js";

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

test("shared acme/demo scenario over MCP: worker reduced-load assessment does not verify main, project_status separates all four dimensions, unrelated changes and other-owner/demo stay isolated", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-p1-shared-"));
  const dataDir = join(baseDir, "private-data");
  const previousData = process.env.SPECPLANNER_DATA_DIR;
  process.env.SPECPLANNER_DATA_DIR = dataDir;

  const acmeMain = join(baseDir, "acme-demo-main");
  const acmeWorker = join(baseDir, "acme-demo-worker");
  const acmeWebsite = join(baseDir, "acme-demo-website");
  const otherOwnerMain = join(baseDir, "other-owner-demo");

  const server = createServer("<html></html>");
  const client = new Client({ name: "p1-shared-test", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();

  try {
    // 1. acme/demo main: add-selective-ingestion at 7/8 (task 3.2 open).
    await initGitRepo(acmeMain, "https://github.com/acme/demo.git");
    await writeChange(acmeMain, "add-selective-ingestion", SELECTIVE_TASKS_TARGET);
    await git(acmeMain, ["add", "."]);
    await git(acmeMain, ["commit", "-m", "Add selective ingestion change (7/8)"]);
    const mainSha = await git(acmeMain, ["rev-parse", "HEAD"]);

    // 2. Worker worktree: task 3.2 checked (8/8) + reduced-load verification.md.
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

    // 3. Unrelated newer website worktree with its own newer change and verification evidence.
    await git(acmeMain, ["worktree", "add", "-b", "feat/website-refresh", acmeWebsite, "main"]);
    await writeChange(acmeWebsite, "update-website-copy", "# Tasks\n- [x] 1.1 Refresh landing page headline\n", {
      "verification.md": "# Verification\nWebsite copy reviewed.\n",
    });
    await git(acmeWebsite, ["add", "."]);
    await git(acmeWebsite, ["commit", "-m", "Newer unrelated website task"], {
      GIT_AUTHOR_DATE: "2026-12-15T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-12-15T12:00:00Z",
    });
    const websiteSha = await git(acmeWebsite, ["rev-parse", "HEAD"]);

    // 4. Separate repository with same repo name (other-owner/demo), 8/8 complete + verified on its main.
    await initGitRepo(otherOwnerMain, "https://github.com/other-owner/demo.git");
    await writeChange(otherOwnerMain, "add-selective-ingestion", SELECTIVE_TASKS_WORKER, {
      "verification.md": "# Verification\nFull verification on other-owner/demo main.\n",
    });
    await git(otherOwnerMain, ["add", "."]);
    await git(otherOwnerMain, ["commit", "-m", "Other owner demo commit"]);

    await server.connect(st);
    await client.connect(ct);

    // Discover P1 tools and verify exact MCP annotations.
    const { tools } = await client.listTools();
    const recTool = tools.find(item => item.name === "record_verification");
    const verTool = tools.find(item => item.name === "verification_status");
    const projTool = tools.find(item => item.name === "project_status");
    assert.ok(recTool, "record_verification must be discoverable via MCP");
    assert.ok(verTool, "verification_status must be discoverable via MCP");
    assert.ok(projTool, "project_status must be discoverable via MCP");
    assert.equal(recTool.annotations?.readOnlyHint, false);
    assert.equal(recTool.annotations?.destructiveHint, false);
    assert.equal(verTool.annotations?.readOnlyHint, true);
    assert.equal(verTool.annotations?.destructiveHint, false);
    assert.equal(projTool.annotations?.readOnlyHint, true);
    assert.equal(projTool.annotations?.destructiveHint, false);

    const callTool = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, undefined, JSON.stringify(response));
      return (response.structuredContent as { result: T }).result;
    };

    // Snapshot pre-call Git state across all checkouts to verify zero repository mutations.
    const acmeRefsBefore = await git(acmeMain, ["show-ref"]);
    const acmeStatusBefore = await git(acmeMain, ["status", "--porcelain"]);
    const workerStatusBefore = await git(acmeWorker, ["status", "--porcelain"]);

    // Record worker reduced-load assessment on workerSha from the worker worktree.
    const workerRecorded = await callTool<RecordVerificationResult>("record_verification", {
      workspacePath: acmeWorker,
      targetRef: "feat/selective-ingestion",
      change_id: "add-selective-ingestion",
      task_id: "3.2",
      outcome: "verified",
      scope: "partial",
      scopeNote: "reduced_load",
      summary: "Backpressure check passed on worker branch under reduced load only.",
      evidencePaths: ["verification.md"],
      checks: [{ name: "backpressure-reduced-load", status: "passed", detail: "10% load profile only" }],
    });
    assert.equal(workerRecorded.recorded, true);
    assert.equal(workerRecorded.project, "acme/demo");
    assert.equal(workerRecorded.target.commit, workerSha);
    assert.equal(workerRecorded.effectiveTargetStatus, "partial");
    assert.equal(workerRecorded.targetVerified, false);
    assert.equal(workerRecorded.fullAcceptanceMet, false);
    assert.match(workerRecorded.authority, /never executes repository code/i);

    // Record full verified assessments on unrelated website change AND other-owner/demo to test strict isolation.
    await callTool<RecordVerificationResult>("record_verification", {
      workspacePath: acmeWebsite,
      targetRef: websiteSha,
      change_id: "update-website-copy",
      outcome: "verified",
      scope: "full",
      summary: "Verified website copy change on feature branch.",
      evidencePaths: ["verification.md"],
    });
    await callTool<RecordVerificationResult>("record_verification", {
      workspacePath: otherOwnerMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
      outcome: "verified",
      scope: "full",
      summary: "Full verification on other-owner/demo main.",
      evidencePaths: ["verification.md"],
    });

    // Verify assessments were stored strictly outside the Git repos under dataDir.
    const storedFiles = await readdir(verificationsDirectory(dataDir, workerRecorded.repository.id));
    assert.equal(storedFiles.filter(name => name.endsWith(".json")).length, 2);
    assert.equal(await git(acmeMain, ["show-ref"]), acmeRefsBefore);
    assert.equal(await git(acmeMain, ["status", "--porcelain"]), acmeStatusBefore);
    assert.equal(await git(acmeWorker, ["status", "--porcelain"]), workerStatusBefore);

    // Check verification_status on acme/demo main for task 3.2: MUST stay unverified!
    const verTask = await callTool<VerificationStatusResult>("verification_status", {
      workspacePath: acmeMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
      task_id: "3.2",
    });
    assert.equal(verTask.project, "acme/demo");
    assert.equal(verTask.target.commit, mainSha);
    assert.equal(verTask.change_id, "add-selective-ingestion");
    assert.equal(verTask.task_id, "3.2");
    assert.equal(verTask.targetChange?.taskFoundInTarget, true);
    assert.equal(verTask.targetChange?.taskCheckedInTarget, false);
    assert.equal(verTask.verification?.targetStatus, "unverified");
    assert.equal(verTask.verification?.targetVerified, false);
    assert.equal(verTask.verification?.fullAcceptanceMet, false);
    assert.equal(verTask.verification?.latestTargetAssessment, null);
    assert.equal(verTask.otherCommitAssessments?.length, 1);
    assert.equal(verTask.otherCommitAssessments![0].targetCommit, workerSha);
    assert.equal(verTask.otherCommitAssessments![0].gitAncestry, "ahead_of_target");
    assert.equal(verTask.otherCommitAssessments![0].scope, "partial");
    assert.equal(verTask.otherCommitAssessments![0].scopeNote, "reduced_load");
    assert.match(verTask.otherCommitAssessments![0].caveat, /never verify target\.commit/i);
    assert.deepEqual(verTask.candidateEvidence?.files, []);
    assert.ok(!JSON.stringify(verTask).includes("update-website-copy"));
    assert.ok(!JSON.stringify(verTask).includes("other-owner"));

    // Check integration_status on acme/demo main: MUST remain unverified!
    const intStatus = await callTool<IntegrationStatusResult>("integration_status", {
      workspacePath: acmeMain,
      targetRef: "main",
      change_id: "add-selective-ingestion",
    });
    assert.equal(intStatus.changes![0].verification.targetStatus, "unverified");
    assert.equal(intStatus.changes![0].verification.otherCommitAssessmentCount, 1);

    // Check project_status on acme/demo main: separates all 4 dimensions, isolates other-owner/demo and update-website-copy.
    const proj = await callTool<ProjectStatusResult>("project_status", {
      workspacePath: acmeMain,
      targetRef: "main",
    });
    assert.equal(proj.project, "acme/demo");
    assert.equal(proj.target.commit, mainSha);
    assert.equal(proj.unchanged, false);
    assert.equal(proj.summary?.activeChangesTotal, 2);
    assert.equal(proj.summary?.changesWithIntegrationDiscrepancies, 2);
    assert.equal(proj.summary?.changesByVerificationStatus.verified, 0);
    assert.equal(proj.summary?.changesByVerificationStatus.unverified, 2);
    assert.equal(proj.summary?.changesFullyMatchedAndVerified, 0);
    assert.ok(!JSON.stringify(proj).includes("other-owner"));

    const selective = proj.changes!.find(item => item.change_id === "add-selective-ingestion")!;
    assert.ok(selective, "add-selective-ingestion entry must be present");
    assert.equal("done" in selective, false);
    // Dimension 1: target planning & tasks
    assert.equal(selective.target.present, true);
    assert.equal(selective.target.planning.status, "complete");
    assert.deepEqual(selective.target.tasks, { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 });
    // Dimension 2: cross-worktree Git integration
    assert.equal(selective.integration.hasDiscrepancy, true);
    assert.deepEqual(selective.integration.discrepancyKinds, ["ahead_of_target", "task_mismatch"]);
    assert.equal(selective.integration.unintegratedWorktrees, 1);
    assert.equal(selective.integration.divergedWorktrees, 0);
    assert.equal(selective.integration.dirtyWorktrees, 0);
    assert.deepEqual(selective.integration.differingTaskIds, ["3.2"]);
    assert.equal(selective.integration.worktrees.length, 1);
    assert.equal(selective.integration.worktrees[0].worktreePath, await realpath(acmeWorker));
    assert.deepEqual(selective.integration.worktrees[0].committedTasks, { status: "complete", checked: 8, total: 8, remaining: 0, unreadable: 0 });
    // Dimension 3: content equivalence
    assert.equal(selective.contentEquivalence.differentWorktrees, 1);
    assert.equal(selective.contentEquivalence.identicalWorktrees, 2);
    // Dimension 4: target verification
    assert.equal(selective.verification.targetStatus, "unverified");
    assert.equal(selective.verification.targetVerified, false);
    assert.equal(selective.verification.fullAcceptanceMet, false);
    assert.equal(selective.verification.latestTargetAssessment, null);
    assert.equal(selective.verification.otherCommitAssessmentCount, 1);
    assert.equal(selective.verification.hasCandidateEvidence, false);
    assert.equal(selective.verification.targetCandidateEvidenceCount, 0);
    assert.equal(selective.verification.otherCommitCandidateEvidenceCount, 1);

    // Unrelated update-website-copy is a separate entry and does not contaminate add-selective-ingestion.
    const website = proj.changes!.find(item => item.change_id === "update-website-copy")!;
    assert.ok(website, "update-website-copy entry must be present separately");
    assert.equal(website.target.present, false);
    assert.equal(website.verification.targetStatus, "unverified");
    assert.equal(website.verification.otherCommitAssessmentCount, 1);

    // Separate repository other-owner/demo reports its own verified status independently.
    const otherProj = await callTool<ProjectStatusResult>("project_status", {
      workspacePath: otherOwnerMain,
      targetRef: "main",
      includeMatched: true,
    });
    assert.equal(otherProj.project, "other-owner/demo");
    assert.equal(otherProj.summary?.changesByVerificationStatus.verified, 1);
    assert.equal(otherProj.summary?.changesFullyMatchedAndVerified, 1);
    assert.equal(otherProj.changes![0].verification.targetStatus, "verified");
    assert.equal(otherProj.changes![0].verification.fullAcceptanceMet, true);

    // Final check: zero Git mutations anywhere.
    assert.equal(await git(acmeMain, ["show-ref"]), acmeRefsBefore);
    assert.equal(await git(acmeMain, ["status", "--porcelain"]), acmeStatusBefore);
    assert.equal(await git(acmeWorker, ["status", "--porcelain"]), workerStatusBefore);
  } finally {
    await client.close();
    await server.close();
    if (previousData === undefined) delete process.env.SPECPLANNER_DATA_DIR;
    else process.env.SPECPLANNER_DATA_DIR = previousData;
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("exact target-commit verification transitions (partial, failed, inconclusive, task-scoped, full verified) and staleness on commit or OpenSpec changes", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-p1-states-"));
  const dataDir = join(baseDir, "data");
  const repoDir = join(baseDir, "repo");
  const divergedDir = join(baseDir, "diverged");

  try {
    await initGitRepo(repoDir, "https://github.com/acme/demo.git");
    await writeChange(repoDir, "add-selective-ingestion", SELECTIVE_TASKS_WORKER, {
      "verification.md": "# Verification\nFull load backpressure test log.\n",
    });
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Commit T1 with verification.md"]);
    const t1 = await git(repoDir, ["rev-parse", "HEAD"]);

    // Diverged branch off T1 to test diverged commit ancestry reporting.
    await git(repoDir, ["worktree", "add", "-b", "feat/diverged-check", divergedDir, "main"]);
    await writeFile(join(divergedDir, "openspec", "changes", "add-selective-ingestion", "verification.md"), "# Diverged verification\n");
    await git(divergedDir, ["add", "."]);
    await git(divergedDir, ["commit", "-m", "Diverged commit"]);
    const divSha = await git(divergedDir, ["rev-parse", "HEAD"]);

    const ws = new OpenSpecWorkspace(repoDir);
    const { integrationStatus } = await import("../src/integration-status.js");

    // 0. Candidate evidence file alone leaves targetStatus="unverified" and appears as unassessed hint.
    const initial = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(initial.verification?.targetStatus, "unverified");
    assert.equal(initial.verification?.targetVerified, false);
    assert.equal(initial.verification?.fullAcceptanceMet, false);
    assert.deepEqual(initial.candidateEvidence?.files, ["verification.md"]);
    assert.match(initial.candidateEvidence?.note ?? "", /unassessed/i);

    // 1. Partial (reduced_load) on T1: verification_status -> partial (fullAcceptanceMet=false), integration_status -> unverified.
    await recordVerification(ws, {
      targetRef: "main",
      change_id: "add-selective-ingestion",
      outcome: "verified",
      scope: "partial",
      scopeNote: "reduced_load",
      summary: "Reduced load passed on T1.",
      evidencePaths: ["verification.md"],
    }, dataDir);

    const afterPartial = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterPartial.verification?.targetStatus, "partial");
    assert.equal(afterPartial.verification?.targetVerified, false);
    assert.equal(afterPartial.verification?.fullAcceptanceMet, false);
    assert.equal(afterPartial.verification?.latestTargetAssessment?.scopeNote, "reduced_load");

    const intPartial = await integrationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(intPartial.changes![0].verification.targetStatus, "unverified");
    assert.equal(intPartial.changes![0].verification.latestTargetAssessment?.scope, "partial");

    // 2. Failed on T1 (empty evidencePaths allowed for failed).
    await recordVerification(ws, {
      targetRef: "main",
      change_id: "add-selective-ingestion",
      outcome: "failed",
      scope: "full",
      summary: "Full-load backpressure limit failed under 100% load.",
      evidencePaths: [],
    }, dataDir);
    const afterFailed = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterFailed.verification?.targetStatus, "failed");
    assert.equal(afterFailed.verification?.targetVerified, false);
    assert.equal(afterFailed.verification?.fullAcceptanceMet, false);

    // 3. Inconclusive on T1.
    await recordVerification(ws, {
      targetRef: "main",
      change_id: "add-selective-ingestion",
      outcome: "inconclusive",
      scope: "full",
      summary: "Load generator timed out before completing run.",
      evidencePaths: ["verification.md"],
    }, dataDir);
    const afterInconclusive = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterInconclusive.verification?.targetStatus, "inconclusive");
    assert.equal(afterInconclusive.verification?.targetVerified, false);

    // 4. Task-level full verified on T1 for task "3.2" verifies task "3.2" ONLY, not the whole change.
    await recordVerification(ws, {
      targetRef: "main",
      change_id: "add-selective-ingestion",
      task_id: "3.2",
      outcome: "verified",
      scope: "full",
      summary: "Task 3.2 full-load check passed on T1.",
      evidencePaths: ["verification.md"],
    }, dataDir);

    const taskVerified = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion", task_id: "3.2" }, dataDir);
    assert.equal(taskVerified.verification?.targetStatus, "verified");
    assert.equal(taskVerified.verification?.targetVerified, true);
    assert.equal(taskVerified.verification?.fullAcceptanceMet, true);

    const changeStillInconclusive = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(changeStillInconclusive.verification?.targetStatus, "inconclusive");
    assert.equal(changeStillInconclusive.verification?.targetTaskAssessmentsCount, 1);
    assert.equal(changeStillInconclusive.targetTaskAssessments?.length, 1);
    assert.equal(changeStillInconclusive.targetTaskAssessments![0].task_id, "3.2");

    // 5. Full change-level verified on T1 -> verified across verification_status, integration_status, and project_status.
    await recordVerification(ws, {
      targetRef: "main",
      change_id: "add-selective-ingestion",
      outcome: "verified",
      scope: "full",
      summary: "Full-scope verification passed on T1.",
      evidencePaths: ["verification.md"],
      checks: [{ name: "npm test", status: "passed" }],
    }, dataDir);

    const verifiedT1 = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(verifiedT1.verification?.targetStatus, "verified");
    assert.equal(verifiedT1.verification?.targetVerified, true);
    assert.equal(verifiedT1.verification?.fullAcceptanceMet, true);
    assert.equal(verifiedT1.verification?.latestTargetAssessment?.targetCommit, t1);

    // Conditional reuse via knownRevision returns compact unchanged response.
    const reused = await verificationStatus(
      ws,
      { targetRef: "main", change_id: "add-selective-ingestion", knownRevision: verifiedT1.revision },
      dataDir,
    );
    assert.equal(reused.unchanged, true);
    assert.equal(reused.revision, verifiedT1.revision);
    assert.equal(reused.verification, undefined);

    const intVerified = await integrationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(intVerified.changes![0].verification.targetStatus, "verified");
    assert.equal(intVerified.changes![0].verification.latestTargetAssessment?.targetCommit, t1);

    // Also record an assessment on the diverged branch commit.
    await recordVerification(new OpenSpecWorkspace(divergedDir), {
      targetRef: divSha,
      change_id: "add-selective-ingestion",
      outcome: "verified",
      scope: "full",
      summary: "Verified on diverged commit.",
      evidencePaths: ["verification.md"],
    }, dataDir);

    // 6. Advance main to T2 (non-OpenSpec edit only -> identical contentDigest, different targetCommit).
    await writeFile(join(repoDir, "README.md"), "Updated readme on T2.\n");
    await git(repoDir, ["add", "README.md"]);
    await git(repoDir, ["commit", "-m", "Advance main to T2"]);
    const t2 = await git(repoDir, ["rev-parse", "HEAD"]);
    assert.notEqual(t2, t1);

    const afterAdvance = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterAdvance.target.commit, t2);
    assert.equal(afterAdvance.verification?.targetStatus, "unverified");
    assert.equal(afterAdvance.verification?.targetVerified, false);
    assert.equal(afterAdvance.verification?.fullAcceptanceMet, false);
    const t1Entry = afterAdvance.otherCommitAssessments!.find(a => a.targetCommit === t1 && a.task_id === null && a.scope === "full" && a.outcome === "verified");
    assert.ok(t1Entry, "Prior T1 full assessment must appear in otherCommitAssessments");
    assert.equal(t1Entry.gitAncestry, "merged_ancestor");
    assert.equal(t1Entry.contentDigestMatchesTarget, true);
    assert.match(t1Entry.caveat, /even though OpenSpec change files match/i);
    const divEntry = afterAdvance.otherCommitAssessments!.find(a => a.targetCommit === divSha);
    assert.ok(divEntry, "Diverged assessment must appear in otherCommitAssessments");
    assert.equal(divEntry.gitAncestry, "diverged");
    assert.equal(divEntry.contentDigestMatchesTarget, false);

    // 7. Advance main to T3 changing OpenSpec content -> contentDigestMatchesTarget becomes false for T1.
    await writeFile(join(repoDir, "openspec", "changes", "add-selective-ingestion", "tasks.md"), SELECTIVE_TASKS_TARGET);
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Edit tasks.md on T3"]);
    const afterOpenSpecEdit = await verificationStatus(ws, { targetRef: "main", change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterOpenSpecEdit.verification?.targetStatus, "unverified");
    const t1AfterEdit = afterOpenSpecEdit.otherCommitAssessments!.find(a => a.targetCommit === t1 && a.outcome === "verified" && a.scope === "full" && a.task_id === null)!;
    assert.equal(t1AfterEdit.contentDigestMatchesTarget, false);

    // 8. Tampered/stale changeContentDigest on same commit is rejected as stale (never verified).
    const t3 = await git(repoDir, ["rev-parse", "HEAD"]);
    const recT3 = await recordVerification(ws, {
      targetRef: t3,
      change_id: "add-selective-ingestion",
      outcome: "verified",
      scope: "full",
      summary: "Verified on T3.",
      evidencePaths: ["verification.md"],
    }, dataDir);
    const storedPath = join(verificationsDirectory(dataDir, recT3.repository.id), `${recT3.assessment.id}.json`);
    const stored = JSON.parse(await readFile(storedPath, "utf8")) as { changeContentDigest: string };
    stored.changeContentDigest = "0".repeat(64);
    await writeFile(storedPath, JSON.stringify(stored, null, 2));

    const afterDigestMismatch = await verificationStatus(ws, { targetRef: t3, change_id: "add-selective-ingestion" }, dataDir);
    assert.equal(afterDigestMismatch.verification?.targetStatus, "unverified");
    assert.ok(afterDigestMismatch.uncertainties?.some(msg => /did not match the current OpenSpec content digest/i.test(msg)));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("target without checked-out worktree, project_status includeMatched/bounds/knownRevision, and invalid inputs/evidence/symlink rejection", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-p1-bounds-"));
  const dataDir = join(baseDir, "data");
  const previousData = process.env.SPECPLANNER_DATA_DIR;
  process.env.SPECPLANNER_DATA_DIR = dataDir;

  const repoDir = join(baseDir, "repo");
  const nonGitDir = join(baseDir, "non-git");
  const fakeGitDir = join(baseDir, "fake-git");

  const server = createServer("<html></html>", undefined, new OpenSpecWorkspace(repoDir));
  const client = new Client({ name: "p1-bounds-test", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();

  try {
    await mkdir(nonGitDir, { recursive: true });
    await mkdir(join(fakeGitDir, ".git"), { recursive: true });

    await initGitRepo(repoDir, "https://github.com/acme/demo.git");
    await writeChange(repoDir, "change-verified", "# Tasks\n- [x] 1.1 Ready task\n", {
      "verification.md": "# Verification\nVerified.\n",
    });
    await writeChange(repoDir, "change-open", "# Tasks\n- [ ] 1.1 Open task\n- [ ] 1.2 Second open\n");
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Base release target"]);
    await git(repoDir, ["branch", "release-target"]);
    const releaseSha = await git(repoDir, ["rev-parse", "release-target"]);

    // Switch checkout onto a worker branch so release-target has NO checked-out worktree.
    await git(repoDir, ["checkout", "-b", "feat/worker"]);
    await writeChange(repoDir, "change-open", "# Tasks\n- [x] 1.1 Open task\n- [x] 1.2 Second open\n");
    // Also create a change with a committed symlink blob (mode 120000) to test symlink evidence rejection.
    await writeChange(repoDir, "change-symlink", "# Tasks\n- [x] 1.1 Symlink check\n");
    await symlink("/etc/hosts", join(repoDir, "openspec", "changes", "change-symlink", "verification.md"));
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Worker commit"]);
    // Remove symlink from working tree so OpenSpecWorkspace.checkTree() passes while worker HEAD still holds symlink blob.
    await rm(join(repoDir, "openspec", "changes", "change-symlink", "verification.md"));
    const workerSha = await git(repoDir, ["rev-parse", "HEAD"]);

    await server.connect(st);
    await client.connect(ct);

    const ws = new OpenSpecWorkspace(repoDir);

    // 1. Target without checked-out worktree: record_verification + verification_status + project_status work by branch AND SHA.
    const recNoWt = await recordVerification(ws, {
      targetRef: "release-target",
      change_id: "change-verified",
      outcome: "verified",
      scope: "full",
      summary: "Verified release-target without checked-out worktree.",
      evidencePaths: ["verification.md"],
    }, dataDir);
    assert.equal(recNoWt.target.commit, releaseSha);
    assert.equal(recNoWt.targetVerified, true);

    const verBySha = await verificationStatus(ws, { targetRef: releaseSha, change_id: "change-verified" }, dataDir);
    assert.equal(verBySha.target.fullRef, null);
    assert.equal(verBySha.target.commit, releaseSha);
    assert.equal(verBySha.verification?.targetStatus, "verified");

    // 2. project_status includeMatched=false omits clean matched+verified change; includeMatched=true includes it.
    const projDefault = await projectStatus(ws, { targetRef: "release-target" }, dataDir);
    assert.deepEqual(projDefault.target.checkedOutInWorktrees, []);
    assert.equal(projDefault.summary?.changesFullyMatchedAndVerified, 1);
    assert.equal(projDefault.omissions?.matchedChangesOmitted, 1);
    assert.ok(!projDefault.changes!.some(c => c.change_id === "change-verified"));
    assert.ok(projDefault.changes!.some(c => c.change_id === "change-open"));

    const projWithMatched = await projectStatus(ws, { targetRef: "release-target", includeMatched: true }, dataDir);
    assert.equal(projWithMatched.omissions?.matchedChangesOmitted, 0);
    assert.ok(projWithMatched.changes!.some(c => c.change_id === "change-verified"));

    // Bounded maxChanges=1 and maxTaskDiffs=1 report exact omissions.
    const projBounded = await projectStatus(ws, {
      targetRef: "release-target",
      includeMatched: true,
      maxChanges: 1,
      maxTaskDiffs: 1,
    }, dataDir);
    assert.equal(projBounded.changes?.length, 1);
    assert.equal(projBounded.omissions?.changesTruncated, 2);
    assert.equal(projBounded.changes![0].change_id, "change-open");
    assert.deepEqual(projBounded.changes![0].integration.differingTaskIds, ["1.1"]);
    assert.equal(projBounded.changes![0].integration.omittedDifferingTaskIds, 1);

    // project_status knownRevision returns unchanged=true shortcut.
    const projCached = await projectStatus(ws, {
      targetRef: "release-target",
      knownRevision: projDefault.revision,
    }, dataDir);
    assert.equal(projCached.unchanged, true);
    assert.equal(projCached.revision, projDefault.revision);
    assert.equal(projCached.changes, undefined);

    // 3. Reject missing/null workspacePath on all 3 P1 MCP tools even when server has a default workspace.
    for (const [toolName, extraArgs] of [
      ["record_verification", { targetRef: "release-target", change_id: "change-verified", outcome: "verified", scope: "full", summary: "x", evidencePaths: ["verification.md"] }],
      ["verification_status", { targetRef: "release-target", change_id: "change-verified" }],
      ["project_status", { targetRef: "release-target" }],
    ] as const) {
      const omitted = await client.callTool({ name: toolName, arguments: { ...extraArgs } });
      assert.equal(omitted.isError, true, `${toolName} must reject omitted workspacePath`);
      const nullWs = await client.callTool({ name: toolName, arguments: { workspacePath: null, ...extraArgs } });
      assert.equal(nullWs.isError, true, `${toolName} must reject null workspacePath`);
      const nonGit = await client.callTool({ name: toolName, arguments: { workspacePath: nonGitDir, ...extraArgs } });
      assert.equal(nonGit.isError, true, `${toolName} must reject non-Git workspacePath`);
      const fakeGit = await client.callTool({ name: toolName, arguments: { workspacePath: fakeGitDir, ...extraArgs } });
      assert.equal(fakeGit.isError, true, `${toolName} must reject fake .git workspacePath`);
      const badRef = await client.callTool({ name: toolName, arguments: { workspacePath: repoDir, ...extraArgs, targetRef: "--all" } });
      assert.equal(badRef.isError, true, `${toolName} must reject unsafe targetRef`);
    }

    // 4. Reject invalid evidence paths, traversal, missing evidence, symlink blob, missing change, and empty evidence on verified.
    for (const badEvidence of [
      ["../change-open/tasks.md"],
      ["/etc/hosts"],
      ["openspec/changes/change-verified/verification.md"],
      ["does-not-exist.md"],
      ["sub\\file.md"],
      [],
    ]) {
      await assert.rejects(
        () => recordVerification(ws, {
          targetRef: "release-target",
          change_id: "change-verified",
          outcome: "verified",
          scope: "full",
          summary: "Should fail",
          evidencePaths: badEvidence,
        }, dataDir),
        `Expected evidencePaths=${JSON.stringify(badEvidence)} to be rejected`,
      );
    }

    // Symlink blob committed in workerSha's change-symlink tree is rejected.
    await assert.rejects(
      () => recordVerification(ws, {
        targetRef: workerSha,
        change_id: "change-symlink",
        outcome: "verified",
        scope: "full",
        summary: "Symlink evidence must fail",
        evidencePaths: ["verification.md"],
      }, dataDir),
      /symlink|non-regular|cannot be assessed/i,
    );

    // Missing change in targetCommit is rejected.
    await assert.rejects(
      () => recordVerification(ws, {
        targetRef: "release-target",
        change_id: "non-existent-change",
        outcome: "failed",
        scope: "full",
        summary: "Missing change must fail",
        evidencePaths: [],
      }, dataDir),
      /does not exist/i,
    );
  } finally {
    await client.close();
    await server.close();
    if (previousData === undefined) delete process.env.SPECPLANNER_DATA_DIR;
    else process.env.SPECPLANNER_DATA_DIR = previousData;
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("concurrent record_verification writes serialize cleanly with monotonic sequences and sequence beats clock step-back", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "specplanner-p1-concurrency-"));
  const dataDir = join(baseDir, "private-data");
  const repoDir = join(baseDir, "repo");

  try {
    await initGitRepo(repoDir, "https://github.com/acme/concurrency-demo.git");
    await writeChange(repoDir, "change-clock", "# Tasks\n- [x] 1.1 Verify ordering\n", {
      "verification.md": "# Verification\nEvidence.\n",
    });
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "Add change-clock"]);
    const headSha = await git(repoDir, ["rev-parse", "HEAD"]);
    const ws = new OpenSpecWorkspace(repoDir);

    // 1. Concurrent record_verification writes must serialize under the repository lock with unique sequences 1..6.
    const concurrentResults = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        recordVerification(
          ws,
          {
            targetRef: headSha,
            change_id: "change-clock",
            outcome: "inconclusive",
            scope: "full",
            summary: `Concurrent assessment #${index + 1}`,
            evidencePaths: ["verification.md"],
          },
          dataDir,
        ),
      ),
    );
    assert.equal(concurrentResults.length, 6);
    const repoId = concurrentResults[0].repository.id;
    const loadedConcurrent = await loadRepositoryAssessments(dataDir, repoId);
    assert.equal(loadedConcurrent.uncertainties.length, 0);
    assert.equal(loadedConcurrent.assessments.length, 6);
    const sequences = loadedConcurrent.assessments.map(item => item.sequence).sort((a, b) => a - b);
    assert.deepEqual(sequences, [1, 2, 3, 4, 5, 6]);

    // Lock directory and temporary files must not linger after writes complete.
    const storeDir = verificationsDirectory(dataDir, repoId);
    const dirEntries = await readdir(storeDir);
    assert.ok(!dirEntries.some(name => name.endsWith(".tmp") || name.includes("lock")));

    // 2. Clock step-back (NTP): seq 2 'failed' with an earlier timestamp MUST beat seq 1 'verified' with a later timestamp.
    const clockDataDir = join(baseDir, "clock-data");
    const first = await recordVerification(
      ws,
      {
        targetRef: headSha,
        change_id: "change-clock",
        outcome: "verified",
        scope: "full",
        summary: "Initial full verified run (seq 1).",
        evidencePaths: ["verification.md"],
      },
      clockDataDir,
    );
    const second = await recordVerification(
      ws,
      {
        targetRef: headSha,
        change_id: "change-clock",
        outcome: "failed",
        scope: "full",
        summary: "Subsequent failing re-check after clock step-back (seq 2).",
        evidencePaths: ["verification.md"],
      },
      clockDataDir,
    );

    const clockStoreDir = verificationsDirectory(clockDataDir, first.repository.id);
    const firstPath = join(clockStoreDir, `${first.assessment.id}.json`);
    const secondPath = join(clockStoreDir, `${second.assessment.id}.json`);
    const firstStored = JSON.parse(await readFile(firstPath, "utf8")) as VerificationAssessment;
    const secondStored = JSON.parse(await readFile(secondPath, "utf8")) as VerificationAssessment;
    assert.equal(firstStored.sequence, 1);
    assert.equal(secondStored.sequence, 2);

    // Simulate system clock stepping backwards by 5 minutes between seq 1 and seq 2.
    firstStored.assessedAt = "2026-12-19T12:00:00.000Z";
    secondStored.assessedAt = "2026-12-19T11:55:00.000Z";
    await writeFile(firstPath, JSON.stringify(firstStored, null, 2));
    await writeFile(secondPath, JSON.stringify(secondStored, null, 2));

    const status = await verificationStatus(ws, { targetRef: headSha, change_id: "change-clock" }, clockDataDir);
    assert.equal(status.verification?.targetStatus, "failed");
    assert.equal(status.verification?.targetVerified, false);
    assert.equal(status.verification?.fullAcceptanceMet, false);
    assert.equal(status.verification?.latestTargetAssessment?.id, second.assessment.id);

    // Defensive sort inside evaluateTargetVerification when passed unsorted assessments directly.
    const directEval = evaluateTargetVerification({
      assessments: [firstStored, secondStored],
      repositoryId: first.repository.id,
      targetCommit: headSha,
      change_id: "change-clock",
      task_id: null,
      targetChangePresent: true,
      targetContentDigest: firstStored.changeContentDigest,
    });
    assert.equal(directEval.targetStatus, "failed");
    assert.equal(directEval.targetVerified, false);
    assert.equal(directEval.latestTargetAssessment?.id, second.assessment.id);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
