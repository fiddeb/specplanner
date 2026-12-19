import { digest } from "./context.js";
import {
  collectIntegrationData,
  DEFAULT_MAX_CHANGES,
  DEFAULT_MAX_TASK_DIFFS,
  DEFAULT_MAX_WORKTREES,
  validateTargetRef,
  type ChangeSyncState,
  type GitAncestry,
  type PlanningSummary,
  type TaskCountsSummary,
} from "./integration-status.js";
import { OpenSpecWorkspace } from "./openspec.js";
import {
  summarizeAssessment,
  type TargetVerificationStatusValue,
  type VerificationAssessmentSummary,
} from "./verification-store.js";

export type ProjectStatusInput = {
  targetRef: string;
  includeMatched?: boolean;
  maxChanges?: number;
  maxWorktrees?: number;
  maxTaskDiffs?: number;
  knownRevision?: string;
};

export type ProjectStatusWorktreeSummary = {
  worktreePath: string;
  branch: string | null;
  detached: boolean;
  sourceCommit: string | null;
  gitAncestry: GitAncestry;
  syncState: ChangeSyncState;
  changeDirty: boolean;
  committedTasks: TaskCountsSummary;
  differingTaskIds: string[];
  omittedDifferingTasks: number;
};

export type ProjectStatusChangeEntry = {
  change_id: string;
  target: {
    present: boolean;
    commit: string;
    contentDigest: string | null;
    planning: PlanningSummary;
    tasks: TaskCountsSummary;
    deltaSpecCount: number;
    archiveCandidates: string[];
  };
  integration: {
    hasDiscrepancy: boolean;
    discrepancyKinds: string[];
    worktreesTotal: number;
    unintegratedWorktrees: number;
    divergedWorktrees: number;
    dirtyWorktrees: number;
    behindTargetWorktrees: number;
    matchedWorktrees: number;
    differingTaskIds: string[];
    omittedDifferingTaskIds: number;
    unidentifiedTaskDiffCount: number;
    worktrees: ProjectStatusWorktreeSummary[];
    omittedWorktrees: {
      unchangedOrMatched: number;
      truncated: number;
    };
  };
  contentEquivalence: {
    targetContentDigest: string | null;
    identicalWorktrees: number;
    differentWorktrees: number;
    sourceOnlyWorktrees: number;
    targetOnlyWorktrees: number;
    bothAbsentWorktrees: number;
    unknownWorktrees: number;
    contentEquivalentDivergedWorktrees: number;
  };
  verification: {
    targetStatus: TargetVerificationStatusValue;
    targetVerified: boolean;
    fullAcceptanceMet: boolean;
    basis: string;
    authority: string;
    latestTargetAssessment: VerificationAssessmentSummary | null;
    targetTaskAssessmentsCount: number;
    otherCommitAssessmentCount: number;
    hasCandidateEvidence: boolean;
    targetCandidateEvidenceCount: number;
    otherCommitCandidateEvidenceCount: number;
  };
};

export type ProjectStatusResult = {
  project: string | null;
  repository: {
    workspacePath: string;
    commonDir: string;
    id: string;
  };
  target: {
    ref: string;
    fullRef: string | null;
    commit: string;
    checkedOutInWorktrees: string[];
  };
  revision: string;
  unchanged: boolean;
  summary?: {
    worktreesTotal: number;
    worktreesAccessible: number;
    worktreesInaccessible: number;
    worktreesDirty: number;
    worktreesDetached: number;
    activeChangesTotal: number;
    changesWithIntegrationDiscrepancies: number;
    changesMatchedAcrossWorktrees: number;
    changesByTargetTaskStatus: {
      complete: number;
      incomplete: number;
      unknown: number;
      absent: number;
    };
    changesByVerificationStatus: {
      verified: number;
      partial: number;
      failed: number;
      inconclusive: number;
      unverified: number;
    };
    changesFullyMatchedAndVerified: number;
  };
  changes?: ProjectStatusChangeEntry[];
  omissions?: {
    matchedChangesOmitted: number;
    changesTruncated: number;
    worktreeEntriesOmittedAsUnchanged: number;
    worktreeEntriesTruncated: number;
    differingTaskIdsTruncated: number;
  };
  uncertainties?: string[];
};

