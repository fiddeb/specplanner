import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { changeId } from "./openspec.js";

export const CALLER_ASSESSMENT_AUTHORITY =
  "SpecPlanner records caller-supplied verification assessments in private local storage; it never executes repository code or independently proves checks.";

export const UNVERIFIED_TARGET_BASIS =
  "Checked tasks, planning artifacts, Git ancestry, content equivalence, and evidence files from this or other branches/builds do not establish verified acceptance on target.commit. Explicit target-commit verification assessment is required.";

const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const TASK_ID_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_ASSESSMENT_FILE_BYTES = 1_000_000;
const VERIFICATION_LOCK_NAME = ".verification-write-lock";
const VERIFICATION_LOCK_TIMEOUT_MS = 5_000;
const VERIFICATION_LOCK_RETRY_MS = 15;

export type VerificationOutcome = "verified" | "failed" | "inconclusive";
export type VerificationScope = "full" | "partial";
export type TargetVerificationStatusValue = "verified" | "partial" | "failed" | "inconclusive" | "unverified";

export type VerificationCheck = {
  name: string;
  status: "passed" | "failed" | "skipped" | "inconclusive";
  detail?: string;
};

export type VerificationAssessment = {
  schemaVersion: 1;
  id: string;
  sequence: number;
  project: string | null;
  repositoryId: string;
  targetCommit: string;
  targetRefAtRecord: string;
  change_id: string;
  task_id: string | null;
  changeContentDigest: string;
  outcome: VerificationOutcome;
  scope: VerificationScope;
  scopeNote: string | null;
  summary: string;
  evidencePaths: string[];
  checks: VerificationCheck[];
  notes: string | null;
  assessedAt: string;
  authority: string;
};

export type VerificationAssessmentSummary = {
  id: string;
  targetCommit: string;
  change_id: string;
  task_id: string | null;
  changeContentDigest: string;
  outcome: VerificationOutcome;
  scope: VerificationScope;
  scopeNote: string | null;
  summary: string;
  evidencePaths: string[];
  checks: VerificationCheck[];
  notes: string | null;
  assessedAt: string;
};

export type EvaluatedVerification = {
  targetStatus: TargetVerificationStatusValue;
  targetVerified: boolean;
  fullAcceptanceMet: boolean;
  basis: string;
  authority: string;
  latestTargetAssessment: VerificationAssessment | null;
  exactTargetAssessments: VerificationAssessment[];
  staleTargetAssessments: VerificationAssessment[];
  targetTaskAssessments: VerificationAssessment[];
  otherCommitAssessments: VerificationAssessment[];
};

export function validateTaskId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() !== value || !TASK_ID_VALUE_PATTERN.test(value)) {
    throw new Error("task_id must be 1–64 safe identifier characters without whitespace (for example '3.2' or 'T-12').");
  }
  return value;
}

export function validateEvidencePath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > 1000) {
    throw new Error("Each evidence path must be a non-empty relative path (1–1000 characters).");
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath) || rawPath.includes("\\") || rawPath.startsWith("/")) {
    throw new Error(`Invalid evidence path '${rawPath}': must be a relative path inside openspec/changes/<change_id>/.`);
  }
  if (rawPath.startsWith("openspec/changes/")) {
    throw new Error(`Evidence path '${rawPath}' must be relative to openspec/changes/<change_id>/, without the openspec/changes/ prefix.`);
  }
  const parts = rawPath.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    throw new Error(`Invalid evidence path '${rawPath}': traversal or empty path segments are not allowed.`);
  }
  return parts.join("/");
}

export function summarizeAssessment(record: VerificationAssessment): VerificationAssessmentSummary {
  return {
    id: record.id,
    targetCommit: record.targetCommit,
    change_id: record.change_id,
    task_id: record.task_id,
    changeContentDigest: record.changeContentDigest,
    outcome: record.outcome,
    scope: record.scope,
    scopeNote: record.scopeNote,
    summary: record.summary,
    evidencePaths: record.evidencePaths,
    checks: record.checks,
    notes: record.notes,
    assessedAt: record.assessedAt,
  };
}

