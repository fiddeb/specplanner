import { digest } from "./context.js";
import {
  computeAncestrySafe,
  inspectChangesAtCommit,
  resolveRepositoryTarget,
  type ChangeSnapshot,
  type GitAncestry,
  type PlanningSummary,
  type TaskCountsSummary,
} from "./integration-status.js";
import { changeId, OpenSpecWorkspace } from "./openspec.js";
import {
  CALLER_ASSESSMENT_AUTHORITY,
  effectiveStatusForAssessment,
  evaluateTargetVerification,
  loadRepositoryAssessments,
  saveRepositoryAssessment,
  summarizeAssessment,
  validateEvidencePath,
  validateTaskId,
  type TargetVerificationStatusValue,
  type VerificationAssessmentSummary,
  type VerificationCheck,
  type VerificationOutcome,
  type VerificationScope,
} from "./verification-store.js";

const DEFAULT_MAX_ASSESSMENTS = 20;
const DEFAULT_MAX_EVIDENCE_HINTS = 20;
const CANDIDATE_EVIDENCE_NOTE =
  "Candidate evidence filenames in target.commit are unassessed discovery hints only; file presence does not establish verification or acceptance.";

export type RecordVerificationInput = {
  targetRef: string;
  change_id: string;
  task_id?: string | null;
  outcome: VerificationOutcome;
  scope: VerificationScope;
  scopeNote?: string;
  summary: string;
  evidencePaths: string[];
  checks?: VerificationCheck[];
  notes?: string;
};

export type RecordVerificationResult = {
  recorded: true;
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
  };
  assessment: VerificationAssessmentSummary;
  effectiveTargetStatus: Exclude<TargetVerificationStatusValue, "unverified">;
  targetVerified: boolean;
  fullAcceptanceMet: boolean;
  basis: string;
  authority: string;
  uncertainties: string[];
};

export type OtherCommitAssessmentEntry = VerificationAssessmentSummary & {
  gitAncestry: GitAncestry;
  mergeBase: string | null;
  mergeBaseAmbiguous: boolean;
  contentDigestMatchesTarget: boolean;
  caveat: string;
};

export type VerificationStatusInput = {
  targetRef: string;
  change_id: string;
  task_id?: string | null;
  maxOtherAssessments?: number;
  knownRevision?: string;
};

export type VerificationStatusResult = {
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
  };
  change_id: string;
  task_id: string | null;
  revision: string;
  unchanged: boolean;
  targetChange?: {
    present: boolean;
    contentDigest: string | null;
    planning: PlanningSummary;
    tasks: TaskCountsSummary;
    taskFoundInTarget?: boolean | null;
    taskCheckedInTarget?: boolean | null;
  };
  verification?: {
    targetStatus: TargetVerificationStatusValue;
    targetVerified: boolean;
    fullAcceptanceMet: boolean;
    basis: string;
    authority: string;
    latestTargetAssessment: VerificationAssessmentSummary | null;
    targetAssessmentsCount: number;
    targetTaskAssessmentsCount: number;
  };
  targetAssessments?: VerificationAssessmentSummary[];
  targetTaskAssessments?: VerificationAssessmentSummary[];
  otherCommitAssessments?: OtherCommitAssessmentEntry[];
  candidateEvidence?: {
    files: string[];
    omitted: number;
    note: string;
  };
  omissions?: {
    targetAssessmentsTruncated: number;
    targetTaskAssessmentsTruncated: number;
    otherCommitAssessmentsTruncated: number;
    candidateEvidenceTruncated: number;
  };
  uncertainties?: string[];
};

const EMPTY_SNAPSHOT: ChangeSnapshot = {
  present: false,
  contentDigest: null,
  planning: { status: "incomplete", missingArtifacts: ["proposal", "specs", "design", "tasks"] },
  tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 0 },
  parsedTasks: [],
  duplicateTaskIds: [],
  regularFiles: [],
  evidenceCandidates: [],
  evidenceCandidateCount: 0,
  deltaSpecCount: 0,
};