const UNINTEGRATED_SYNC_STATES = new Set<ChangeSyncState>([
  "ahead_of_target",
  "removed_ahead_of_target",
  "local_only",
  "uncertain",
]);

const DIVERGED_SYNC_STATES = new Set<ChangeSyncState>([
  "diverged_change",
  "content_equivalent_diverged",
]);

function isFullyMatchedAndVerified(entry: ProjectStatusChangeEntry): boolean {
  return (
    !entry.integration.hasDiscrepancy &&
    entry.target.present &&
    entry.target.planning.status === "complete" &&
    entry.target.tasks.status === "complete" &&
    entry.verification.targetStatus === "verified"
  );
}

function attentionRank(entry: ProjectStatusChangeEntry): number {
  if (entry.integration.hasDiscrepancy) return 0;
  if (
    entry.verification.targetStatus === "failed" ||
    entry.verification.targetStatus === "inconclusive" ||
    entry.verification.targetStatus === "partial"
  ) {
    return 1;
  }
  if (!entry.target.present || entry.target.planning.status !== "complete" || entry.target.tasks.status !== "complete") {
    return 2;
  }
  if (entry.verification.targetStatus === "unverified") return 3;
  return 4;
}

export async function projectStatus(
  workspace: OpenSpecWorkspace,
  input: ProjectStatusInput,
  dataDir: string,
): Promise<ProjectStatusResult> {
  const targetRef = validateTargetRef(input.targetRef);
  const includeMatched = input.includeMatched === true;
  const maxChanges = input.maxChanges ?? DEFAULT_MAX_CHANGES;
  const maxWorktrees = input.maxWorktrees ?? DEFAULT_MAX_WORKTREES;
  const maxTaskDiffs = input.maxTaskDiffs ?? DEFAULT_MAX_TASK_DIFFS;

  if (!Number.isInteger(maxChanges) || maxChanges < 1 || maxChanges > 50) throw new Error("maxChanges must be an integer between 1 and 50.");
  if (!Number.isInteger(maxWorktrees) || maxWorktrees < 1 || maxWorktrees > 50) throw new Error("maxWorktrees must be an integer between 1 and 50.");
  if (!Number.isInteger(maxTaskDiffs) || maxTaskDiffs < 1 || maxTaskDiffs > 100) throw new Error("maxTaskDiffs must be an integer between 1 and 100.");

  const collected = await collectIntegrationData(
    workspace,
    { targetRef, maxTaskDiffs },
    dataDir,
  );
  const { resolved, worktreesOverview, checkedOutInWorktrees, uncertainties } = collected;

  const changesByTargetTaskStatus = { complete: 0, incomplete: 0, unknown: 0, absent: 0 };
  const changesByVerificationStatus = { verified: 0, partial: 0, failed: 0, inconclusive: 0, unverified: 0 };

  let totalWorktreeEntriesOmittedAsUnchanged = 0;
  let totalWorktreeEntriesTruncated = 0;
  let totalDifferingTaskIdsTruncated = 0;

  const allEntries: ProjectStatusChangeEntry[] = [];

  for (const item of collected.changes) {
    if (!item.targetSnap.present) {
      changesByTargetTaskStatus.absent++;
    } else {
      changesByTargetTaskStatus[item.targetSnap.tasks.status]++;
    }
    changesByVerificationStatus[item.evaluatedVerification.targetStatus]++;

    let unintegratedWorktrees = 0;
    let divergedWorktrees = 0;
    let dirtyWorktrees = 0;
    let behindTargetWorktrees = 0;
    let matchedWorktrees = 0;

    let identicalWorktrees = 0;
    let differentWorktrees = 0;
    let sourceOnlyWorktrees = 0;
    let targetOnlyWorktrees = 0;
    let bothAbsentWorktrees = 0;
    let unknownWorktrees = 0;
    let contentEquivalentDivergedWorktrees = 0;

    const differingTaskIdSet = new Set<string>();
    let perWorktreeOmittedTaskDiffs = 0;
    let unidentifiedTaskDiffCount = 0;
    const seenOtherEvidenceCommits = new Set<string>();
    let otherCommitCandidateEvidenceCount = 0;

    for (const wt of item.allWorktrees) {
      if (UNINTEGRATED_SYNC_STATES.has(wt.syncState)) unintegratedWorktrees++;
      if (DIVERGED_SYNC_STATES.has(wt.syncState)) divergedWorktrees++;
      if (wt.localUncommitted.changeDirty) dirtyWorktrees++;
      if (wt.syncState === "behind_target") behindTargetWorktrees++;
      if (!wt.hasDiscrepancy && wt.syncState !== "behind_target") matchedWorktrees++;

      if (wt.contentEquivalence === "identical") identicalWorktrees++;
      else if (wt.contentEquivalence === "different") differentWorktrees++;
      else if (wt.contentEquivalence === "source_only") sourceOnlyWorktrees++;
      else if (wt.contentEquivalence === "target_only") targetOnlyWorktrees++;
      else if (wt.contentEquivalence === "both_absent") bothAbsentWorktrees++;
      else unknownWorktrees++;

      if (wt.syncState === "content_equivalent_diverged") contentEquivalentDivergedWorktrees++;

      if (wt.hasDiscrepancy) {
        for (const taskId of wt.committed.differingTaskIds) differingTaskIdSet.add(taskId);
        perWorktreeOmittedTaskDiffs += wt.committed.omittedDifferingTasks;
        unidentifiedTaskDiffCount += wt.committed.unidentifiedTaskDiffCount;
      }
      if (wt.localUncommitted.changeDirty) {
        for (const taskId of wt.localUncommitted.differingTaskIdsVsTarget) differingTaskIdSet.add(taskId);
        perWorktreeOmittedTaskDiffs += wt.localUncommitted.omittedDifferingTasksVsTarget;
      }
      if (wt.sourceCommit && wt.sourceCommit !== resolved.targetCommit && wt.committed.evidenceCandidateCount > 0) {
        if (!seenOtherEvidenceCommits.has(wt.sourceCommit)) {
          seenOtherEvidenceCommits.add(wt.sourceCommit);
          otherCommitCandidateEvidenceCount += wt.committed.evidenceCandidateCount;
        }
      }
    }

    const sortedDiffTaskIds = [...differingTaskIdSet].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const boundedDiffTaskIds = sortedDiffTaskIds.slice(0, maxTaskDiffs);
    const omittedDifferingTaskIds = Math.max(0, sortedDiffTaskIds.length - boundedDiffTaskIds.length) + perWorktreeOmittedTaskDiffs;

    const filteredWt = includeMatched ? item.allWorktrees : item.allWorktrees.filter(wt => wt.hasDiscrepancy);
    const unchangedOrMatched = item.allWorktrees.length - filteredWt.length;
    const boundedWt = filteredWt.slice(0, maxWorktrees);
    const truncatedWt = Math.max(0, filteredWt.length - boundedWt.length);

    totalWorktreeEntriesOmittedAsUnchanged += unchangedOrMatched;
    totalWorktreeEntriesTruncated += truncatedWt;
    totalDifferingTaskIdsTruncated += omittedDifferingTaskIds;

    const ev = item.evaluatedVerification;

    allEntries.push({
      change_id: item.change_id,
      target: {
        present: item.targetSnap.present,
        commit: resolved.targetCommit,
        contentDigest: item.targetSnap.contentDigest,
        planning: item.targetSnap.planning,
        tasks: item.targetSnap.tasks,
        deltaSpecCount: item.targetSnap.deltaSpecCount,
        archiveCandidates: item.archiveCandidates,
      },
      integration: {
        hasDiscrepancy: item.hasDiscrepancy,
        discrepancyKinds: item.discrepancyKinds,
        worktreesTotal: item.allWorktrees.length,
        unintegratedWorktrees,
        divergedWorktrees,
        dirtyWorktrees,
        behindTargetWorktrees,
        matchedWorktrees,
        differingTaskIds: boundedDiffTaskIds,
        omittedDifferingTaskIds,
        unidentifiedTaskDiffCount,
        worktrees: boundedWt.map(wt => ({
          worktreePath: wt.worktreePath,
          branch: wt.branch,
          detached: wt.detached,
          sourceCommit: wt.sourceCommit,
          gitAncestry: wt.gitAncestry,
          syncState: wt.syncState,
          changeDirty: wt.localUncommitted.changeDirty,
          committedTasks: wt.committed.tasks,
          differingTaskIds: wt.committed.differingTaskIds,
          omittedDifferingTasks: wt.committed.omittedDifferingTasks,
        })),
        omittedWorktrees: {
          unchangedOrMatched,
          truncated: truncatedWt,
        },
      },
      contentEquivalence: {
        targetContentDigest: item.targetSnap.contentDigest,
        identicalWorktrees,
        differentWorktrees,
        sourceOnlyWorktrees,
        targetOnlyWorktrees,
        bothAbsentWorktrees,
        unknownWorktrees,
        contentEquivalentDivergedWorktrees,
      },
      verification: {
        targetStatus: ev.targetStatus,
        targetVerified: ev.targetVerified,
        fullAcceptanceMet: ev.fullAcceptanceMet,
        basis: ev.basis,
        authority: ev.authority,
        latestTargetAssessment: ev.latestTargetAssessment ? summarizeAssessment(ev.latestTargetAssessment) : null,
        targetTaskAssessmentsCount: ev.targetTaskAssessments.length,
        otherCommitAssessmentCount: ev.otherCommitAssessments.length,
        hasCandidateEvidence: item.targetSnap.evidenceCandidateCount > 0,
        targetCandidateEvidenceCount: item.targetSnap.evidenceCandidateCount,
        otherCommitCandidateEvidenceCount,
      },
    });
  }

  allEntries.sort((a, b) => attentionRank(a) - attentionRank(b) || a.change_id.localeCompare(b.change_id));

  const changesWithIntegrationDiscrepancies = allEntries.filter(item => item.integration.hasDiscrepancy).length;
  const changesMatchedAcrossWorktrees = allEntries.length - changesWithIntegrationDiscrepancies;
  const changesFullyMatchedAndVerified = allEntries.filter(isFullyMatchedAndVerified).length;

  const filteredEntries = includeMatched ? allEntries : allEntries.filter(entry => !isFullyMatchedAndVerified(entry));
  const matchedChangesOmitted = allEntries.length - filteredEntries.length;
  const boundedEntries = filteredEntries.slice(0, maxChanges);
  const changesTruncated = Math.max(0, filteredEntries.length - boundedEntries.length);

  const payload = {
    project: resolved.project,
    repository: {
      workspacePath: resolved.workspacePath,
      commonDir: resolved.commonDir,
      id: resolved.repositoryId,
    },
    target: {
      ref: resolved.targetRef,
      fullRef: resolved.fullRef,
      commit: resolved.targetCommit,
      checkedOutInWorktrees,
    },
    summary: {
      worktreesTotal: worktreesOverview.length,
      worktreesAccessible: collected.accessibleWorktreesCount,
      worktreesInaccessible: worktreesOverview.length - collected.accessibleWorktreesCount,
      worktreesDirty: collected.dirtyWorktreesCount,
      worktreesDetached: collected.detachedWorktreesCount,
      activeChangesTotal: allEntries.length,
      changesWithIntegrationDiscrepancies,
      changesMatchedAcrossWorktrees,
      changesByTargetTaskStatus,
      changesByVerificationStatus,
      changesFullyMatchedAndVerified,
    },
    changes: boundedEntries,
    omissions: {
      matchedChangesOmitted,
      changesTruncated,
      worktreeEntriesOmittedAsUnchanged: totalWorktreeEntriesOmittedAsUnchanged,
      worktreeEntriesTruncated: totalWorktreeEntriesTruncated,
      differingTaskIdsTruncated: totalDifferingTaskIdsTruncated,
    },
    uncertainties,
  };

  const revision = digest(JSON.stringify([
    resolved.workspaceId,
    { targetRef, includeMatched, maxChanges, maxWorktrees, maxTaskDiffs },
    payload,
  ]));

  if (input.knownRevision && input.knownRevision === revision) {
    return {
      project: payload.project,
      repository: payload.repository,
      target: payload.target,
      revision,
      unchanged: true,
    };
  }

  return {
    ...payload,
    revision,
    unchanged: false,
  };
}
