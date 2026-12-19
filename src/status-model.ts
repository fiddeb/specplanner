import type {
  IntegrationChangeReport,
  IntegrationStatusResult,
  IntegrationWorktreeChange,
} from "./integration-status.js";
import type {
  ProjectStatusChangeEntry,
  ProjectStatusResult,
} from "./project-status.js";
import type {
  OtherCommitAssessmentEntry,
  RecordVerificationInput,
  RecordVerificationResult,
  VerificationStatusResult,
} from "./verification-status.js";
import type {
  TargetVerificationStatusValue,
  VerificationAssessmentSummary,
  VerificationOutcome,
  VerificationScope,
} from "./verification-store.js";

const SAFE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const CHANGE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_ID_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const RECORD_VERIFICATION_NOTICE =
  "Records a caller-supplied verification assessment in SpecPlanner's private local storage. SpecPlanner never runs repository code, independently proves checks, modifies repository files, or triggers archive.";

export type StatusPanelMode = "connected" | "personal" | "unconnected";

export type OmissionNotice = {
  key: string;
  label: string;
  count: number;
};

export type ChangeDimensionView = {
  change_id: string;
  hasAttentionItems: boolean;
  planningAndTasks: {
    label: "Target planning & tasks";
    presentOnTarget: boolean;
    planningStatus: "complete" | "incomplete" | "unknown" | "absent";
    missingArtifacts: string[];
    planningReason: string | null;
    taskStatus: "complete" | "incomplete" | "unknown" | "absent";
    checked: number;
    total: number;
    remaining: number;
    unreadable: number;
    deltaSpecCount: number;
    archiveCandidates: string[];
    summaryText: string;
  };
  gitIntegration: {
    label: "Cross-worktree Git integration";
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
    summaryText: string;
  };
  contentEquivalence: {
    label: "Content equivalence";
    targetContentDigest: string | null;
    identicalWorktrees: number;
    differentWorktrees: number;
    sourceOnlyWorktrees: number;
    targetOnlyWorktrees: number;
    bothAbsentWorktrees: number;
    unknownWorktrees: number;
    contentEquivalentDivergedWorktrees: number;
    summaryText: string;
  };
  targetVerification: {
    label: "Target verification";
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
    summaryText: string;
  };
};

export type ProjectStatusView = {
  projectLabel: string;
  project: string | null;
  targetRef: string;
  targetFullRef: string | null;
  targetCommit: string;
  targetShortCommit: string;
  checkedOutInWorktrees: string[];
  revision: string;
  summary: NonNullable<ProjectStatusResult["summary"]>;
  changes: ChangeDimensionView[];
  omissionItems: OmissionNotice[];
  worktreeCaveats: OmissionNotice[];
  uncertainties: string[];
};

export type SelectedChangeDetailView = {
  change_id: string;
  targetRef: string;
  targetCommit: string;
  targetShortCommit: string;
  taskIdFilter: string | null;
  targetChangePresent: boolean;
  targetContentDigest: string | null;
  taskFoundInTarget: boolean | null | undefined;
  taskCheckedInTarget: boolean | null | undefined;
  canRecordVerification: boolean;
  integrationReport: IntegrationChangeReport | null;
  worktrees: IntegrationWorktreeChange[];
  omittedWorktrees: { unchangedOrMatched: number; truncated: number };
  targetVerification: {
    targetStatus: TargetVerificationStatusValue;
    targetVerified: boolean;
    fullAcceptanceMet: boolean;
    basis: string;
    authority: string;
    latestTargetAssessment: VerificationAssessmentSummary | null;
    targetAssessments: VerificationAssessmentSummary[];
    targetTaskAssessments: VerificationAssessmentSummary[];
  } | null;
  otherCommitAssessments: OtherCommitAssessmentEntry[];
  candidateEvidence: {
    files: string[];
    omitted: number;
    note: string;
  } | null;
  omissionItems: OmissionNotice[];
  uncertainties: string[];
};