function buildOtherCommitCaveat(
  assessmentCommit: string,
  targetCommit: string,
  ancestry: GitAncestry,
  scope: VerificationScope,
  scopeNote: string | null,
  contentDigestMatchesTarget: boolean,
): string {
  const scopeText = scope === "partial"
    ? `partial-scope${scopeNote ? ` (${scopeNote})` : ""} `
    : "";
  const digestText = contentDigestMatchesTarget
    ? " even though OpenSpec change files match target.commit byte-for-byte"
    : "";
  return `Recorded ${scopeText}assessment on commit ${assessmentCommit.slice(0, 12)} (${ancestry}), not target.commit (${targetCommit.slice(0, 12)}). Non-target assessments never verify target.commit${digestText}.`;
}

export async function recordVerification(
  workspace: OpenSpecWorkspace,
  input: RecordVerificationInput,
  dataDir: string,
): Promise<RecordVerificationResult> {
  const id = changeId(input.change_id);
  const taskId = validateTaskId(input.task_id);
  const outcome = input.outcome;
  const scope = input.scope;
  if (!["verified", "failed", "inconclusive"].includes(outcome)) {
    throw new Error("outcome must be 'verified', 'failed', or 'inconclusive'.");
  }
  if (!["full", "partial"].includes(scope)) {
    throw new Error("scope must be 'full' or 'partial'.");
  }

  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  if (!summary || summary.length > 10_000) {
    throw new Error("summary must be a non-empty string up to 10,000 characters.");
  }

  let scopeNote: string | null = null;
  if (input.scopeNote !== undefined) {
    const trimmed = input.scopeNote.trim();
    if (!trimmed || trimmed.length > 200) {
      throw new Error("scopeNote, when provided, must be a non-empty string up to 200 characters.");
    }
    scopeNote = trimmed;
  }

  let notes: string | null = null;
  if (input.notes !== undefined) {
    const trimmed = input.notes.trim();
    if (trimmed.length > 4_000) {
      throw new Error("notes must be at most 4,000 characters.");
    }
    notes = trimmed || null;
  }

  if (!Array.isArray(input.evidencePaths) || input.evidencePaths.length > 100) {
    throw new Error("evidencePaths must be an array of up to 100 relative paths.");
  }
  const normalizedEvidence = [...new Set(input.evidencePaths.map(validateEvidencePath))].sort();
  if (outcome === "verified" && normalizedEvidence.length === 0) {
    throw new Error("At least one saved evidence path in targetCommit is required when outcome is 'verified'.");
  }

  const normalizedChecks: VerificationCheck[] = [];
  if (input.checks !== undefined) {
    if (!Array.isArray(input.checks) || input.checks.length > 50) {
      throw new Error("checks must be an array of up to 50 check entries.");
    }
    for (const check of input.checks) {
      const name = typeof check.name === "string" ? check.name.trim() : "";
      if (!name || name.length > 200) {
        throw new Error("Each check entry requires a non-empty name up to 200 characters.");
      }
      if (!["passed", "failed", "skipped", "inconclusive"].includes(check.status)) {
        throw new Error(`Invalid check status '${String(check.status)}' for check '${name}'.`);
      }
      const detail = check.detail === undefined ? undefined : check.detail.trim();
      if (detail !== undefined && detail.length > 1_000) {
        throw new Error(`Check detail for '${name}' exceeds 1,000 characters.`);
      }
      normalizedChecks.push({ name, status: check.status, ...(detail ? { detail } : {}) });
    }
  }

  const resolved = await resolveRepositoryTarget(workspace, input.targetRef);
  const snapshots = await inspectChangesAtCommit(resolved.workspacePath, resolved.targetCommit, [id]);
  const snap = snapshots.get(id);

  if (!snap || !snap.present) {
    throw new Error(`Active change '${id}' does not exist in targetCommit (${resolved.targetCommit.slice(0, 12)}).`);
  }
  if (snap.unsafeReason || !snap.contentDigest) {
    throw new Error(
      `Active change '${id}' in targetCommit (${resolved.targetCommit.slice(0, 12)}) cannot be assessed: ${snap.unsafeReason ?? "missing OpenSpec content digest"}.`,
    );
  }

  const regularFiles = new Set(snap.regularFiles);
  for (const relPath of normalizedEvidence) {
    if (!regularFiles.has(relPath)) {
      throw new Error(
        `Evidence path '${relPath}' does not exist as a regular non-symlink blob under openspec/changes/${id}/ in targetCommit (${resolved.targetCommit.slice(0, 12)}).`,
      );
    }
  }

  const uncertainties: string[] = [];
  if (resolved.project === null) {
    uncertainties.push("Canonical project (owner/repo) could not be derived unambiguously from remote.origin.url.");
  }
  if (taskId !== null) {
    if (snap.duplicateTaskIds.includes(taskId)) {
      uncertainties.push(`task_id '${taskId}' appears multiple times in targetCommit's tasks.md; checklist mapping is ambiguous.`);
    } else if (!snap.parsedTasks.some(task => task.task_id === taskId)) {
      uncertainties.push(`task_id '${taskId}' was not found as a numbered checkbox in targetCommit's tasks.md.`);
    }
  }
  if (outcome === "verified" && scope === "partial") {
    uncertainties.push(
      `Recorded assessment has partial scope${scopeNote ? ` (${scopeNote})` : ""} and does not establish full target acceptance.`,
    );
  }

  const saved = await saveRepositoryAssessment(dataDir, {
    project: resolved.project,
    repositoryId: resolved.repositoryId,
    targetCommit: resolved.targetCommit,
    targetRefAtRecord: resolved.targetRef,
    change_id: id,
    task_id: taskId,
    changeContentDigest: snap.contentDigest,
    outcome,
    scope,
    scopeNote,
    summary,
    evidencePaths: normalizedEvidence,
    checks: normalizedChecks,
    notes,
  });

  const effective = effectiveStatusForAssessment(saved);

  return {
    recorded: true,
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
    },
    assessment: summarizeAssessment(saved),
    effectiveTargetStatus: effective.targetStatus,
    targetVerified: effective.targetVerified,
    fullAcceptanceMet: effective.fullAcceptanceMet,
    basis: effective.basis,
    authority: CALLER_ASSESSMENT_AUTHORITY,
    uncertainties,
  };
}

