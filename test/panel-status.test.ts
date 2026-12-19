import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { IntegrationStatusResult } from "../src/integration-status.js";
import { connectOrca, orcaClient } from "../src/orca-client.js";
import type { OrcaFrame, OrcaHost, OrcaRequestContext, OrcaWorker, OrcaWorkspace } from "../src/orca-contract.js";
import activate, { deactivate } from "../src/orca-worker.js";
import type { ProjectStatusResult } from "../src/project-status.js";
import { createServer } from "../src/server.js";
import {
  buildProjectStatusView,
  buildRecordVerificationPayload,
  buildSelectedChangeDetailView,
  createEmptySelectedDetailState,
  createInitialRecordVerificationFormState,
  mergeIntegrationStatusResponse,
  mergeProjectStatusResponse,
  mergeVerificationStatusResponse,
  normalizeTargetRef,
  parseEvidencePaths,
  shouldFollowUpSelectedDetail,
  statusPanelMode,
} from "../src/status-model.js";
import type { RecordVerificationResult, VerificationStatusResult } from "../src/verification-status.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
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
      LC_ALL: "C",
    },
  });
  return stdout.trim();
}

async function writeChangeFiles(
  repoRoot: string,
  id: string,
  options: { task32Done: boolean; extraFiles?: Record<string, string> },
) {
  const base = join(repoRoot, "openspec", "changes", id);
  await mkdir(join(base, "specs", "ingestion"), { recursive: true });
  await writeFile(join(base, ".openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-19\n");
  await writeFile(join(base, "proposal.md"), `# Proposal: ${id}\n\nSelective ingestion.\n`);
  await writeFile(join(base, "design.md"), `# Design: ${id}\n\nKeep target verification separate.\n`);
  await writeFile(
    join(base, "specs", "ingestion", "spec.md"),
    "# Ingestion\n\n## ADDED Requirements\n\n### Requirement: Selective ingestion\nSystem SHALL filter inputs.\n",
  );
  const taskLines = [
    "# Tasks",
    "",
    "- [x] 1.1 Define filter contract",
    "- [x] 1.2 Add parser",
    "- [x] 2.1 Wire pipeline",
    "- [x] 2.2 Add metrics",
    "- [x] 2.3 Handle backpressure",
    "- [x] 3.1 Add unit tests",
    `- [${options.task32Done ? "x" : " "}] 3.2 Run full-load soak check`,
    "- [x] 3.3 Update docs",
    "",
  ];
  await writeFile(join(base, "tasks.md"), taskLines.join("\n"));
  for (const [rel, body] of Object.entries(options.extraFiles ?? {})) {
    const dest = join(base, rel);
    await mkdir(join(dest, ".."), { recursive: true });
    await writeFile(dest, body);
  }
}

const context = (id: string): OrcaRequestContext => ({ panel: { id }, signal: new AbortController().signal });

function storageFixture() {
  const values = new Map<string, unknown>();
  return {
    async get(key: string) { return values.get(key); },
    async set(key: string, value: unknown) { values.set(key, value); },
  };
}

function hostFixture(workspaces: OrcaWorkspace[], selected = workspaces[0]?.id) {
  const state: { selected: string | undefined; workspaces: OrcaWorkspace[] } = { selected, workspaces };
  const host: OrcaHost = {
    call: (async (name: string) =>
      name === "workspace.readContext"
        ? { workspaceId: state.selected }
        : { workspaces: state.workspaces, truncated: false }) as OrcaHost["call"],
  };
  return { host, state };
}

function frameFor(
  request: (name: string, input: unknown, context: OrcaRequestContext) => Promise<unknown>,
  id: string,
): OrcaFrame {
  return {
    plugin: {
      async request(name, input) {
        assert.ok(Buffer.byteLength(JSON.stringify(input)) < 64 * 1024, "Orca request limit");
        const response = await request(name, input, context(id));
        assert.ok(Buffer.byteLength(JSON.stringify(response)) < 1024 * 1024, "Orca response limit");
        return response;
      },
    },
    on: () => ({ dispose() {} }),
  };
}

test("MCP tool registration publishes ['model', 'app'] visibility for all four status and verification tools", async () => {
  const server = createServer("<!doctype html><title>SpecPlanner</title>");
  const client = new Client({ name: "specplanner-visibility-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    for (const name of ["integration_status", "verification_status", "record_verification", "project_status"]) {
      const tool = tools.find(item => item.name === name);
      assert.ok(tool, `${name} must be discoverable`);
      const visibility = (tool._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility ?? [];
      assert.ok(visibility.includes("model"), `${name} must remain model-visible`);
      assert.ok(visibility.includes("app"), `${name} must be app-visible for panels`);
      assert.deepEqual(visibility, ["model", "app"]);
    }
    const propose = tools.find(item => item.name === "propose_board");
    assert.deepEqual((propose?._meta as { ui: { visibility: string[] } }).ui.visibility, ["model"]);
  } finally {
    await client.close();
    await server.close();
  }
});

test("OrcaBridge allowlists status/verification tools with bound workspacePath, rejects personal-board null, and blocks foreign/non-allowlisted calls", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "specplanner-panel-status-")));
  const dataBefore = process.env.SPECPLANNER_DATA_DIR;
  process.env.SPECPLANNER_DATA_DIR = join(root, "data");

  const acmeMain = join(root, "acme-demo");
  const acmeWorker = join(root, "acme-demo-worker");
  const otherRepo = join(root, "other-demo");

  await mkdir(acmeMain, { recursive: true });
  await git(acmeMain, ["init", "-b", "main"]);
  await git(acmeMain, ["remote", "add", "origin", "https://github.com/acme/demo.git"]);
  await writeChangeFiles(acmeMain, "add-selective-ingestion", {
    task32Done: false,
    extraFiles: { "main-evidence.md": "Target commit evidence file.\n" },
  });
  await git(acmeMain, ["add", "."]);
  await git(acmeMain, ["commit", "-m", "main baseline with task 3.2 open"]);
  const mainSha = await git(acmeMain, ["rev-parse", "HEAD"]);

  await git(acmeMain, ["worktree", "add", "-b", "feat/selective-ingestion", acmeWorker]);
  await writeChangeFiles(acmeWorker, "add-selective-ingestion", {
    task32Done: true,
    extraFiles: {
      "main-evidence.md": "Target commit evidence file.\n",
      "verification.md": "Worker reduced-load check passed.\n",
    },
  });
  await git(acmeWorker, ["add", "."]);
  await git(acmeWorker, ["commit", "-m", "worker marks 3.2 done with reduced load"]);
  const workerSha = await git(acmeWorker, ["rev-parse", "HEAD"]);

  await mkdir(otherRepo, { recursive: true });
  await git(otherRepo, ["init", "-b", "main"]);
  await git(otherRepo, ["remote", "add", "origin", "https://github.com/other-owner/demo.git"]);
  await writeChangeFiles(otherRepo, "unrelated-other-owner", { task32Done: true });
  await git(otherRepo, ["add", "."]);
  await git(otherRepo, ["commit", "-m", "other repo commit"]);

  const { host, state } = hostFixture([
    { id: "acme", path: acmeMain, hostId: "local" },
    { id: "other", path: otherRepo, hostId: "local" },
  ]);
  const handlers = new Map<string, (input: unknown, context: OrcaRequestContext) => Promise<unknown>>();
  const worker: OrcaWorker = {
    host,
    storage: storageFixture(),
    panels: {
      handle(name, handler) {
        handlers.set(name, handler);
        return { dispose() { handlers.delete(name); } };
      },
    },
  };

  try {
    await activate(worker);
    const request = (name: string, input: unknown, ctx: OrcaRequestContext) => handlers.get(name)!(input, ctx);

    const repoFrame = frameFor(request, "panel-acme");
    const repoClient = orcaClient(repoFrame, await connectOrca(repoFrame));

    // Caller passes foreign workspacePath, but OrcaBridge MUST overwrite it with bound session.workspacePath.
    const projCall = await repoClient.callServerTool({
      name: "project_status",
      arguments: { workspacePath: otherRepo, targetRef: "main" },
    });
    assert.ok(!projCall.isError, JSON.stringify(projCall));
    const proj = (projCall.structuredContent as { result: ProjectStatusResult }).result;
    assert.equal(proj.project, "acme/demo");
    assert.equal(proj.target.commit, mainSha);
    assert.equal(proj.changes?.length, 1);
    assert.equal(proj.changes?.[0].change_id, "add-selective-ingestion");
    assert.equal(proj.changes?.[0].target.tasks.checked, 7);
    assert.equal(proj.changes?.[0].target.tasks.total, 8);
    assert.deepEqual(proj.changes?.[0].integration.differingTaskIds, ["3.2"]);
    assert.equal(proj.changes?.[0].verification.targetStatus, "unverified");
    assert.equal(proj.changes?.[0].verification.fullAcceptanceMet, false);

    // Integration detail through OrcaBridge.
    const intCall = await repoClient.callServerTool({
      name: "integration_status",
      arguments: { targetRef: "main", change_id: "add-selective-ingestion" },
    });
    assert.ok(!intCall.isError, JSON.stringify(intCall));
    const intRes = (intCall.structuredContent as { result: IntegrationStatusResult }).result;
    assert.equal(intRes.changes?.[0].worktrees.length, 1);
    assert.equal(intRes.changes?.[0].worktrees[0].sourceCommit, workerSha);

    // Record a partial reduced-load assessment on workerSha through OrcaBridge.
    const recWorkerCall = await repoClient.callServerTool({
      name: "record_verification",
      arguments: {
        targetRef: workerSha,
        change_id: "add-selective-ingestion",
        task_id: "3.2",
        outcome: "verified",
        scope: "partial",
        scopeNote: "reduced_load",
        summary: "Worker check passed under 10% load profile only.",
        evidencePaths: ["verification.md"],
      },
    });
    assert.ok(!recWorkerCall.isError, JSON.stringify(recWorkerCall));
    const recWorker = (recWorkerCall.structuredContent as { result: RecordVerificationResult }).result;
    assert.equal(recWorker.effectiveTargetStatus, "partial");
    assert.equal(recWorker.fullAcceptanceMet, false);

    // Verify main remains unverified while otherCommitAssessments carries the worker assessment caveat.
    const verMainCall = await repoClient.callServerTool({
      name: "verification_status",
      arguments: { targetRef: "main", change_id: "add-selective-ingestion", task_id: "3.2" },
    });
    assert.ok(!verMainCall.isError, JSON.stringify(verMainCall));
    const verMain = (verMainCall.structuredContent as { result: VerificationStatusResult }).result;
    assert.equal(verMain.verification?.targetStatus, "unverified");
    assert.equal(verMain.verification?.fullAcceptanceMet, false);
    assert.equal(verMain.otherCommitAssessments?.length, 1);
    assert.equal(verMain.otherCommitAssessments?.[0].targetCommit, workerSha);
    assert.equal(verMain.otherCommitAssessments?.[0].scopeNote, "reduced_load");

    // Record full verified assessment pinned to mainSha through OrcaBridge, then confirm verification_status updates.
    const recMainCall = await repoClient.callServerTool({
      name: "record_verification",
      arguments: {
        targetRef: mainSha,
        change_id: "add-selective-ingestion",
        outcome: "verified",
        scope: "full",
        summary: "Full target-commit verification passed on main.",
        evidencePaths: ["main-evidence.md"],
      },
    });
    assert.ok(!recMainCall.isError, JSON.stringify(recMainCall));
    const recMain = (recMainCall.structuredContent as { result: RecordVerificationResult }).result;
    assert.equal(recMain.effectiveTargetStatus, "verified");
    assert.equal(recMain.fullAcceptanceMet, true);

    const verMainAfter = (
      (
        await repoClient.callServerTool({
          name: "verification_status",
          arguments: { targetRef: "main", change_id: "add-selective-ingestion" },
        })
      ).structuredContent as { result: VerificationStatusResult }
    ).result;
    assert.equal(verMainAfter.verification?.targetStatus, "verified");
    assert.equal(verMainAfter.verification?.fullAcceptanceMet, true);

    // Non-allowlisted tool remains blocked.
    await assert.rejects(repoClient.callServerTool({ name: "propose_board" }), /not available/);

    // Workspace path change remains blocked on status tools too.
    state.workspaces[0].path = otherRepo;
    await assert.rejects(
      repoClient.callServerTool({ name: "project_status", arguments: { targetRef: "main" } }),
      /path changed/,
    );
    state.workspaces[0].path = acmeMain;

    // Personal-board Orca session (workspacePath: null) MUST fail cleanly on all 4 Git-repository tools.
    const personalFrame = frameFor(request, "panel-personal");
    const personalClient = orcaClient(personalFrame, await connectOrca(personalFrame, true));
    const personalCalls: { name: string; arguments: Record<string, unknown> }[] = [
      { name: "project_status", arguments: { targetRef: "main" } },
      { name: "integration_status", arguments: { targetRef: "main" } },
      { name: "verification_status", arguments: { targetRef: "main", change_id: "add-selective-ingestion" } },
      {
        name: "record_verification",
        arguments: {
          targetRef: mainSha,
          change_id: "add-selective-ingestion",
          outcome: "verified",
          scope: "full",
          summary: "Should fail on personal board.",
          evidencePaths: ["main-evidence.md"],
        },
      },
    ];
    for (const call of personalCalls) {
      let failedCleanly = false;
      try {
        const res = await personalClient.callServerTool(call);
        failedCleanly = res.isError === true;
      } catch {
        failedCleanly = true;
      }
      assert.equal(failedCleanly, true, `${call.name} must reject personal-board null workspacePath cleanly`);
    }
  } finally {
    await deactivate();
    if (dataBefore === undefined) delete process.env.SPECPLANNER_DATA_DIR;
    else process.env.SPECPLANNER_DATA_DIR = dataBefore;
    await rm(root, { recursive: true, force: true });
  }
});