export type RecordVerificationDraft = {
  targetCommit: string;
  change_id: string;
  task_id: string;
  outcome: VerificationOutcome;
  scope: VerificationScope;
  scopeNote: string;
  summary: string;
  selectedEvidencePaths: string[];
  additionalEvidenceText: string;
  notes: string;
};

export type RecordVerificationFormState = {
  taskId: string;
  outcome: VerificationOutcome;
  scope: VerificationScope;
  scopeNote: string;
  summary: string;
  selectedEvidence: string[];
  additionalEvidence: string;
  notes: string;
  errors: string[];
  receipt: RecordVerificationResult | null;
};

export type SelectedDetailState = {
  integrationResult: IntegrationStatusResult | null;
  integrationRevision: string | null;
  verificationResult: VerificationStatusResult | null;
  verificationRevision: string | null;
  loadedDetailKey: string | null;
  detailError: string;
  detailRefreshNote: string;
};

export function createInitialRecordVerificationFormState(taskId = ""): RecordVerificationFormState {
  return {
    taskId,
    outcome: "verified",
    scope: "full",
    scopeNote: "",
    summary: "",
    selectedEvidence: [],
    additionalEvidence: "",
    notes: "",
    errors: [],
    receipt: null,
  };
}

export function createEmptySelectedDetailState(): SelectedDetailState {
  return {
    integrationResult: null,
    integrationRevision: null,
    verificationResult: null,
    verificationRevision: null,
    loadedDetailKey: null,
    detailError: "",
    detailRefreshNote: "",
  };
}

export function shouldFollowUpSelectedDetail(params: {
  refreshedProject: ProjectStatusResult | null;
  initialChangeId: string | null;
  currentChangeId: string | null;
}): boolean {
  return (
    params.refreshedProject !== null &&
    params.initialChangeId !== null &&
    params.currentChangeId === params.initialChangeId
  );
}

export function statusPanelMode(params: {
  app: unknown;
  workspacePath?: string | null;
  preview?: boolean;
}): StatusPanelMode {
  if (params.preview || !params.app || params.workspacePath === undefined) return "unconnected";
  if (params.workspacePath === null) return "personal";
  return params.workspacePath.trim().length > 0 ? "connected" : "unconnected";
}

export function shortSha(sha: string | null | undefined): string {
  if (!sha) return "none";
  return sha.slice(0, 12);
}

export function displayBranch(branch: string | null, detached: boolean): string {
  if (branch) return branch.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch;
  return detached ? "detached HEAD" : "no branch";
}

export function normalizeTargetRef(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const ref = raw.trim();
  if (ref.length === 0 || ref.length > 256) {
    return { ok: false, error: "targetRef must be a non-empty Git ref or commit SHA (1–256 characters)." };
  }
  if (/[\x00-\x1f\x7f\s]/.test(ref)) {
    return { ok: false, error: "targetRef cannot contain whitespace or control characters." };
  }
  if (ref.startsWith("-")) {
    return { ok: false, error: "targetRef cannot start with '-'." };
  }
  if (!SAFE_REF_PATTERN.test(ref)) {
    return { ok: false, error: "targetRef contains unsupported Git ref syntax or characters." };
  }
  if (
    ref.includes("..") ||
    ref.includes("//") ||
    ref.includes("/.") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.endsWith(".") ||
    ref.endsWith(".lock") ||
    ref.includes(".lock/")
  ) {
    return { ok: false, error: "targetRef is not a valid single Git ref or commit SHA." };
  }
  return { ok: true, value: ref };
}

export function normalizeTaskIdFilter(raw: string): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!TASK_ID_VALUE_PATTERN.test(trimmed)) {
    return { ok: false, error: "task_id must be 1–64 safe identifier characters without whitespace (for example '3.2' or 'T-12')." };
  }
  return { ok: true, value: trimmed };
}