export async function verificationStatus(
  workspace: OpenSpecWorkspace,
  input: VerificationStatusInput,
  dataDir: string,
): Promise<VerificationStatusResult> {
  const id = changeId(input.change_id);
  const taskId = validateTaskId(input.task_id);
  const maxOtherAssessments = input.maxOtherAssessments ?? DEFAULT_MAX_ASSESSMENTS;
  if (!Number.isInteger(maxOtherAssessments) || maxOtherAssessments < 1 || maxOtherAssessments > 50) {
    throw new Error("maxOtherAssessments must be an integer between 1 and 50.");
  }

  const resolved = await resolveRepositoryTarget(workspace, input.targetRef);
  const snapshots = await inspectChangesAtCommit(resolved.workspacePath, resolved.targetCommit, [id]);
  const snap = snapshots.get(id) ?? EMPTY_SNAPSHOT;

  const loaded = await loadRepositoryAssessments(dataDir, resolved.repositoryId);
  const uncertainties = [...loaded.uncertainties];

  const evaluated = evaluateTargetVerification({
    assessments: loaded.assessments,
    repositoryId: resolved.repositoryId,
    targetCommit: resolved.targetCommit,
    change_id: id,
    task_id: taskId,
    targetChangePresent: snap.present,
    targetContentDigest: snap.contentDigest,
  });

  if (resolved.project === null) {
    uncertainties.push("Canonical project (owner/repo) could not be derived unambiguously from remote.origin.url.");
  }
  if (!snap.present) {
    uncertainties.push(`Active change '${id}' was not found in targetCommit (${resolved.targetCommit.slice(0, 12)}).`);
  } else if (snap.unsafeReason) {
    uncertainties.push(`Target change tree issue: ${snap.unsafeReason}`);
  }
  if (evaluated.staleTargetAssessments.length > 0) {
    uncertainties.push(
      `${evaluated.staleTargetAssessments.length} assessment(s) on targetCommit did not match the current OpenSpec content digest and were treated as stale.`,
    );
  }

  let taskFoundInTarget: boolean | null | undefined;
  let taskCheckedInTarget: boolean | null | undefined;
  if (taskId !== null) {
    if (!snap.present || snap.tasks.unreadable > 0) {
      taskFoundInTarget = null;
      taskCheckedInTarget = null;
    } else if (snap.duplicateTaskIds.includes(taskId)) {
      taskFoundInTarget = null;
      taskCheckedInTarget = null;
      uncertainties.push(`task_id '${taskId}' appears multiple times in targetCommit's tasks.md; checklist state is ambiguous.`);
    } else {
      const matchedTask = snap.parsedTasks.find(task => task.task_id === taskId);
      taskFoundInTarget = matchedTask !== undefined;
      taskCheckedInTarget = matchedTask ? matchedTask.done : null;
      if (!matchedTask) {
        uncertainties.push(`task_id '${taskId}' was not found as a numbered checkbox in targetCommit's tasks.md.`);
      }
    }
  }

  const boundedTarget = evaluated.exactTargetAssessments.slice(0, DEFAULT_MAX_ASSESSMENTS).map(summarizeAssessment);
  const targetAssessmentsTruncated = Math.max(0, evaluated.exactTargetAssessments.length - boundedTarget.length);

  const boundedTargetTasks = evaluated.targetTaskAssessments.slice(0, DEFAULT_MAX_ASSESSMENTS).map(summarizeAssessment);
  const targetTaskAssessmentsTruncated = Math.max(0, evaluated.targetTaskAssessments.length - boundedTargetTasks.length);

  const boundedOtherRaw = evaluated.otherCommitAssessments.slice(0, maxOtherAssessments);
  const otherCommitAssessmentsTruncated = Math.max(0, evaluated.otherCommitAssessments.length - boundedOtherRaw.length);

  const ancestryMemo = new Map<string, Awaited<ReturnType<typeof computeAncestrySafe>>>();
  const otherCommitAssessments: OtherCommitAssessmentEntry[] = [];
  for (const item of boundedOtherRaw) {
    let ancestry = ancestryMemo.get(item.targetCommit);
    if (!ancestry) {
      ancestry = await computeAncestrySafe(resolved.workspacePath, item.targetCommit, resolved.targetCommit);
      ancestryMemo.set(item.targetCommit, ancestry);
    }
    const contentDigestMatchesTarget = snap.contentDigest !== null && item.changeContentDigest === snap.contentDigest;
    otherCommitAssessments.push({
      ...summarizeAssessment(item),
      gitAncestry: ancestry.gitAncestry,
      mergeBase: ancestry.mergeBase,
      mergeBaseAmbiguous: ancestry.mergeBaseAmbiguous,
      contentDigestMatchesTarget,
      caveat: buildOtherCommitCaveat(
        item.targetCommit,
        resolved.targetCommit,
        ancestry.gitAncestry,
        item.scope,
        item.scopeNote,
        contentDigestMatchesTarget,
      ),
    });
  }

  const boundedEvidence = snap.evidenceCandidates.slice(0, DEFAULT_MAX_EVIDENCE_HINTS);
  const candidateEvidenceTruncated = Math.max(0, snap.evidenceCandidates.length - boundedEvidence.length);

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
    },
    change_id: id,
    task_id: taskId,
    targetChange: {
      present: snap.present,
      contentDigest: snap.contentDigest,
      planning: snap.planning,
      tasks: snap.tasks,
      ...(taskId !== null ? { taskFoundInTarget, taskCheckedInTarget } : {}),
    },
    verification: {
      targetStatus: evaluated.targetStatus,
      targetVerified: evaluated.targetVerified,
      fullAcceptanceMet: evaluated.fullAcceptanceMet,
      basis: evaluated.basis,
      authority: evaluated.authority,
      latestTargetAssessment: evaluated.latestTargetAssessment ? summarizeAssessment(evaluated.latestTargetAssessment) : null,
      targetAssessmentsCount: evaluated.exactTargetAssessments.length,
      targetTaskAssessmentsCount: evaluated.targetTaskAssessments.length,
    },
    targetAssessments: boundedTarget,
    ...(taskId === null ? { targetTaskAssessments: boundedTargetTasks } : {}),
    otherCommitAssessments,
    candidateEvidence: {
      files: boundedEvidence,
      omitted: candidateEvidenceTruncated,
      note: CANDIDATE_EVIDENCE_NOTE,
    },
    omissions: {
      targetAssessmentsTruncated,
      targetTaskAssessmentsTruncated,
      otherCommitAssessmentsTruncated,
      candidateEvidenceTruncated,
    },
    uncertainties,
  };

  const revision = digest(JSON.stringify([
    resolved.workspaceId,
    { targetRef: resolved.targetRef, change_id: id, task_id: taskId, maxOtherAssessments },
    payload,
  ]));

  if (input.knownRevision && input.knownRevision === revision) {
    return {
      project: payload.project,
      repository: payload.repository,
      target: payload.target,
      change_id: payload.change_id,
      task_id: payload.task_id,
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