test("status-model separates all four dimensions, isolates worker reduced-load caveats, surfaces omissions, and validates record_verification payloads", () => {
  // 1. Mode gating
  assert.equal(statusPanelMode({ app: null, workspacePath: "/repo", preview: false }), "unconnected");
  assert.equal(statusPanelMode({ app: {}, workspacePath: "/repo", preview: true }), "unconnected");
  assert.equal(statusPanelMode({ app: {}, workspacePath: undefined, preview: false }), "unconnected");
  assert.equal(statusPanelMode({ app: {}, workspacePath: null, preview: false }), "personal");
  assert.equal(statusPanelMode({ app: {}, workspacePath: "/repo", preview: false }), "connected");

  const mainCommit = "17ed2982cf1adff9261757ff4317e4debfecf6de";
  const workerCommit = "52551edc86578b6f8ae0ccf453cf1c48eb3df5d0";
  const targetDigest = "a".repeat(64);
  const workerDigest = "b".repeat(64);

  // 2. Synthetic acme/demo project_status with discrepancies-first ordering, unrelated website change, omissions & uncertainties
  const projectFixture: ProjectStatusResult = {
    project: "acme/demo",
    repository: { workspacePath: "/repo/acme-demo", commonDir: "/repo/acme-demo/.git", id: "c".repeat(64) },
    target: { ref: "main", fullRef: "refs/heads/main", commit: mainCommit, checkedOutInWorktrees: ["/repo/acme-demo"] },
    revision: "rev-proj-1",
    unchanged: false,
    summary: {
      worktreesTotal: 4,
      worktreesAccessible: 3,
      worktreesInaccessible: 1,
      worktreesDirty: 1,
      worktreesDetached: 1,
      activeChangesTotal: 3,
      changesWithIntegrationDiscrepancies: 2,
      changesMatchedAcrossWorktrees: 1,
      changesByTargetTaskStatus: { complete: 1, incomplete: 1, unknown: 0, absent: 1 },
      changesByVerificationStatus: { verified: 1, partial: 0, failed: 0, inconclusive: 0, unverified: 2 },
      changesFullyMatchedAndVerified: 1,
    },
    changes: [
      {
        change_id: "add-selective-ingestion",
        target: {
          present: true,
          commit: mainCommit,
          contentDigest: targetDigest,
          planning: { status: "complete", missingArtifacts: [] },
          tasks: { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 },
          deltaSpecCount: 1,
          archiveCandidates: [],
        },
        integration: {
          hasDiscrepancy: true,
          discrepancyKinds: ["ahead_of_target", "task_mismatch"],
          worktreesTotal: 3,
          unintegratedWorktrees: 1,
          divergedWorktrees: 0,
          dirtyWorktrees: 0,
          behindTargetWorktrees: 0,
          matchedWorktrees: 2,
          differingTaskIds: ["3.2"],
          omittedDifferingTaskIds: 0,
          unidentifiedTaskDiffCount: 0,
          worktrees: [],
          omittedWorktrees: { unchangedOrMatched: 2, truncated: 0 },
        },
        contentEquivalence: {
          targetContentDigest: targetDigest,
          identicalWorktrees: 2,
          differentWorktrees: 1,
          sourceOnlyWorktrees: 0,
          targetOnlyWorktrees: 0,
          bothAbsentWorktrees: 0,
          unknownWorktrees: 0,
          contentEquivalentDivergedWorktrees: 0,
        },
        verification: {
          targetStatus: "unverified",
          targetVerified: false,
          fullAcceptanceMet: false,
          basis: "Explicit target-commit verification assessment is required.",
          authority: "SpecPlanner records caller-supplied verification assessments.",
          latestTargetAssessment: null,
          targetTaskAssessmentsCount: 0,
          otherCommitAssessmentCount: 1,
          hasCandidateEvidence: false,
          targetCandidateEvidenceCount: 0,
          otherCommitCandidateEvidenceCount: 1,
        },
      },
      {
        change_id: "update-website-copy",
        target: {
          present: false,
          commit: mainCommit,
          contentDigest: null,
          planning: { status: "incomplete", missingArtifacts: ["proposal", "specs", "design", "tasks"] },
          tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 0 },
          deltaSpecCount: 0,
          archiveCandidates: [],
        },
        integration: {
          hasDiscrepancy: true,
          discrepancyKinds: ["ahead_of_target"],
          worktreesTotal: 3,
          unintegratedWorktrees: 1,
          divergedWorktrees: 0,
          dirtyWorktrees: 1,
          behindTargetWorktrees: 0,
          matchedWorktrees: 2,
          differingTaskIds: [],
          omittedDifferingTaskIds: 0,
          unidentifiedTaskDiffCount: 0,
          worktrees: [],
          omittedWorktrees: { unchangedOrMatched: 2, truncated: 0 },
        },
        contentEquivalence: {
          targetContentDigest: null,
          identicalWorktrees: 0,
          differentWorktrees: 0,
          sourceOnlyWorktrees: 1,
          targetOnlyWorktrees: 0,
          bothAbsentWorktrees: 2,
          unknownWorktrees: 0,
          contentEquivalentDivergedWorktrees: 0,
        },
        verification: {
          targetStatus: "unverified",
          targetVerified: false,
          fullAcceptanceMet: false,
          basis: "Explicit target-commit verification assessment is required.",
          authority: "SpecPlanner records caller-supplied verification assessments.",
          latestTargetAssessment: null,
          targetTaskAssessmentsCount: 0,
          otherCommitAssessmentCount: 0,
          hasCandidateEvidence: false,
          targetCandidateEvidenceCount: 0,
          otherCommitCandidateEvidenceCount: 0,
        },
      },
    ],
    omissions: {
      matchedChangesOmitted: 1,
      changesTruncated: 0,
      worktreeEntriesOmittedAsUnchanged: 4,
      worktreeEntriesTruncated: 0,
      differingTaskIdsTruncated: 0,
    },
    uncertainties: ["Worktree '/repo/missing-wt' is inaccessible or prunable and was omitted from filesystem checks."],
  };

  const view = buildProjectStatusView(projectFixture);
  assert.ok(view);
  assert.equal(view.projectLabel, "acme/demo");
  assert.equal(view.targetShortCommit, mainCommit.slice(0, 12));
  assert.equal(view.changes.length, 2);

  // Discrepancies-first order preserved & all 4 dimensions strictly separate.
  const ingestion = view.changes[0];
  assert.equal(ingestion.change_id, "add-selective-ingestion");
  assert.equal(ingestion.planningAndTasks.checked, 7);
  assert.equal(ingestion.planningAndTasks.total, 8);
  assert.equal(ingestion.planningAndTasks.remaining, 1);
  assert.equal(ingestion.planningAndTasks.taskStatus, "incomplete");
  assert.equal(ingestion.gitIntegration.hasDiscrepancy, true);
  assert.deepEqual(ingestion.gitIntegration.differingTaskIds, ["3.2"]);
  assert.equal(ingestion.gitIntegration.unintegratedWorktrees, 1);
  assert.equal(ingestion.contentEquivalence.identicalWorktrees, 2);
  assert.equal(ingestion.contentEquivalence.differentWorktrees, 1);
  assert.equal(ingestion.targetVerification.targetStatus, "unverified");
  assert.equal(ingestion.targetVerification.fullAcceptanceMet, false);
  assert.equal(ingestion.targetVerification.otherCommitAssessmentCount, 1);
  assert.match(ingestion.targetVerification.summaryText, /never verifies target/i);

  // Unrelated website change remains isolated and clearly absent on target.
  const website = view.changes[1];
  assert.equal(website.change_id, "update-website-copy");
  assert.equal(website.planningAndTasks.presentOnTarget, false);
  assert.match(website.planningAndTasks.summaryText, /Absent on target/i);

  // Omissions, worktree caveats, and uncertainties surfaced explicitly.
  assert.ok(view.omissionItems.some(item => item.key === "matchedChangesOmitted" && item.count === 1));
  assert.ok(view.omissionItems.some(item => item.key === "worktreeEntriesOmittedAsUnchanged" && item.count === 4));
  assert.ok(view.worktreeCaveats.some(item => item.key === "worktreesInaccessible" && item.count === 1));
  assert.ok(view.worktreeCaveats.some(item => item.key === "worktreesDirty" && item.count === 1));
  assert.ok(view.worktreeCaveats.some(item => item.key === "worktreesDetached" && item.count === 1));
  assert.equal(view.uncertainties.length, 1);

  // 3. Conditional refresh (knownRevision reuse) retains rendered data.
  const unchangedProj = mergeProjectStatusResponse(projectFixture, {
    project: "acme/demo",
    repository: projectFixture.repository,
    target: projectFixture.target,
    revision: "rev-proj-1",
    unchanged: true,
  });
  assert.equal(unchangedProj.reusedPrevious, true);
  assert.equal(unchangedProj.data.changes?.length, 2);
  assert.equal(unchangedProj.data.summary?.activeChangesTotal, 3);

  // 4. Detail view keeps worker reduced-load approval strictly in otherCommitAssessments.
  const integrationDetail: IntegrationStatusResult = {
    project: "acme/demo",
    repository: projectFixture.repository,
    target: projectFixture.target,
    revision: "rev-int-1",
    unchanged: false,
    changes: [
      {
        change_id: "add-selective-ingestion",
        hasDiscrepancy: true,
        discrepancyKinds: ["ahead_of_target", "task_mismatch"],
        target: {
          present: true,
          commit: mainCommit,
          contentDigest: targetDigest,
          planning: { status: "complete", missingArtifacts: [] },
          tasks: { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 },
          evidenceCandidateCount: 0,
          deltaSpecCount: 1,
          archiveCandidates: [],
        },
        verification: { targetStatus: "unverified", basis: "Unverified on target." },
        worktrees: [
          {
            worktreePath: "/repo/acme-demo-worker",
            branch: "refs/heads/feat/selective-ingestion",
            detached: false,
            sourceCommit: workerCommit,
            targetCommit: mainCommit,
            mergeBase: mainCommit,
            mergeBaseAmbiguous: false,
            gitAncestry: "ahead_of_target",
            contentEquivalence: "different",
            syncState: "ahead_of_target",
            hasDiscrepancy: true,
            committed: {
              present: true,
              contentDigest: workerDigest,
              planning: { status: "complete", missingArtifacts: [] },
              tasks: { status: "complete", checked: 8, total: 8, remaining: 0, unreadable: 0 },
              evidenceCandidateCount: 1,
              deltaSpecCount: 1,
              differingTaskIds: ["3.2"],
              differingTasks: [{ task_id: "3.2", sourceDone: true, targetDone: false }],
              omittedDifferingTasks: 0,
              unidentifiedTaskDiffCount: 0,
            },
            localUncommitted: {
              worktreeDirty: false,
              changeDirty: false,
              dirtyOutsideChange: false,
              changedFiles: [],
              omittedChangedFiles: 0,
              workingTreeContentDigest: null,
              matchesTargetContent: null,
              tasks: null,
              differingTaskIdsVsHead: [],
              differingTaskIdsVsTarget: [],
              omittedDifferingTasksVsTarget: 0,
            },
            notes: ["Evidence on non-target commit remains unverified for target.commit."],
          },
        ],
        omittedWorktrees: { unchangedOrMatched: 2, truncated: 0 },
      },
    ],
    omissions: {
      matchedChangesOmitted: 0,
      changesTruncated: 0,
      worktreeEntriesOmittedAsUnchanged: 2,
      worktreeEntriesTruncated: 0,
      differingTasksTruncated: 0,
      dirtyFilesTruncated: 0,
    },
    uncertainties: ["Shared caveat"],
  };

  const verificationDetail: VerificationStatusResult = {
    project: "acme/demo",
    repository: projectFixture.repository,
    target: { ref: "main", fullRef: "refs/heads/main", commit: mainCommit },
    change_id: "add-selective-ingestion",
    task_id: "3.2",
    revision: "rev-ver-1",
    unchanged: false,
    targetChange: {
      present: true,
      contentDigest: targetDigest,
      planning: { status: "complete", missingArtifacts: [] },
      tasks: { status: "incomplete", checked: 7, total: 8, remaining: 1, unreadable: 0 },
      taskFoundInTarget: true,
      taskCheckedInTarget: false,
    },
    verification: {
      targetStatus: "unverified",
      targetVerified: false,
      fullAcceptanceMet: false,
      basis: "Explicit target-commit verification assessment is required.",
      authority: "SpecPlanner records caller-supplied verification assessments.",
      latestTargetAssessment: null,
      targetAssessmentsCount: 0,
      targetTaskAssessmentsCount: 0,
    },
    targetAssessments: [],
    otherCommitAssessments: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        targetCommit: workerCommit,
        change_id: "add-selective-ingestion",
        task_id: "3.2",
        changeContentDigest: workerDigest,
        outcome: "verified",
        scope: "partial",
        scopeNote: "reduced_load",
        summary: "Passed under reduced load on worker branch only.",
        evidencePaths: ["verification.md"],
        checks: [],
        notes: null,
        assessedAt: "2026-12-19T08:45:00.000Z",
        gitAncestry: "ahead_of_target",
        mergeBase: mainCommit,
        mergeBaseAmbiguous: false,
        contentDigestMatchesTarget: false,
        caveat: "Recorded partial-scope (reduced_load) assessment on commit 52551edc8657 (ahead_of_target), not target.commit.",
      },
    ],
    candidateEvidence: {
      files: ["target-check.md"],
      omitted: 1,
      note: "Candidate evidence filenames in target.commit are unassessed discovery hints only.",
    },
    omissions: {
      targetAssessmentsTruncated: 0,
      targetTaskAssessmentsTruncated: 0,
      otherCommitAssessmentsTruncated: 0,
      candidateEvidenceTruncated: 1,
    },
    uncertainties: ["Shared caveat", "1 stale assessment ignored."],
  };

  const detail = buildSelectedChangeDetailView({
    change_id: "add-selective-ingestion",
    integration: integrationDetail,
    verification: verificationDetail,
  });
  assert.ok(detail);
  assert.equal(detail.canRecordVerification, true);
  assert.equal(detail.targetVerification?.targetStatus, "unverified");
  assert.equal(detail.targetVerification?.fullAcceptanceMet, false);
  assert.equal(detail.targetVerification?.latestTargetAssessment, null);
  assert.equal(detail.targetVerification?.targetAssessments.length, 0);
  assert.equal(detail.otherCommitAssessments.length, 1);
  assert.equal(detail.otherCommitAssessments[0].targetCommit, workerCommit);
  assert.equal(detail.otherCommitAssessments[0].scopeNote, "reduced_load");
  assert.match(detail.otherCommitAssessments[0].caveat, /not target\.commit/i);
  assert.deepEqual(detail.candidateEvidence?.files, ["target-check.md"]);
  assert.equal(detail.candidateEvidence?.omitted, 1);
  assert.deepEqual(detail.uncertainties, ["Shared caveat", "1 stale assessment ignored."]);
  assert.ok(detail.omissionItems.some(item => item.key === "omittedWorktrees.unchangedOrMatched" && item.count === 2));
  assert.ok(detail.omissionItems.some(item => item.key === "verification.candidateEvidenceTruncated" && item.count === 1));

  // Unchanged detail merges retain previous payload.
  const unchangedInt = mergeIntegrationStatusResponse(integrationDetail, {
    project: "acme/demo",
    repository: projectFixture.repository,
    target: projectFixture.target,
    revision: "rev-int-1",
    unchanged: true,
  });
  assert.equal(unchangedInt.reusedPrevious, true);
  assert.equal(unchangedInt.data.changes?.length, 1);

  const unchangedVer = mergeVerificationStatusResponse(verificationDetail, {
    project: "acme/demo",
    repository: projectFixture.repository,
    target: verificationDetail.target,
    change_id: "add-selective-ingestion",
    task_id: "3.2",
    revision: "rev-ver-1",
    unchanged: true,
  });
  assert.equal(unchangedVer.reusedPrevious, true);
  assert.equal(unchangedVer.data.otherCommitAssessments?.length, 1);

  // 5. targetRef & record_verification payload validation/normalization
  assert.deepEqual(normalizeTargetRef("  main  "), { ok: true, value: "main" });
  assert.equal(normalizeTargetRef("-bad").ok, false);
  assert.equal(normalizeTargetRef("main..dev").ok, false);

  assert.deepEqual(
    parseEvidencePaths(["verification.md"], "logs/run.txt, verification.md\nchecks/soak.log"),
    { ok: true, paths: ["checks/soak.log", "logs/run.txt", "verification.md"] },
  );
  assert.equal(parseEvidencePaths([], "../escape.md").ok, false);
  assert.equal(parseEvidencePaths([], "openspec/changes/add-selective-ingestion/verification.md").ok, false);
  assert.equal(parseEvidencePaths([], "/abs/path.md").ok, false);

  const validRecord = buildRecordVerificationPayload({
    targetCommit: mainCommit,
    change_id: "add-selective-ingestion",
    task_id: " 3.2 ",
    outcome: "verified",
    scope: "full",
    scopeNote: "  full_load  ",
    summary: "  Full soak test passed on pinned main commit.  ",
    selectedEvidencePaths: ["verification.md"],
    additionalEvidenceText: "logs/soak.txt, verification.md",
    notes: "  Verified on macOS local checkout. ",
  });
  assert.equal(validRecord.ok, true);
  if (validRecord.ok) {
    assert.deepEqual(validRecord.payload, {
      targetRef: mainCommit,
      change_id: "add-selective-ingestion",
      task_id: "3.2",
      outcome: "verified",
      scope: "full",
      scopeNote: "full_load",
      summary: "Full soak test passed on pinned main commit.",
      evidencePaths: ["logs/soak.txt", "verification.md"],
      notes: "Verified on macOS local checkout.",
    });
  }

  // Rejects unpinned branch ref, missing summary, verified without evidence, bad task_id, traversal path.
  const invalidRecord = buildRecordVerificationPayload({
    targetCommit: "main",
    change_id: "add-selective-ingestion",
    task_id: "bad task id",
    outcome: "verified",
    scope: "full",
    scopeNote: "",
    summary: "   ",
    selectedEvidencePaths: [],
    additionalEvidenceText: "",
    notes: "",
  });
  assert.equal(invalidRecord.ok, false);
  if (!invalidRecord.ok) {
    assert.ok(invalidRecord.errors.some(err => /pinned Git target commit SHA/i.test(err)));
    assert.ok(invalidRecord.errors.some(err => /task_id/i.test(err)));
    assert.ok(invalidRecord.errors.some(err => /Summary is required/i.test(err)));
    assert.ok(invalidRecord.errors.some(err => /evidence path is required/i.test(err)));
  }

  // Failed outcome allows empty evidence paths when summary is provided.
  const failedRecord = buildRecordVerificationPayload({
    targetCommit: mainCommit,
    change_id: "add-selective-ingestion",
    task_id: "",
    outcome: "failed",
    scope: "full",
    scopeNote: "",
    summary: "Full-load check regressed at 80% load.",
    selectedEvidencePaths: [],
    additionalEvidenceText: "",
    notes: "",
  });
  assert.equal(failedRecord.ok, true);
  if (failedRecord.ok) {
    assert.deepEqual(failedRecord.payload.evidencePaths, []);
    assert.equal(failedRecord.payload.task_id, undefined);
  }
});