export function normalizeEvidencePathInput(rawPath: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.length > 1000) {
    return { ok: false, error: "Each evidence path must be a non-empty relative path (1–1000 characters)." };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed) || trimmed.includes("\\") || trimmed.startsWith("/")) {
    return { ok: false, error: `Invalid evidence path '${trimmed}': must be a relative path inside openspec/changes/<change_id>/.` };
  }
  if (trimmed.startsWith("openspec/changes/")) {
    return { ok: false, error: `Evidence path '${trimmed}' must be relative to openspec/changes/<change_id>/, without the openspec/changes/ prefix.` };
  }
  const parts = trimmed.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    return { ok: false, error: `Invalid evidence path '${trimmed}': traversal or empty path segments are not allowed.` };
  }
  return { ok: true, value: parts.join("/") };
}

export function parseEvidencePaths(
  selected: string[],
  additionalText: string,
): { ok: true; paths: string[] } | { ok: false; error: string } {
  const extra = additionalText
    .split(/[\r\n,]+/)
    .map(item => item.trim())
    .filter(Boolean);
  const combined = [...selected, ...extra];
  const normalized: string[] = [];
  for (const candidate of combined) {
    const checked = normalizeEvidencePathInput(candidate);
    if (!checked.ok) return checked;
    normalized.push(checked.value);
  }
  const unique = [...new Set(normalized)].sort();
  if (unique.length > 100) {
    return { ok: false, error: "At most 100 evidence paths may be supplied." };
  }
  return { ok: true, paths: unique };
}

export function buildRecordVerificationPayload(
  draft: RecordVerificationDraft,
): { ok: true; payload: RecordVerificationInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const targetCommit = draft.targetCommit.trim();
  if (!OID_PATTERN.test(targetCommit)) {
    errors.push("A pinned Git target commit SHA is required before recording verification.");
  }

  const change_id = draft.change_id.trim();
  if (!change_id || change_id === "archive" || change_id.length > 100 || !CHANGE_ID_PATTERN.test(change_id)) {
    errors.push("Selected change_id is invalid.");
  }

  const taskCheck = normalizeTaskIdFilter(draft.task_id);
  if (!taskCheck.ok) errors.push(taskCheck.error);

  if (!["verified", "failed", "inconclusive"].includes(draft.outcome)) {
    errors.push("outcome must be 'verified', 'failed', or 'inconclusive'.");
  }
  if (!["full", "partial"].includes(draft.scope)) {
    errors.push("scope must be 'full' or 'partial'.");
  }

  const scopeNote = draft.scopeNote.trim();
  if (scopeNote.length > 200) {
    errors.push("scopeNote must be at most 200 characters.");
  }

  const summary = draft.summary.trim();
  if (!summary) {
    errors.push("Summary is required and must describe the observed verification outcomes and limits.");
  } else if (summary.length > 10_000) {
    errors.push("Summary must be at most 10,000 characters.");
  }

  const notes = draft.notes.trim();
  if (notes.length > 4_000) {
    errors.push("Notes must be at most 4,000 characters.");
  }

  const evidenceCheck = parseEvidencePaths(draft.selectedEvidencePaths, draft.additionalEvidenceText);
  if (!evidenceCheck.ok) {
    errors.push(evidenceCheck.error);
  } else if (draft.outcome === "verified" && evidenceCheck.paths.length === 0) {
    errors.push("At least one validated target-commit evidence path is required when outcome is 'verified'.");
  }

  if (errors.length > 0 || !taskCheck.ok || !evidenceCheck.ok) {
    return { ok: false, errors };
  }

  const payload: RecordVerificationInput = {
    targetRef: targetCommit,
    change_id,
    ...(taskCheck.value !== null ? { task_id: taskCheck.value } : {}),
    outcome: draft.outcome,
    scope: draft.scope,
    ...(scopeNote ? { scopeNote } : {}),
    summary,
    evidencePaths: evidenceCheck.paths,
    ...(notes ? { notes } : {}),
  };

  return { ok: true, payload };
}

export function projectQueryKey(targetRef: string, includeMatched: boolean): string {
  return JSON.stringify([targetRef, includeMatched]);
}

export function detailQueryKey(
  targetRef: string,
  changeId: string,
  taskId: string | null,
  includeMatched: boolean,
): string {
  return JSON.stringify([targetRef, changeId, taskId, includeMatched]);
}