export function verificationsDirectory(dataDir: string, repositoryId: string): string {
  if (!SHA256_PATTERN.test(repositoryId)) {
    throw new Error("Invalid repositoryId for verification storage.");
  }
  return join(dataDir, `workspace-${repositoryId}`, "verifications");
}

function isValidCheck(value: unknown): value is VerificationCheck {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.name !== "string" || !candidate.name.trim() || candidate.name.length > 200) return false;
  if (!["passed", "failed", "skipped", "inconclusive"].includes(String(candidate.status))) return false;
  if (candidate.detail !== undefined && (typeof candidate.detail !== "string" || candidate.detail.length > 1000)) return false;
  return true;
}

function parseStoredAssessment(raw: unknown, expectedRepositoryId: string): VerificationAssessment | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) return null;
  if (typeof obj.id !== "string" || !UUID_PATTERN.test(obj.id)) return null;
  if (obj.repositoryId !== expectedRepositoryId) return null;
  if (typeof obj.targetCommit !== "string" || !OID_PATTERN.test(obj.targetCommit)) return null;
  if (typeof obj.targetRefAtRecord !== "string" || !obj.targetRefAtRecord) return null;
  if (typeof obj.change_id !== "string") return null;
  try {
    changeId(obj.change_id);
  } catch {
    return null;
  }
  if (obj.task_id !== null && (typeof obj.task_id !== "string" || !TASK_ID_VALUE_PATTERN.test(obj.task_id))) return null;
  if (typeof obj.changeContentDigest !== "string" || !SHA256_PATTERN.test(obj.changeContentDigest)) return null;
  if (!["verified", "failed", "inconclusive"].includes(String(obj.outcome))) return null;
  if (!["full", "partial"].includes(String(obj.scope))) return null;
  if (obj.scopeNote !== null && (typeof obj.scopeNote !== "string" || !obj.scopeNote.trim())) return null;
  if (typeof obj.summary !== "string" || !obj.summary.trim()) return null;
  if (!Array.isArray(obj.evidencePaths)) return null;
  const evidencePaths: string[] = [];
  for (const item of obj.evidencePaths) {
    if (typeof item !== "string") return null;
    try {
      evidencePaths.push(validateEvidencePath(item));
    } catch {
      return null;
    }
  }
  if (!Array.isArray(obj.checks) || !obj.checks.every(isValidCheck)) return null;
  if (obj.notes !== null && typeof obj.notes !== "string") return null;
  if (typeof obj.assessedAt !== "string" || Number.isNaN(Date.parse(obj.assessedAt))) return null;
  const sequence = typeof obj.sequence === "number" && Number.isSafeInteger(obj.sequence) && obj.sequence >= 0 ? obj.sequence : 0;
  const project = obj.project === null || typeof obj.project === "string" ? obj.project : null;
  const authority = typeof obj.authority === "string" && obj.authority.trim() ? obj.authority : CALLER_ASSESSMENT_AUTHORITY;

  return {
    schemaVersion: 1,
    id: obj.id,
    sequence,
    project,
    repositoryId: expectedRepositoryId,
    targetCommit: obj.targetCommit,
    targetRefAtRecord: obj.targetRefAtRecord,
    change_id: obj.change_id,
    task_id: obj.task_id,
    changeContentDigest: obj.changeContentDigest,
    outcome: obj.outcome as VerificationOutcome,
    scope: obj.scope as VerificationScope,
    scopeNote: obj.scopeNote,
    summary: obj.summary,
    evidencePaths,
    checks: obj.checks,
    notes: obj.notes,
    assessedAt: obj.assessedAt,
    authority,
  };
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Primary order is monotonic storage sequence descending so clock step-backs (NTP)
// cannot let an older assessment override a newer one; assessedAt and id break ties.
export function compareAssessmentsNewestFirst(a: VerificationAssessment, b: VerificationAssessment): number {
  if (b.sequence !== a.sequence) return b.sequence - a.sequence;
  const timeCmp = compareCodePoint(b.assessedAt, a.assessedAt);
  if (timeCmp !== 0) return timeCmp;
  return compareCodePoint(a.id, b.id);
}