test("buildSelectedChangeDetailView rejects cross-change and cross-target mismatches and reset helpers clear stale state", () => {
  const commitA = "1111111111111111111111111111111111111111";
  const commitB = "2222222222222222222222222222222222222222";
  const digestA = "a".repeat(64);
  const repository = { workspacePath: "/repo/acme", commonDir: "/repo/acme/.git", id: "c".repeat(64) };

  const integrationForA: IntegrationStatusResult = {
    project: "acme/demo",
    repository,
    target: { ref: "main", fullRef: "refs/heads/main", commit: commitA, checkedOutInWorktrees: ["/repo/acme"] },
    revision: "rev-int-a",
    unchanged: false,
    changes: [
      {
        change_id: "change-a",
        hasDiscrepancy: false,
        discrepancyKinds: [],
        target: {
          present: true,
          commit: commitA,
          contentDigest: digestA,
          planning: { status: "complete", missingArtifacts: [] },
          tasks: { status: "complete", checked: 1, total: 1, remaining: 0, unreadable: 0 },
          evidenceCandidateCount: 0,
          deltaSpecCount: 1,
          archiveCandidates: [],
        },
        verification: { targetStatus: "unverified", basis: "Unverified." },
        worktrees: [],
        omittedWorktrees: { unchangedOrMatched: 0, truncated: 0 },
      },
    ],
  };

  const verificationForAOnCommitA: VerificationStatusResult = {
    project: "acme/demo",
    repository,
    target: { ref: "main", fullRef: "refs/heads/main", commit: commitA },
    change_id: "change-a",
    task_id: null,
    revision: "rev-ver-a",
    unchanged: false,
    targetChange: {
      present: true,
      contentDigest: digestA,
      planning: { status: "complete", missingArtifacts: [] },
      tasks: { status: "complete", checked: 1, total: 1, remaining: 0, unreadable: 0 },
    },
    verification: {
      targetStatus: "unverified",
      targetVerified: false,
      fullAcceptanceMet: false,
      basis: "Unverified.",
      authority: "Caller assessment.",
      latestTargetAssessment: null,
      targetAssessmentsCount: 0,
      targetTaskAssessmentsCount: 0,
    },
    targetAssessments: [],
    otherCommitAssessments: [],
  };

  // Matching change_id and target.commit renders cleanly.
  const matched = buildSelectedChangeDetailView({
    change_id: "change-a",
    integration: integrationForA,
    verification: verificationForAOnCommitA,
  });
  assert.ok(matched);
  assert.equal(matched.change_id, "change-a");
  assert.equal(matched.targetCommit, commitA);

  // Cross-change mismatch: verification belongs to change-b while selected change is change-a.
  const crossChangeVer: VerificationStatusResult = { ...verificationForAOnCommitA, change_id: "change-b" };
  assert.equal(
    buildSelectedChangeDetailView({
      change_id: "change-a",
      integration: integrationForA,
      verification: crossChangeVer,
    }),
    null,
  );

  // Cross-change mismatch: stale integration from change-a while selecting change-b (with null or matching verification).
  assert.equal(
    buildSelectedChangeDetailView({
      change_id: "change-b",
      integration: integrationForA,
      verification: null,
    }),
    null,
  );
  assert.equal(
    buildSelectedChangeDetailView({
      change_id: "change-b",
      integration: integrationForA,
      verification: crossChangeVer,
    }),
    null,
  );

  // Cross-target mismatch: integration pinned to commitA while verification pinned to commitB.
  const crossTargetVer: VerificationStatusResult = {
    ...verificationForAOnCommitA,
    target: { ref: "main", fullRef: "refs/heads/main", commit: commitB },
  };
  assert.equal(
    buildSelectedChangeDetailView({
      change_id: "change-a",
      integration: integrationForA,
      verification: crossTargetVer,
    }),
    null,
  );

  // State reset factories clear every detail and record_verification form field cleanly.
  const emptyDetail = createEmptySelectedDetailState();
  assert.deepEqual(emptyDetail, {
    integrationResult: null,
    integrationRevision: null,
    verificationResult: null,
    verificationRevision: null,
    loadedDetailKey: null,
    detailError: "",
    detailRefreshNote: "",
  });

  const resetForm = createInitialRecordVerificationFormState();
  assert.deepEqual(resetForm, {
    taskId: "",
    outcome: "verified",
    scope: "full",
    scopeNote: "",
    summary: "",
    selectedEvidence: [],
    additionalEvidence: "",
    notes: "",
    errors: [],
    receipt: null,
  });

  // Follow-up detail refresh guard skips when project refresh failed (null) or active selection changed.
  const fakeProject = { revision: "rev-1" } as ProjectStatusResult;
  assert.equal(
    shouldFollowUpSelectedDetail({ refreshedProject: null, initialChangeId: "change-a", currentChangeId: "change-a" }),
    false,
  );
  assert.equal(
    shouldFollowUpSelectedDetail({ refreshedProject: fakeProject, initialChangeId: null, currentChangeId: "change-a" }),
    false,
  );
  assert.equal(
    shouldFollowUpSelectedDetail({ refreshedProject: fakeProject, initialChangeId: "change-a", currentChangeId: "change-b" }),
    false,
  );
  assert.equal(
    shouldFollowUpSelectedDetail({ refreshedProject: fakeProject, initialChangeId: "change-a", currentChangeId: "change-a" }),
    true,
  );
});