export function mergeProjectStatusResponse(
  previous: ProjectStatusResult | null,
  next: ProjectStatusResult,
): { data: ProjectStatusResult; revision: string; reusedPrevious: boolean } {
  if (next.unchanged && previous && previous.summary && previous.changes) {
    return {
      data: {
        ...previous,
        project: next.project,
        repository: next.repository,
        target: next.target,
        revision: next.revision,
        unchanged: true,
      },
      revision: next.revision,
      reusedPrevious: true,
    };
  }
  return { data: next, revision: next.revision, reusedPrevious: false };
}

export function mergeIntegrationStatusResponse(
  previous: IntegrationStatusResult | null,
  next: IntegrationStatusResult,
): { data: IntegrationStatusResult; revision: string; reusedPrevious: boolean } {
  if (next.unchanged && previous && previous.changes) {
    return {
      data: {
        ...previous,
        project: next.project,
        repository: next.repository,
        target: next.target,
        revision: next.revision,
        unchanged: true,
      },
      revision: next.revision,
      reusedPrevious: true,
    };
  }
  return { data: next, revision: next.revision, reusedPrevious: false };
}

export function mergeVerificationStatusResponse(
  previous: VerificationStatusResult | null,
  next: VerificationStatusResult,
): { data: VerificationStatusResult; revision: string; reusedPrevious: boolean } {
  if (next.unchanged && previous && previous.verification) {
    return {
      data: {
        ...previous,
        project: next.project,
        repository: next.repository,
        target: next.target,
        revision: next.revision,
        unchanged: true,
      },
      revision: next.revision,
      reusedPrevious: true,
    };
  }
  return { data: next, revision: next.revision, reusedPrevious: false };
}