async function acquireVerificationWriteLock(dir: string): Promise<() => Promise<void>> {
  const lockPath = join(dir, VERIFICATION_LOCK_NAME);
  const deadline = Date.now() + VERIFICATION_LOCK_TIMEOUT_MS;
  while (true) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      return async () => {
        await rm(lockPath, { recursive: true, force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw new Error(
          "Another SpecPlanner verification write is in progress for this repository. Retry after it finishes; never remove an active lock.",
        );
      }
      await new Promise(resolve => setTimeout(resolve, VERIFICATION_LOCK_RETRY_MS));
    }
  }
}

export async function loadRepositoryAssessments(
  dataDir: string,
  repositoryId: string,
): Promise<{ assessments: VerificationAssessment[]; uncertainties: string[] }> {
  const dir = verificationsDirectory(dataDir, repositoryId);
  let names: string[];
  try {
    names = (await readdir(dir)).filter(name => name.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { assessments: [], uncertainties: [] };
    }
    return {
      assessments: [],
      uncertainties: [`Unable to read private verification directory: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const assessments: VerificationAssessment[] = [];
  const uncertainties: string[] = [];

  for (const name of names) {
    const filePath = join(dir, name);
    try {
      const st = await lstat(filePath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_ASSESSMENT_FILE_BYTES) {
        uncertainties.push(`Skipped invalid or oversized private verification record '${name}'.`);
        continue;
      }
      const parsed = parseStoredAssessment(JSON.parse(await readFile(filePath, "utf8")), repositoryId);
      if (!parsed) {
        uncertainties.push(`Skipped malformed or repository-mismatched verification record '${name}'.`);
        continue;
      }
      assessments.push(parsed);
    } catch {
      uncertainties.push(`Skipped unreadable private verification record '${name}'.`);
    }
  }

  assessments.sort(compareAssessmentsNewestFirst);
  return { assessments, uncertainties };
}

export async function saveRepositoryAssessment(
  dataDir: string,
  draft: Omit<VerificationAssessment, "schemaVersion" | "id" | "sequence" | "assessedAt" | "authority">,
): Promise<VerificationAssessment> {
  const dir = verificationsDirectory(dataDir, draft.repositoryId);
  await mkdir(dir, { recursive: true, mode: 0o700 });

  const release = await acquireVerificationWriteLock(dir);
  try {
    const existing = await loadRepositoryAssessments(dataDir, draft.repositoryId);
    const maxSequence = existing.assessments.reduce((max, item) => Math.max(max, item.sequence), 0);

    const record: VerificationAssessment = {
      schemaVersion: 1,
      id: randomUUID(),
      sequence: maxSequence + 1,
      ...draft,
      assessedAt: new Date().toISOString(),
      authority: CALLER_ASSESSMENT_AUTHORITY,
    };

    const temporary = join(dir, `${record.id}.${randomUUID()}.tmp`);
    const finalPath = join(dir, `${record.id}.json`);
    let renamed = false;
    await writeFile(temporary, JSON.stringify(record, null, 2), { flag: "wx", mode: 0o600 });
    try {
      await rename(temporary, finalPath);
      renamed = true;
    } finally {
      if (!renamed) {
        await unlink(temporary).catch(() => {});
      }
    }
    return record;
  } finally {
    await release();
  }
}

export function effectiveStatusForAssessment(assessment: Pick<VerificationAssessment, "outcome" | "scope" | "scopeNote">): {
  targetStatus: Exclude<TargetVerificationStatusValue, "unverified">;
  targetVerified: boolean;
  fullAcceptanceMet: boolean;
  basis: string;
} {
  if (assessment.outcome === "verified" && assessment.scope === "full") {
    return {
      targetStatus: "verified",
      targetVerified: true,
      fullAcceptanceMet: true,
      basis: `Caller recorded a full-scope 'verified' assessment bound to target.commit and this change's OpenSpec content digest. ${CALLER_ASSESSMENT_AUTHORITY}`,
    };
  }
  if (assessment.outcome === "verified" && assessment.scope === "partial") {
    const scopeDetail = assessment.scopeNote ? ` (${assessment.scopeNote})` : "";
    return {
      targetStatus: "partial",
      targetVerified: false,
      fullAcceptanceMet: false,
      basis: `Latest exact target.commit assessment has partial scope${scopeDetail} and does not establish full verified acceptance on target.commit. ${CALLER_ASSESSMENT_AUTHORITY}`,
    };
  }
  if (assessment.outcome === "failed") {
    return {
      targetStatus: "failed",
      targetVerified: false,
      fullAcceptanceMet: false,
      basis: `Latest exact target.commit assessment recorded outcome 'failed'; target.commit is not verified. ${CALLER_ASSESSMENT_AUTHORITY}`,
    };
  }
  return {
    targetStatus: "inconclusive",
    targetVerified: false,
    fullAcceptanceMet: false,
    basis: `Latest exact target.commit assessment recorded outcome 'inconclusive'; target.commit is not verified. ${CALLER_ASSESSMENT_AUTHORITY}`,
  };
}

export function evaluateTargetVerification(params: {
  assessments: VerificationAssessment[];
  repositoryId: string;
  targetCommit: string;
  change_id: string;
  task_id: string | null;
  targetChangePresent: boolean;
  targetContentDigest: string | null;
}): EvaluatedVerification {
  const { assessments, repositoryId, targetCommit, change_id, task_id, targetChangePresent, targetContentDigest } = params;
  const scopedChange = assessments
    .filter(item => item.repositoryId === repositoryId && item.change_id === change_id)
    .sort(compareAssessmentsNewestFirst);

  const exactTargetAssessments: VerificationAssessment[] = [];
  const staleTargetAssessments: VerificationAssessment[] = [];
  const targetTaskAssessments: VerificationAssessment[] = [];
  const otherCommitAssessments: VerificationAssessment[] = [];

  for (const item of scopedChange) {
    if (task_id !== null && item.task_id !== task_id) {
      continue;
    }
    if (item.targetCommit !== targetCommit) {
      otherCommitAssessments.push(item);
      continue;
    }
    const digestMatches = targetChangePresent && targetContentDigest !== null && item.changeContentDigest === targetContentDigest;
    if (task_id === null && item.task_id !== null) {
      if (digestMatches) targetTaskAssessments.push(item);
      continue;
    }
    if (digestMatches) {
      exactTargetAssessments.push(item);
    } else {
      staleTargetAssessments.push(item);
    }
  }

  const latest = exactTargetAssessments[0] ?? null;
  if (!latest) {
    return {
      targetStatus: "unverified",
      targetVerified: false,
      fullAcceptanceMet: false,
      basis: UNVERIFIED_TARGET_BASIS,
      authority: CALLER_ASSESSMENT_AUTHORITY,
      latestTargetAssessment: null,
      exactTargetAssessments,
      staleTargetAssessments,
      targetTaskAssessments,
      otherCommitAssessments,
    };
  }

  const evaluated = effectiveStatusForAssessment(latest);
  return {
    ...evaluated,
    authority: CALLER_ASSESSMENT_AUTHORITY,
    latestTargetAssessment: latest,
    exactTargetAssessments,
    staleTargetAssessments,
    targetTaskAssessments,
    otherCommitAssessments,
  };
}