export function buildChangeDimensionView(entry: ProjectStatusChangeEntry): ChangeDimensionView {
  const planningStatus = entry.target.present ? entry.target.planning.status : "absent";
  const taskStatus = entry.target.present ? entry.target.tasks.status : "absent";

  let planningSummary: string;
  if (!entry.target.present) {
    planningSummary = "Absent on target commit";
  } else {
    const taskPart = entry.target.tasks.total > 0
      ? `${entry.target.tasks.checked}/${entry.target.tasks.total} tasks checked (${entry.target.tasks.remaining} remaining, ${taskStatus})`
      : `tasks ${taskStatus}`;
    const missingPart = entry.target.planning.missingArtifacts.length > 0
      ? ` · missing: ${entry.target.planning.missingArtifacts.join(", ")}`
      : "";
    const unreadablePart = entry.target.tasks.unreadable > 0
      ? ` · ${entry.target.tasks.unreadable} unreadable`
      : "";
    planningSummary = `${taskPart} · planning ${planningStatus}${missingPart}${unreadablePart}`;
  }

  const integrationParts: string[] = [];
  if (entry.integration.hasDiscrepancy) {
    integrationParts.push(
      entry.integration.discrepancyKinds.length > 0
        ? `Discrepancies: ${entry.integration.discrepancyKinds.join(", ")}`
        : "Integration discrepancy detected",
    );
  } else {
    integrationParts.push(`Matched across ${entry.integration.matchedWorktrees}/${entry.integration.worktreesTotal} worktrees`);
  }
  if (entry.integration.unintegratedWorktrees > 0) integrationParts.push(`${entry.integration.unintegratedWorktrees} unintegrated`);
  if (entry.integration.divergedWorktrees > 0) integrationParts.push(`${entry.integration.divergedWorktrees} diverged`);
  if (entry.integration.dirtyWorktrees > 0) integrationParts.push(`${entry.integration.dirtyWorktrees} dirty`);
  if (entry.integration.behindTargetWorktrees > 0) integrationParts.push(`${entry.integration.behindTargetWorktrees} behind target`);
  if (entry.integration.differingTaskIds.length > 0) {
    const omittedSuffix = entry.integration.omittedDifferingTaskIds > 0 ? ` (+${entry.integration.omittedDifferingTaskIds} omitted)` : "";
    integrationParts.push(`differing tasks: ${entry.integration.differingTaskIds.join(", ")}${omittedSuffix}`);
  } else if (entry.integration.unidentifiedTaskDiffCount > 0) {
    integrationParts.push(`${entry.integration.unidentifiedTaskDiffCount} unnumbered task diff(s)`);
  }

  const equivParts: string[] = [];
  if (entry.contentEquivalence.identicalWorktrees > 0) equivParts.push(`${entry.contentEquivalence.identicalWorktrees} identical`);
  if (entry.contentEquivalence.differentWorktrees > 0) equivParts.push(`${entry.contentEquivalence.differentWorktrees} different`);
  if (entry.contentEquivalence.sourceOnlyWorktrees > 0) equivParts.push(`${entry.contentEquivalence.sourceOnlyWorktrees} source-only`);
  if (entry.contentEquivalence.targetOnlyWorktrees > 0) equivParts.push(`${entry.contentEquivalence.targetOnlyWorktrees} target-only`);
  if (entry.contentEquivalence.bothAbsentWorktrees > 0) equivParts.push(`${entry.contentEquivalence.bothAbsentWorktrees} both-absent`);
  if (entry.contentEquivalence.unknownWorktrees > 0) equivParts.push(`${entry.contentEquivalence.unknownWorktrees} unknown`);
  if (entry.contentEquivalence.contentEquivalentDivergedWorktrees > 0) {
    equivParts.push(`${entry.contentEquivalence.contentEquivalentDivergedWorktrees} content-equivalent diverged`);
  }

  const verParts: string[] = [
    entry.verification.targetStatus,
    `full acceptance: ${entry.verification.fullAcceptanceMet ? "yes" : "no"}`,
  ];
  if (entry.verification.otherCommitAssessmentCount > 0) {
    verParts.push(
      `${entry.verification.otherCommitAssessmentCount} other-commit assessment(s) (never verifies target)`,
    );
  }
  if (entry.verification.targetCandidateEvidenceCount > 0) {
    verParts.push(`${entry.verification.targetCandidateEvidenceCount} target evidence hint(s) (unassessed)`);
  }
  if (entry.verification.otherCommitCandidateEvidenceCount > 0) {
    verParts.push(`${entry.verification.otherCommitCandidateEvidenceCount} non-target evidence hint(s)`);
  }

  const hasAttentionItems =
    entry.integration.hasDiscrepancy ||
    !entry.target.present ||
    entry.target.planning.status !== "complete" ||
    entry.target.tasks.status !== "complete" ||
    entry.verification.targetStatus !== "verified";

  return {
    change_id: entry.change_id,
    hasAttentionItems,
    planningAndTasks: {
      label: "Target planning & tasks",
      presentOnTarget: entry.target.present,
      planningStatus,
      missingArtifacts: entry.target.planning.missingArtifacts,
      planningReason: entry.target.planning.reason ?? null,
      taskStatus,
      checked: entry.target.tasks.checked,
      total: entry.target.tasks.total,
      remaining: entry.target.tasks.remaining,
      unreadable: entry.target.tasks.unreadable,
      deltaSpecCount: entry.target.deltaSpecCount,
      archiveCandidates: entry.target.archiveCandidates,
      summaryText: planningSummary,
    },
    gitIntegration: {
      label: "Cross-worktree Git integration",
      hasDiscrepancy: entry.integration.hasDiscrepancy,
      discrepancyKinds: entry.integration.discrepancyKinds,
      worktreesTotal: entry.integration.worktreesTotal,
      unintegratedWorktrees: entry.integration.unintegratedWorktrees,
      divergedWorktrees: entry.integration.divergedWorktrees,
      dirtyWorktrees: entry.integration.dirtyWorktrees,
      behindTargetWorktrees: entry.integration.behindTargetWorktrees,
      matchedWorktrees: entry.integration.matchedWorktrees,
      differingTaskIds: entry.integration.differingTaskIds,
      omittedDifferingTaskIds: entry.integration.omittedDifferingTaskIds,
      unidentifiedTaskDiffCount: entry.integration.unidentifiedTaskDiffCount,
      summaryText: integrationParts.join(" · "),
    },
    contentEquivalence: {
      label: "Content equivalence",
      targetContentDigest: entry.contentEquivalence.targetContentDigest,
      identicalWorktrees: entry.contentEquivalence.identicalWorktrees,
      differentWorktrees: entry.contentEquivalence.differentWorktrees,
      sourceOnlyWorktrees: entry.contentEquivalence.sourceOnlyWorktrees,
      targetOnlyWorktrees: entry.contentEquivalence.targetOnlyWorktrees,
      bothAbsentWorktrees: entry.contentEquivalence.bothAbsentWorktrees,
      unknownWorktrees: entry.contentEquivalence.unknownWorktrees,
      contentEquivalentDivergedWorktrees: entry.contentEquivalence.contentEquivalentDivergedWorktrees,
      summaryText: equivParts.length > 0 ? equivParts.join(" · ") : "No worktree comparisons",
    },
    targetVerification: {
      label: "Target verification",
      targetStatus: entry.verification.targetStatus,
      targetVerified: entry.verification.targetVerified,
      fullAcceptanceMet: entry.verification.fullAcceptanceMet,
      basis: entry.verification.basis,
      authority: entry.verification.authority,
      latestTargetAssessment: entry.verification.latestTargetAssessment,
      targetTaskAssessmentsCount: entry.verification.targetTaskAssessmentsCount,
      otherCommitAssessmentCount: entry.verification.otherCommitAssessmentCount,
      hasCandidateEvidence: entry.verification.hasCandidateEvidence,
      targetCandidateEvidenceCount: entry.verification.targetCandidateEvidenceCount,
      otherCommitCandidateEvidenceCount: entry.verification.otherCommitCandidateEvidenceCount,
      summaryText: verParts.join(" · "),
    },
  };
}

function pushNonZero(list: OmissionNotice[], key: string, label: string, count: number | undefined) {
  if (typeof count === "number" && count > 0) {
    list.push({ key, label, count });
  }
}

export function buildProjectStatusView(result: ProjectStatusResult): ProjectStatusView | null {
  if (!result.summary || !result.changes) return null;

  const omissionItems: OmissionNotice[] = [];
  if (result.omissions) {
    pushNonZero(omissionItems, "matchedChangesOmitted", "Matched and verified changes omitted (enable 'Include matched' to view)", result.omissions.matchedChangesOmitted);
    pushNonZero(omissionItems, "changesTruncated", "Changes truncated by maxChanges limit", result.omissions.changesTruncated);
    pushNonZero(omissionItems, "worktreeEntriesOmittedAsUnchanged", "Matched/unchanged worktree entries omitted", result.omissions.worktreeEntriesOmittedAsUnchanged);
    pushNonZero(omissionItems, "worktreeEntriesTruncated", "Worktree entries truncated by maxWorktrees limit", result.omissions.worktreeEntriesTruncated);
    pushNonZero(omissionItems, "differingTaskIdsTruncated", "Differing task IDs truncated by maxTaskDiffs limit", result.omissions.differingTaskIdsTruncated);
  }

  const worktreeCaveats: OmissionNotice[] = [];
  pushNonZero(worktreeCaveats, "worktreesInaccessible", "Inaccessible or missing worktrees", result.summary.worktreesInaccessible);
  pushNonZero(worktreeCaveats, "worktreesDirty", "Worktrees with local uncommitted changes", result.summary.worktreesDirty);
  pushNonZero(worktreeCaveats, "worktreesDetached", "Detached-HEAD worktrees", result.summary.worktreesDetached);

  return {
    projectLabel: result.project ?? "Local repository (no canonical owner/repo remote)",
    project: result.project,
    targetRef: result.target.ref,
    targetFullRef: result.target.fullRef,
    targetCommit: result.target.commit,
    targetShortCommit: shortSha(result.target.commit),
    checkedOutInWorktrees: result.target.checkedOutInWorktrees,
    revision: result.revision,
    summary: result.summary,
    changes: result.changes.map(buildChangeDimensionView),
    omissionItems,
    worktreeCaveats,
    uncertainties: [...new Set(result.uncertainties ?? [])],
  };
}

export function buildSelectedChangeDetailView(params: {
  change_id: string;
  integration: IntegrationStatusResult | null;
  verification: VerificationStatusResult | null;
}): SelectedChangeDetailView | null {
  const { change_id, integration, verification } = params;
  if (!integration && !verification) return null;

  // Enforce change_id and pinned target.commit parity so stale details can never be displayed or recorded against.
  if (verification && verification.change_id !== change_id) return null;
  if (integration && verification && integration.target.commit !== verification.target.commit) return null;

  const report = integration?.changes?.find(item => item.change_id === change_id) ?? null;
  if (!verification && !report) return null;
  if (integration?.changes && integration.changes.length > 0 && !report) return null;

  const target = verification?.target ?? integration?.target;
  if (!target) return null;

  const targetChangePresent = verification?.targetChange?.present ?? report?.target.present ?? false;
  const targetContentDigest = verification?.targetChange?.contentDigest ?? report?.target.contentDigest ?? null;

  const omissionItems: OmissionNotice[] = [];
  if (report) {
    pushNonZero(omissionItems, "omittedWorktrees.unchangedOrMatched", "Matched/unchanged worktrees omitted for this change", report.omittedWorktrees.unchangedOrMatched);
    pushNonZero(omissionItems, "omittedWorktrees.truncated", "Worktrees truncated for this change", report.omittedWorktrees.truncated);
  }
  if (integration?.omissions) {
    pushNonZero(omissionItems, "integration.differingTasksTruncated", "Differing tasks truncated", integration.omissions.differingTasksTruncated);
    pushNonZero(omissionItems, "integration.dirtyFilesTruncated", "Dirty OpenSpec files truncated", integration.omissions.dirtyFilesTruncated);
  }
  if (verification?.omissions) {
    pushNonZero(omissionItems, "verification.targetAssessmentsTruncated", "Target-commit assessments truncated", verification.omissions.targetAssessmentsTruncated);
    pushNonZero(omissionItems, "verification.targetTaskAssessmentsTruncated", "Target task assessments truncated", verification.omissions.targetTaskAssessmentsTruncated);
    pushNonZero(omissionItems, "verification.otherCommitAssessmentsTruncated", "Other-commit assessments truncated", verification.omissions.otherCommitAssessmentsTruncated);
    pushNonZero(omissionItems, "verification.candidateEvidenceTruncated", "Candidate evidence hints truncated", verification.omissions.candidateEvidenceTruncated);
  }

  const uncertainties = [
    ...new Set([
      ...(integration?.uncertainties ?? []),
      ...(verification?.uncertainties ?? []),
    ]),
  ];

  return {
    change_id,
    targetRef: target.ref,
    targetCommit: target.commit,
    targetShortCommit: shortSha(target.commit),
    taskIdFilter: verification?.task_id ?? null,
    targetChangePresent,
    targetContentDigest,
    taskFoundInTarget: verification?.targetChange?.taskFoundInTarget,
    taskCheckedInTarget: verification?.targetChange?.taskCheckedInTarget,
    canRecordVerification: Boolean(targetChangePresent && targetContentDigest),
    integrationReport: report,
    worktrees: report?.worktrees ?? [],
    omittedWorktrees: report?.omittedWorktrees ?? { unchangedOrMatched: 0, truncated: 0 },
    targetVerification: verification?.verification
      ? {
          targetStatus: verification.verification.targetStatus,
          targetVerified: verification.verification.targetVerified,
          fullAcceptanceMet: verification.verification.fullAcceptanceMet,
          basis: verification.verification.basis,
          authority: verification.verification.authority,
          latestTargetAssessment: verification.verification.latestTargetAssessment,
          targetAssessments: verification.targetAssessments ?? [],
          targetTaskAssessments: verification.targetTaskAssessments ?? [],
        }
      : null,
    otherCommitAssessments: verification?.otherCommitAssessments ?? [],
    candidateEvidence: verification?.candidateEvidence ?? null,
    omissionItems,
    uncertainties,
  };
}
