import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { digest } from "./context.js";
import { changeId, OpenSpecWorkspace } from "./openspec.js";
import { archiveMatchesChange } from "./review-history.js";
import {
  evaluateTargetVerification,
  loadRepositoryAssessments,
  summarizeAssessment,
  UNVERIFIED_TARGET_BASIS,
  type EvaluatedVerification,
  type VerificationAssessment,
  type VerificationAssessmentSummary,
} from "./verification-store.js";

const CHANGE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const ZERO_OID_PATTERN = /^0{40}(?:0{24})?$/;
const EVIDENCE_PATTERN = /(?:verif|test|check|review|evidence)/i;

// Matches OpenSpec 2.0.0's task-progress checkbox grammar so committed Git blobs
// and working-tree files yield identical counts and statuses to `change_status`.
const TASK_LINE_PATTERN = /^\s*(?:[-*+]|\d{1,9}[.)])\s*\[(?:\s*([^\]\s]?)\s*\](?![([])|\s+\])\s*(.*)/;
const TASK_TEXT_BREAK_PATTERN = new RegExp([
  /^\s*$/,
  /^\s*#{1,6}(?:\s|$)/,
  /^\s*(?:```|~~~)/,
  /^\s*>/,
  /^\s*<[!?]/,
  /^\s*(?:=+|-+)\s*$/,
  /^\s*([-*_])(?:\s*\1){2,}\s*$/,
  /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/,
].map(part => part.source).join("|"));
const HARD_BREAK_PATTERN = /(?<!\\)(?:\\\\)*\\$/;
// Conservative structured task IDs: dotted hierarchical (e.g. "3.2", "1.2.1") or uppercase prefix ("T-12").
// Avoids mistaking plain quantities like "2 retries" for task IDs.
const TASK_ID_PATTERN = /^((?:\d+(?:\.\d+)+)|(?:[A-Z][A-Z0-9]*-\d+))(?=[\s:).,]|$)/;

const MAX_TREE_ENTRIES = 10_000;
const MAX_READ_BYTES = 1_000_000;
const MAX_BATCH_BYTES = 8_000_000;
const MAX_DIRTY_FILES_PER_CHANGE = 20;
const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER = 8_000_000;

export const DEFAULT_MAX_CHANGES = 20;
export const DEFAULT_MAX_WORKTREES = 20;
export const DEFAULT_MAX_TASK_DIFFS = 20;

export type GitAncestry = "same_commit" | "ahead_of_target" | "merged_ancestor" | "diverged" | "unrelated" | "unknown";
export type ContentEquivalence = "identical" | "different" | "source_only" | "target_only" | "both_absent" | "unknown";
export type ChangeSyncState =
  | "matched"
  | "unchanged_since_base"
  | "behind_target"
  | "ahead_of_target"
  | "removed_ahead_of_target"
  | "diverged_change"
  | "content_equivalent_diverged"
  | "local_only"
  | "uncertain";

export type TaskCountsSummary = {
  status: "complete" | "incomplete" | "unknown";
  checked: number;
  total: number;
  remaining: number;
  unreadable: number;
};

export type PlanningSummary = {
  status: "complete" | "incomplete" | "unknown";
  missingArtifacts: string[];
  reason?: string;
};

export type DifferingTask = {
  task_id: string;
  sourceDone: boolean | null;
  targetDone: boolean | null;
};

export type WorktreeOverview = {
  worktreePath: string;
  branch: string | null;
  headCommit: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  unborn: boolean;
  accessible: boolean;
  worktreeDirty: boolean | null;
  gitAncestry: GitAncestry;
  mergeBase: string | null;
  mergeBaseAmbiguous: boolean;
  statusReason?: string;
};

export type IntegrationWorktreeChange = {
  worktreePath: string;
  branch: string | null;
  detached: boolean;
  sourceCommit: string | null;
  targetCommit: string;
  mergeBase: string | null;
  mergeBaseAmbiguous: boolean;
  gitAncestry: GitAncestry;
  contentEquivalence: ContentEquivalence;
  syncState: ChangeSyncState;
  hasDiscrepancy: boolean;
  committed: {
    present: boolean;
    contentDigest: string | null;
    planning: PlanningSummary;
    tasks: TaskCountsSummary;
    evidenceCandidateCount: number;
    deltaSpecCount: number;
    differingTaskIds: string[];
    differingTasks: DifferingTask[];
    omittedDifferingTasks: number;
    unidentifiedTaskDiffCount: number;
    taskComparisonNote?: string;
  };
  localUncommitted: {
    worktreeDirty: boolean;
    changeDirty: boolean;
    dirtyOutsideChange: boolean;
    changedFiles: { path: string; status: string }[];
    omittedChangedFiles: number;
    workingTreeContentDigest: string | null;
    matchesTargetContent: boolean | null;
    tasks: TaskCountsSummary | null;
    differingTaskIdsVsHead: string[];
    differingTaskIdsVsTarget: string[];
    omittedDifferingTasksVsTarget: number;
  };
  notes: string[];
};

export type IntegrationChangeReport = {
  change_id: string;
  hasDiscrepancy: boolean;
  discrepancyKinds: string[];
  target: {
    present: boolean;
    commit: string;
    contentDigest: string | null;
    planning: PlanningSummary;
    tasks: TaskCountsSummary;
    evidenceCandidateCount: number;
    deltaSpecCount: number;
    archiveCandidates: string[];
  };
  verification: {
    targetStatus: "verified" | "unverified";
    basis: string;
    latestTargetAssessment?: VerificationAssessmentSummary;
    assessmentNote?: string;
    otherCommitAssessmentCount?: number;
    sourceEvidenceNote?: string;
  };
  worktrees: IntegrationWorktreeChange[];
  omittedWorktrees: {
    unchangedOrMatched: number;
    truncated: number;
  };
};

export type IntegrationStatusInput = {
  targetRef: string;
  change_id?: string;
  includeMatched?: boolean;
  maxChanges?: number;
  maxWorktrees?: number;
  maxTaskDiffs?: number;
  knownRevision?: string;
};

export type IntegrationStatusResult = {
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
    changesWithDiscrepancies: number;
    changesMatched: number;
    behindTargetWorktreeEntries: number;
  };
  worktrees?: WorktreeOverview[];
  changes?: IntegrationChangeReport[];
  omissions?: {
    matchedChangesOmitted: number;
    changesTruncated: number;
    worktreeEntriesOmittedAsUnchanged: number;
    worktreeEntriesTruncated: number;
    differingTasksTruncated: number;
    dirtyFilesTruncated: number;
  };
  uncertainties?: string[];
};

export type ParsedTask = {
  task_id: string | null;
  done: boolean;
  description: string;
  path: string;
  line: number;
};

type RawWorktreeEntry = {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  prunableReason?: string;
};

type InspectedWorktree = WorktreeOverview & {
  dirtyChangeFiles: Map<string, { path: string; status: string }[]>;
  dirtyOutsideAnyChange: boolean;
  workingTreeChangeIds: Set<string>;
  objectFormat: "sha1" | "sha256";
};

type TreeFileRecord = {
  relPath: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  oid: string;
  size: number | null;
};

export type ChangeSnapshot = {
  present: boolean;
  contentDigest: string | null;
  planning: PlanningSummary;
  tasks: TaskCountsSummary;
  parsedTasks: ParsedTask[];
  duplicateTaskIds: string[];
  regularFiles: string[];
  evidenceCandidates: string[];
  evidenceCandidateCount: number;
  deltaSpecCount: number;
  unsafeReason?: string;
};

export type ResolvedRepositoryTarget = {
  workspacePath: string;
  workspaceId: string;
  commonDir: string;
  repositoryId: string;
  project: string | null;
  targetRef: string;
  fullRef: string | null;
  targetCommit: string;
  objectFormat: "sha1" | "sha256";
};

export type CollectedIntegrationChange = {
  change_id: string;
  hasDiscrepancy: boolean;
  discrepancyKinds: string[];
  targetSnap: ChangeSnapshot;
  archiveCandidates: string[];
  allWorktrees: IntegrationWorktreeChange[];
  anySourceEvidenceOnOtherCommit: boolean;
  evaluatedVerification: EvaluatedVerification;
};

export type CollectedIntegrationData = {
  resolved: ResolvedRepositoryTarget;
  worktreesOverview: WorktreeOverview[];
  accessibleWorktreesCount: number;
  dirtyWorktreesCount: number;
  detachedWorktreesCount: number;
  checkedOutInWorktrees: string[];
  behindTargetWorktreeEntries: number;
  changes: CollectedIntegrationChange[];
  assessments: VerificationAssessment[];
  uncertainties: string[];
};

export function validateTargetRef(ref: string): string {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 256) {
    throw new Error("targetRef must be a non-empty Git ref or commit SHA (1–256 characters).");
  }
  if (ref.trim() !== ref || /[\x00-\x1f\x7f\s]/.test(ref)) {
    throw new Error("targetRef cannot contain whitespace or control characters.");
  }
  if (ref.startsWith("-")) {
    throw new Error("targetRef cannot start with '-'.");
  }
  if (!SAFE_REF_PATTERN.test(ref)) {
    throw new Error("targetRef contains unsupported Git ref syntax or characters.");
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
    throw new Error("targetRef is not a valid single Git ref or commit SHA.");
  }
  return ref;
}

export function parseCanonicalProject(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../") || /^file:/i.test(trimmed)) {
    return null;
  }
  let pathPart: string | null = null;
  const scp = trimmed.match(/^(?:[^/@\s]+@)?([A-Za-z0-9.-]+):([^/\s].*)$/);
  if (scp && !trimmed.includes("://")) {
    pathPart = scp[2];
  } else {
    try {
      const parsed = new URL(trimmed);
      if (!["http:", "https:", "ssh:", "git:"].includes(parsed.protocol) || !parsed.hostname) return null;
      pathPart = parsed.pathname.replace(/^\/+/, "");
    } catch {
      return null;
    }
  }
  if (!pathPart) return null;
  const cleaned = pathPart.replace(/\/+$/, "").replace(/\.git$/i, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [owner, repo] = segments;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`;
}

export function parseTasksFromMarkdown(content: string, relativePath: string): { tasks: ParsedTask[]; duplicateTaskIds: string[] } {
  const tasks: ParsedTask[] = [];
  let current: ParsedTask | undefined;
  for (const [index, rawLine] of content.split("\n").entries()) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const match = line.match(TASK_LINE_PATTERN);
    if (match) {
      const description = match[2].trim();
      const idMatch = description.match(TASK_ID_PATTERN);
      current = {
        task_id: idMatch ? idMatch[1] : null,
        done: (match[1] ?? "").toLowerCase() === "x",
        description,
        path: relativePath,
        line: index + 1,
      };
      tasks.push(current);
    } else if (current && !TASK_TEXT_BREAK_PATTERN.test(line)) {
      const head = HARD_BREAK_PATTERN.test(current.description)
        ? current.description.slice(0, -1).trimEnd()
        : current.description;
      current.description = head ? `${head} ${line.trim()}` : line.trim();
      if (!current.task_id) {
        const idMatch = current.description.match(TASK_ID_PATTERN);
        if (idMatch) current.task_id = idMatch[1];
      }
    } else {
      current = undefined;
    }
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const task of tasks) {
    if (!task.task_id) continue;
    if (seen.has(task.task_id)) duplicates.add(task.task_id);
    seen.add(task.task_id);
  }
  return { tasks, duplicateTaskIds: [...duplicates].sort() };
}

function gitEnv() {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GIT_SSH_COMMAND: "false",
    LC_ALL: "C",
    NO_COLOR: "1",
  };
}

// Read-only git flags disable pagers, optional locks, fsmonitor, auto-gc, colors, and hooks.
// Note: repository-local git clean/smudge filters remain part of the local Git trust boundary.
const READ_ONLY_GIT_FLAGS = [
  "--no-pager",
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "gc.auto=0",
  "-c",
  "color.ui=never",
  "-c",
  "core.hooksPath=/dev/null",
];

async function gitExec(cwd: string, args: string[], allowExitCodes: number[] = [0]): Promise<{ code: number; stdout: string; stderr: string }> {
  return await new Promise((resolvePromise, reject) => {
    execFile(
      "git",
      [...READ_ONLY_GIT_FLAGS, ...args],
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: "utf8", env: gitEnv() },
      (error, stdout, stderr) => {
        if (!error) return resolvePromise({ code: 0, stdout, stderr });
        const numericCode = typeof error.code === "number" ? error.code : -1;
        if (allowExitCodes.includes(numericCode)) {
          return resolvePromise({ code: numericCode, stdout, stderr });
        }
        reject(new Error((stderr.trim() || error.message).slice(0, 2000)));
      },
    );
  });
}

async function gitCatFileBatch(cwd: string, oids: string[]): Promise<Map<string, Buffer>> {
  const unique = [...new Set(oids)];
  const results = new Map<string, Buffer>();
  if (unique.length === 0) return results;

  return await new Promise((resolvePromise, reject) => {
    const child = spawn("git", [...READ_ONLY_GIT_FLAGS, "cat-file", "--batch"], {
      cwd,
      env: gitEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let closed = false;

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(new Error(message));
    };

    const timer = setTimeout(() => fail("Timed out reading Git objects."), GIT_TIMEOUT_MS);

    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if ((settled || closed) && error.code === "EPIPE") return;
      if (settled) return;
      fail(error.message);
    });
    child.on("exit", () => {
      closed = true;
    });

    child.stdout.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BATCH_BYTES) {
        fail("Git object read exceeded the bounded batch buffer limit.");
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });
    child.on("error", error => fail(error.message));
    child.on("close", code => {
      closed = true;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        return reject(new Error(stderr.slice(0, 2000) || `git cat-file --batch exited with code ${code}.`));
      }
      const buffer = Buffer.concat(chunks);
      let cursor = 0;
      for (const requested of unique) {
        const newline = buffer.indexOf(0x0a, cursor);
        if (newline === -1) return reject(new Error("Unexpected EOF while parsing git cat-file --batch output."));
        const header = buffer.subarray(cursor, newline).toString("utf8");
        cursor = newline + 1;
        if (header.endsWith(" missing")) continue;
        const parts = header.split(" ");
        const oid = parts[0];
        const size = Number(parts[2]);
        if (!Number.isSafeInteger(size) || size < 0 || cursor + size > buffer.length) {
          return reject(new Error(`Malformed git cat-file header for ${requested}.`));
        }
        results.set(oid, buffer.subarray(cursor, cursor + size));
        cursor += size + 1; // trailing LF after object payload
      }
      resolvePromise(results);
    });

    child.stdin.end(`${unique.join("\n")}\n`);
  });
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gitBlobOid(content: Buffer, format: "sha1" | "sha256"): string {
  return createHash(format).update(`blob ${content.length}\0`).update(content).digest("hex");
}

async function gitBlobOidFromFile(absPath: string, expectedSize: number, format: "sha1" | "sha256"): Promise<string> {
  return await new Promise((resolvePromise, reject) => {
    const hash = createHash(format);
    hash.update(`blob ${expectedSize}\0`);
    let bytesRead = 0;
    const stream = createReadStream(absPath);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bytesRead += buf.length;
      hash.update(buf);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      if (bytesRead !== expectedSize) {
        reject(new Error(`File size changed while hashing '${absPath}' (expected ${expectedSize} bytes, read ${bytesRead}).`));
        return;
      }
      resolvePromise(hash.digest("hex"));
    });
  });
}

export function contentDigestFromEntries(entries: { relPath: string; oid: string }[]): string {
  const sorted = [...entries].sort((a, b) => compareCodePoint(a.relPath, b.relPath));
  return digest(JSON.stringify(sorted.map(entry => [entry.relPath, entry.oid])));
}

function parseWorktreeListPorcelain(output: string): RawWorktreeEntry[] {
  const tokens = output.split("\0");
  const entries: RawWorktreeEntry[] = [];
  let current: RawWorktreeEntry | null = null;

  const flush = () => {
    if (current && current.path) entries.push(current);
    current = null;
  };

  for (const token of tokens) {
    if (token === "") {
      flush();
      continue;
    }
    if (token.startsWith("worktree ")) {
      flush();
      current = {
        path: token.slice("worktree ".length),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      };
    } else if (!current) {
      continue;
    } else if (token.startsWith("HEAD ")) {
      current.head = token.slice("HEAD ".length);
    } else if (token.startsWith("branch ")) {
      current.branch = token.slice("branch ".length);
    } else if (token === "detached") {
      current.detached = true;
    } else if (token === "bare") {
      current.bare = true;
    } else if (token === "locked" || token.startsWith("locked ")) {
      current.locked = true;
    } else if (token === "prunable") {
      current.prunable = true;
    } else if (token.startsWith("prunable ")) {
      current.prunable = true;
      current.prunableReason = token.slice("prunable ".length).trim();
    }
  }
  flush();
  return entries;
}

function parsePorcelainStatus(output: string): { path: string; origPath?: string; status: string }[] {
  const tokens = output.split("\0");
  const records: { path: string; origPath?: string; status: string }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (token.length < 4 || token[2] !== " ") continue;
    const status = token.slice(0, 2);
    const path = token.slice(3);
    let origPath: string | undefined;
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      origPath = tokens[++i];
    }
    records.push({ path, origPath, status });
  }
  return records;
}

function extractChangeIdFromRepoPath(repoPath: string): { id: string; relPath: string } | null {
  if (!repoPath.startsWith("openspec/changes/")) return null;
  const rest = repoPath.slice("openspec/changes/".length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const id = rest.slice(0, slash);
  const relPath = rest.slice(slash + 1);
  if (!relPath || id === "archive" || id.length > 100 || !CHANGE_ID_PATTERN.test(id)) return null;
  return { id, relPath };
}

function parseOpenSpecYaml(content: string): { schema: string; skipSpecs: boolean; error?: string } {
  let schema = "spec-driven";
  let skipSpecs = false;
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) {
      return { schema, skipSpecs, error: "Malformed .openspec.yaml metadata; planning and task schema cannot be assumed." };
    }
    const key = match[1];
    const value = match[2].replace(/^['"]|['"]$/g, "").trim();
    if (key === "schema" && value) schema = value;
    if (key === "skip_specs") skipSpecs = value.toLowerCase() === "true";
  }
  return { schema, skipSpecs };
}

function summarizeChangeFiles(
  files: { relPath: string; oid: string; size: number | null; unsafe?: boolean }[],
  metaContent: string | null,
  metaUnreadable: boolean,
  tasksContent: string | null,
  tasksUnreadable: boolean,
): ChangeSnapshot {
  if (files.length === 0) {
    return {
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
  }

  const unsafeEntry = files.find(file => file.unsafe);
  if (unsafeEntry) {
    return {
      present: true,
      contentDigest: null,
      planning: { status: "unknown", missingArtifacts: [], reason: `Unsupported non-regular entry or symlink in change tree: ${unsafeEntry.relPath}` },
      tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
      parsedTasks: [],
      duplicateTaskIds: [],
      regularFiles: [],
      evidenceCandidates: [],
      evidenceCandidateCount: 0,
      deltaSpecCount: 0,
      unsafeReason: `Unsupported non-regular entry or symlink in change tree: ${unsafeEntry.relPath}`,
    };
  }

  const contentDigest = contentDigestFromEntries(files);
  const regularFiles = files.map(file => file.relPath).sort();
  const paths = new Set(regularFiles);
  const deltaSpecCount = regularFiles.filter(relPath => relPath.startsWith("specs/") && relPath.endsWith("/spec.md")).length;
  const evidenceCandidates = regularFiles.filter(relPath => EVIDENCE_PATTERN.test(relPath));
  const evidenceCandidateCount = evidenceCandidates.length;

  let schema = "spec-driven";
  let skipSpecs = false;
  let schemaError: string | undefined;

  if (metaUnreadable) {
    schemaError = ".openspec.yaml could not be read within bounds.";
  } else if (metaContent !== null) {
    const parsed = parseOpenSpecYaml(metaContent);
    schema = parsed.schema;
    skipSpecs = parsed.skipSpecs;
    schemaError = parsed.error;
  }

  if (schemaError || schema !== "spec-driven") {
    const reason = schemaError ?? `Custom schema '${schema}' cannot be evaluated from a Git tree without checkout; inspect the worktree directly with change_status.`;
    return {
      present: true,
      contentDigest,
      planning: { status: "unknown", missingArtifacts: [], reason },
      tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
      parsedTasks: [],
      duplicateTaskIds: [],
      regularFiles,
      evidenceCandidates,
      evidenceCandidateCount,
      deltaSpecCount,
    };
  }

  const missingArtifacts: string[] = [];
  if (!paths.has("proposal.md")) missingArtifacts.push("proposal");
  const hasSpecs = regularFiles.some(relPath => relPath.startsWith("specs/") && relPath.endsWith(".md"));
  if (!skipSpecs && !hasSpecs) missingArtifacts.push("specs");
  if (!paths.has("design.md")) missingArtifacts.push("design");
  if (!paths.has("tasks.md")) missingArtifacts.push("tasks");

  const planning: PlanningSummary = {
    status: missingArtifacts.length === 0 ? "complete" : "incomplete",
    missingArtifacts,
  };

  if (tasksUnreadable) {
    return {
      present: true,
      contentDigest,
      planning,
      tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
      parsedTasks: [],
      duplicateTaskIds: [],
      regularFiles,
      evidenceCandidates,
      evidenceCandidateCount,
      deltaSpecCount,
    };
  }

  if (tasksContent === null) {
    return {
      present: true,
      contentDigest,
      planning,
      tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 0 },
      parsedTasks: [],
      duplicateTaskIds: [],
      regularFiles,
      evidenceCandidates,
      evidenceCandidateCount,
      deltaSpecCount,
    };
  }

  const { tasks: parsedTasks, duplicateTaskIds } = parseTasksFromMarkdown(tasksContent, "tasks.md");
  const total = parsedTasks.length;
  const checked = parsedTasks.filter(task => task.done).length;
  const remaining = total - checked;
  const status: TaskCountsSummary["status"] = total === 0 ? "unknown" : checked === total ? "complete" : "incomplete";

  return {
    present: true,
    contentDigest,
    planning,
    tasks: { status, checked, total, remaining, unreadable: 0 },
    parsedTasks,
    duplicateTaskIds,
    regularFiles,
    evidenceCandidates,
    evidenceCandidateCount,
    deltaSpecCount,
  };
}

function diffTasks(
  source: ChangeSnapshot,
  target: ChangeSnapshot,
  maxTaskDiffs: number,
): {
  differingTaskIds: string[];
  differingTasks: DifferingTask[];
  omittedDifferingTasks: number;
  unidentifiedTaskDiffCount: number;
  taskComparisonNote?: string;
} {
  const notes: string[] = [];
  if (source.duplicateTaskIds.length > 0) {
    notes.push(`Duplicate task IDs in source (${source.duplicateTaskIds.join(", ")}) prevent unambiguous per-ID matching.`);
  }
  if (target.duplicateTaskIds.length > 0) {
    notes.push(`Duplicate task IDs in target (${target.duplicateTaskIds.join(", ")}) prevent unambiguous per-ID matching.`);
  }

  const ambiguousIds = new Set([...source.duplicateTaskIds, ...target.duplicateTaskIds]);
  const sourceById = new Map<string, boolean>();
  const targetById = new Map<string, boolean>();

  for (const task of source.parsedTasks) {
    if (task.task_id && !ambiguousIds.has(task.task_id)) sourceById.set(task.task_id, task.done);
  }
  for (const task of target.parsedTasks) {
    if (task.task_id && !ambiguousIds.has(task.task_id)) targetById.set(task.task_id, task.done);
  }

  const allIds = [...new Set([...sourceById.keys(), ...targetById.keys()])].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );

  const allDiffs: DifferingTask[] = [];
  for (const id of allIds) {
    const sourceDone = sourceById.has(id) ? sourceById.get(id)! : null;
    const targetDone = targetById.has(id) ? targetById.get(id)! : null;
    if (sourceDone !== targetDone) {
      allDiffs.push({ task_id: id, sourceDone, targetDone });
    }
  }

  // Count differences among unnumbered or duplicate-ID tasks by description so toggles count once.
  const byDescription = new Map<string, { srcDone: number; srcOpen: number; tgtDone: number; tgtOpen: number }>();
  const touch = (desc: string) => {
    let bucket = byDescription.get(desc);
    if (!bucket) {
      bucket = { srcDone: 0, srcOpen: 0, tgtDone: 0, tgtOpen: 0 };
      byDescription.set(desc, bucket);
    }
    return bucket;
  };
  for (const task of source.parsedTasks) {
    if (!task.task_id || ambiguousIds.has(task.task_id)) {
      const bucket = touch(task.description);
      if (task.done) bucket.srcDone++;
      else bucket.srcOpen++;
    }
  }
  for (const task of target.parsedTasks) {
    if (!task.task_id || ambiguousIds.has(task.task_id)) {
      const bucket = touch(task.description);
      if (task.done) bucket.tgtDone++;
      else bucket.tgtOpen++;
    }
  }
  let unidentifiedTaskDiffCount = 0;
  for (const bucket of byDescription.values()) {
    const matchedDone = Math.min(bucket.srcDone, bucket.tgtDone);
    const matchedOpen = Math.min(bucket.srcOpen, bucket.tgtOpen);
    const unmatchedSrc = (bucket.srcDone - matchedDone) + (bucket.srcOpen - matchedOpen);
    const unmatchedTgt = (bucket.tgtDone - matchedDone) + (bucket.tgtOpen - matchedOpen);
    unidentifiedTaskDiffCount += Math.max(unmatchedSrc, unmatchedTgt);
  }

  if (unidentifiedTaskDiffCount > 0) {
    notes.push(`${unidentifiedTaskDiffCount} differing task line(s) lack an unambiguous task_id.`);
  }
  if (source.tasks.unreadable > 0 || target.tasks.unreadable > 0) {
    notes.push("One or both sides have unreadable or unsupported task tracking metadata.");
  }

  const bounded = allDiffs.slice(0, maxTaskDiffs);
  return {
    differingTaskIds: bounded.map(item => item.task_id),
    differingTasks: bounded,
    omittedDifferingTasks: Math.max(0, allDiffs.length - bounded.length),
    unidentifiedTaskDiffCount,
    ...(notes.length > 0 ? { taskComparisonNote: notes.join(" ") } : {}),
  };
}

async function listActiveChangeIdsAtCommit(cwd: string, commit: string): Promise<string[]> {
  const result = await gitExec(cwd, ["ls-tree", "-z", commit, "--", "openspec/changes/"], [0]);
  if (!result.stdout) return [];
  const ids: string[] = [];
  for (const entry of result.stdout.split("\0")) {
    if (!entry) continue;
    const match = entry.match(/^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t(.+)$/);
    if (!match) continue;
    // Include trees as well as direct symlinks (120000) or submodules (commit) so unsafe entries are flagged rather than hidden.
    if (match[2] !== "tree" && match[1] !== "120000" && match[2] !== "commit") continue;
    const path = match[4];
    if (!path.startsWith("openspec/changes/")) continue;
    const name = path.slice("openspec/changes/".length).replace(/\/$/, "");
    if (name && name !== "archive" && name.length <= 100 && CHANGE_ID_PATTERN.test(name)) {
      ids.push(name);
    }
  }
  return ids.sort();
}

async function listArchiveDirNamesAtCommit(cwd: string, commit: string): Promise<string[]> {
  const result = await gitExec(cwd, ["ls-tree", "-z", commit, "--", "openspec/changes/archive/"], [0]);
  if (!result.stdout) return [];
  const names: string[] = [];
  for (const entry of result.stdout.split("\0")) {
    if (!entry) continue;
    const match = entry.match(/^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t(.+)$/);
    if (!match || match[2] !== "tree") continue;
    const path = match[4];
    if (!path.startsWith("openspec/changes/archive/")) continue;
    const name = path.slice("openspec/changes/archive/".length).replace(/\/$/, "");
    if (name) names.push(name);
  }
  return names.sort();
}

export async function inspectChangesAtCommit(
  cwd: string,
  commit: string,
  changeIds: string[],
): Promise<Map<string, ChangeSnapshot>> {
  const snapshots = new Map<string, ChangeSnapshot>();
  if (changeIds.length === 0) return snapshots;

  const pathSpecs = changeIds.map(id => `openspec/changes/${id}`);
  const changeIdSet = new Set(changeIds);
  const listed = await gitExec(cwd, ["ls-tree", "-r", "-l", "-z", commit, "--", ...pathSpecs], [0]);
  const filesByChange = new Map<string, TreeFileRecord[]>();
  let totalEntries = 0;

  if (listed.stdout) {
    for (const raw of listed.stdout.split("\0")) {
      if (!raw) continue;
      if (++totalEntries > MAX_TREE_ENTRIES) {
        throw new Error(`OpenSpec change tree at commit ${commit.slice(0, 12)} exceeds ${MAX_TREE_ENTRIES} entries.`);
      }
      const match = raw.match(/^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40,64}) +(\d+|-)\t(.+)$/s);
      if (!match) continue;
      const [, mode, type, oid, rawSize, fullPath] = match;
      const size = rawSize === "-" ? null : Number(rawSize);
      const extracted = extractChangeIdFromRepoPath(fullPath);
      if (!extracted) {
        if (fullPath.startsWith("openspec/changes/")) {
          const directId = fullPath.slice("openspec/changes/".length);
          if (changeIdSet.has(directId) && (mode === "120000" || type !== "blob")) {
            const list = filesByChange.get(directId) ?? [];
            list.push({ relPath: fullPath, mode, type: type as TreeFileRecord["type"], oid, size });
            filesByChange.set(directId, list);
          }
        }
        continue;
      }
      const list = filesByChange.get(extracted.id) ?? [];
      list.push({ relPath: extracted.relPath, mode, type: type as TreeFileRecord["type"], oid, size });
      filesByChange.set(extracted.id, list);
    }
  }

  const oidsToFetch: string[] = [];
  for (const id of changeIds) {
    const records = filesByChange.get(id) ?? [];
    for (const record of records) {
      if (record.mode === "120000" || record.type !== "blob") continue;
      if (record.relPath === ".openspec.yaml" || record.relPath === "tasks.md") {
        if (record.size !== null && record.size <= MAX_READ_BYTES) {
          oidsToFetch.push(record.oid);
        }
      }
    }
  }

  const blobs = await gitCatFileBatch(cwd, oidsToFetch);

  for (const id of changeIds) {
    const records = filesByChange.get(id) ?? [];
    const normalized = records.map(record => ({
      relPath: record.relPath,
      oid: record.oid,
      size: record.size,
      unsafe: record.mode === "120000" || record.type !== "blob",
    }));

    const metaRecord = records.find(r => r.relPath === ".openspec.yaml" && r.mode !== "120000" && r.type === "blob");
    const tasksRecord = records.find(r => r.relPath === "tasks.md" && r.mode !== "120000" && r.type === "blob");

    const metaUnreadable = metaRecord !== undefined && (metaRecord.size === null || metaRecord.size > MAX_READ_BYTES || !blobs.has(metaRecord.oid));
    const tasksUnreadable = tasksRecord !== undefined && (tasksRecord.size === null || tasksRecord.size > MAX_READ_BYTES || !blobs.has(tasksRecord.oid));

    const metaContent = metaRecord && !metaUnreadable ? blobs.get(metaRecord.oid)!.toString("utf8") : null;
    const tasksContent = tasksRecord && !tasksUnreadable ? blobs.get(tasksRecord.oid)!.toString("utf8") : null;

    snapshots.set(id, summarizeChangeFiles(normalized, metaContent, metaUnreadable, tasksContent, tasksUnreadable));
  }

  return snapshots;
}

async function inspectWorkingTreeChange(
  worktreePath: string,
  id: string,
  objectFormat: "sha1" | "sha256",
): Promise<ChangeSnapshot> {
  const changeRoot = join(worktreePath, "openspec", "changes", id);
  // Check parent components under worktree so symlinks at openspec/ or openspec/changes/ are never followed.
  for (const segment of [join(worktreePath, "openspec"), join(worktreePath, "openspec", "changes"), changeRoot]) {
    try {
      const st = await lstat(segment);
      if (st.isSymbolicLink()) {
        return {
          present: true,
          contentDigest: null,
          planning: { status: "unknown", missingArtifacts: [], reason: "Symlinks are not supported inside openspec/." },
          tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
          parsedTasks: [],
          duplicateTaskIds: [],
          regularFiles: [],
          evidenceCandidates: [],
          evidenceCandidateCount: 0,
          deltaSpecCount: 0,
          unsafeReason: "Symlinks are not supported inside openspec/.",
        };
      }
      if (!st.isDirectory()) {
        return {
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
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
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
      }
      return {
        present: true,
        contentDigest: null,
        planning: { status: "unknown", missingArtifacts: [], reason: `Unable to inspect working-tree change directory: ${String(error)}` },
        tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
        parsedTasks: [],
        duplicateTaskIds: [],
        regularFiles: [],
        evidenceCandidates: [],
        evidenceCandidateCount: 0,
        deltaSpecCount: 0,
        unsafeReason: `Unable to inspect working-tree change directory: ${String(error)}`,
      };
    }
  }

  const files: { relPath: string; oid: string; size: number | null; unsafe?: boolean }[] = [];
  let metaContent: string | null = null;
  let metaUnreadable = false;
  let tasksContent: string | null = null;
  let tasksUnreadable = false;

  try {
    // Use git ls-files so Git-ignored files (such as .DS_Store) are excluded from workingTreeContentDigest.
    const listed = await gitExec(
      worktreePath,
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", `openspec/changes/${id}`],
      [0],
    );
    const relPathSet = new Set<string>();
    for (const rawRepoPath of listed.stdout.split("\0")) {
      if (!rawRepoPath) continue;
      const extracted = extractChangeIdFromRepoPath(rawRepoPath);
      if (!extracted || extracted.id !== id) continue;
      const normalizedRel = extracted.relPath.replace(/\/+$/, "");
      if (!normalizedRel) continue;
      relPathSet.add(normalizedRel);
      if (relPathSet.size > MAX_TREE_ENTRIES) {
        throw new Error(`Working-tree change ${id} exceeds ${MAX_TREE_ENTRIES} entries.`);
      }
    }

    const relPaths = [...relPathSet].sort(compareCodePoint);
    const checkedDirs = new Set<string>();

    const verifyIntermediateDirs = async (relPath: string): Promise<string | null> => {
      const parts = relPath.split("/");
      let current = "";
      for (let i = 0; i < parts.length - 1; i++) {
        current = current ? `${current}/${parts[i]}` : parts[i];
        if (checkedDirs.has(current)) continue;
        const dirStat = await lstat(join(changeRoot, current));
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
          return current;
        }
        checkedDirs.add(current);
      }
      return null;
    };

    for (const relPath of relPaths) {
      let unsafeIntermediate: string | null;
      try {
        unsafeIntermediate = await verifyIntermediateDirs(relPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (unsafeIntermediate !== null) {
        files.push({ relPath: unsafeIntermediate, oid: "", size: null, unsafe: true });
        break;
      }

      const absPath = join(changeRoot, relPath);
      let st;
      try {
        st = await lstat(absPath);
      } catch (error) {
        // Tracked files removed from the working tree without `git rm` still appear in --cached.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }

      if (st.isSymbolicLink() || !st.isFile()) {
        files.push({ relPath, oid: "", size: null, unsafe: true });
        break;
      }

      if (st.size > MAX_READ_BYTES) {
        if (relPath === ".openspec.yaml") metaUnreadable = true;
        if (relPath === "tasks.md") tasksUnreadable = true;
        const oid = await gitBlobOidFromFile(absPath, st.size, objectFormat);
        files.push({ relPath, oid, size: st.size });
      } else {
        const content = await readFile(absPath);
        const oid = gitBlobOid(content, objectFormat);
        files.push({ relPath, oid, size: content.length });
        if (relPath === ".openspec.yaml") metaContent = content.toString("utf8");
        if (relPath === "tasks.md") tasksContent = content.toString("utf8");
      }
    }
  } catch (error) {
    return {
      present: true,
      contentDigest: null,
      planning: { status: "unknown", missingArtifacts: [], reason: `Unable to read working-tree change: ${String(error)}` },
      tasks: { status: "unknown", checked: 0, total: 0, remaining: 0, unreadable: 1 },
      parsedTasks: [],
      duplicateTaskIds: [],
      regularFiles: [],
      evidenceCandidates: [],
      evidenceCandidateCount: 0,
      deltaSpecCount: 0,
      unsafeReason: `Unable to read working-tree change: ${String(error)}`,
    };
  }

  return summarizeChangeFiles(files, metaContent, metaUnreadable, tasksContent, tasksUnreadable);
}

async function listWorkingTreeChangeIds(worktreePath: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const openspecDir = join(worktreePath, "openspec");
  const changesDir = join(openspecDir, "changes");
  try {
    const osStat = await lstat(openspecDir);
    if (osStat.isSymbolicLink() || !osStat.isDirectory()) return ids;
    const chStat = await lstat(changesDir);
    if (chStat.isSymbolicLink() || !chStat.isDirectory()) return ids;
    for (const entry of await readdir(changesDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name !== "archive" && entry.name.length <= 100 && CHANGE_ID_PATTERN.test(entry.name)) {
        ids.add(entry.name);
      }
    }
  } catch {
    // Missing or unreadable openspec/changes is handled gracefully at the change level.
  }
  return ids;
}

export async function computeAncestrySafe(
  cwd: string,
  sourceCommit: string | null,
  targetCommit: string,
): Promise<{ gitAncestry: GitAncestry; mergeBase: string | null; mergeBaseAmbiguous: boolean }> {
  if (!sourceCommit || !OID_PATTERN.test(sourceCommit)) return { gitAncestry: "unknown", mergeBase: null, mergeBaseAmbiguous: false };
  if (sourceCommit === targetCommit) return { gitAncestry: "same_commit", mergeBase: targetCommit, mergeBaseAmbiguous: false };

  const mb = await gitExec(cwd, ["merge-base", "--all", sourceCommit, targetCommit], [0, 1, 128]);
  if (mb.code === 128) return { gitAncestry: "unknown", mergeBase: null, mergeBaseAmbiguous: false };
  if (mb.code === 1) return { gitAncestry: "unrelated", mergeBase: null, mergeBaseAmbiguous: false };

  const bases = mb.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => OID_PATTERN.test(line));
  if (bases.length === 0) return { gitAncestry: "unknown", mergeBase: null, mergeBaseAmbiguous: false };
  if (bases.length > 1) return { gitAncestry: "diverged", mergeBase: bases[0], mergeBaseAmbiguous: true };

  const base = bases[0];
  if (base === sourceCommit) return { gitAncestry: "merged_ancestor", mergeBase: base, mergeBaseAmbiguous: false };
  if (base === targetCommit) return { gitAncestry: "ahead_of_target", mergeBase: base, mergeBaseAmbiguous: false };
  return { gitAncestry: "diverged", mergeBase: base, mergeBaseAmbiguous: false };
}

async function computeAncestry(
  cwd: string,
  sourceCommit: string | null,
  targetCommit: string,
): Promise<{ gitAncestry: GitAncestry; mergeBase: string | null; mergeBaseAmbiguous: boolean }> {
  return computeAncestrySafe(cwd, sourceCommit, targetCommit);
}

function classifyCommittedSync(
  source: ChangeSnapshot,
  target: ChangeSnapshot,
  base: ChangeSnapshot | null,
  ancestry: { gitAncestry: GitAncestry; mergeBase: string | null; mergeBaseAmbiguous: boolean },
): {
  contentEquivalence: ContentEquivalence;
  syncState: ChangeSyncState;
  hasCommittedDiscrepancy: boolean;
  notes: string[];
} {
  const notes: string[] = [];

  if (source.unsafeReason || target.unsafeReason) {
    if (source.unsafeReason) notes.push(`Source change tree issue: ${source.unsafeReason}`);
    if (target.unsafeReason) notes.push(`Target change tree issue: ${target.unsafeReason}`);
    return { contentEquivalence: "unknown", syncState: "uncertain", hasCommittedDiscrepancy: true, notes };
  }

  const sDigest = source.contentDigest;
  const tDigest = target.contentDigest;
  const bKnown = base !== null && !ancestry.mergeBaseAmbiguous && !base.unsafeReason;
  const bDigest = bKnown ? base.contentDigest : undefined;

  let contentEquivalence: ContentEquivalence;
  if (sDigest === null && tDigest === null) contentEquivalence = "both_absent";
  else if (sDigest !== null && tDigest !== null && sDigest === tDigest) contentEquivalence = "identical";
  else if (sDigest !== null && tDigest === null) contentEquivalence = "source_only";
  else if (sDigest === null && tDigest !== null) contentEquivalence = "target_only";
  else contentEquivalence = "different";

  if (contentEquivalence === "both_absent") {
    return { contentEquivalence, syncState: "matched", hasCommittedDiscrepancy: false, notes };
  }

  if (contentEquivalence === "identical") {
    if (ancestry.gitAncestry === "same_commit" || ancestry.gitAncestry === "ahead_of_target" || ancestry.gitAncestry === "merged_ancestor") {
      return { contentEquivalence, syncState: "matched", hasCommittedDiscrepancy: false, notes };
    }
    if (ancestry.gitAncestry === "diverged" && bKnown && sDigest === bDigest) {
      return { contentEquivalence, syncState: "unchanged_since_base", hasCommittedDiscrepancy: false, notes };
    }
    notes.push("OpenSpec change files match target byte-for-byte, but commits diverged (possible cherry-pick, squash merge, or independent edit); Git ancestry does not prove the worker commit or non-OpenSpec code is integrated into target.");
    return { contentEquivalence, syncState: "content_equivalent_diverged", hasCommittedDiscrepancy: true, notes };
  }

  // Content differs (different, source_only, or target_only)
  if (ancestry.gitAncestry === "merged_ancestor") {
    notes.push("Worktree HEAD is an ancestor of targetCommit; this worktree holds an older committed copy rather than new unintegrated work.");
    return { contentEquivalence, syncState: "behind_target", hasCommittedDiscrepancy: false, notes };
  }

  if (ancestry.gitAncestry === "ahead_of_target") {
    if (contentEquivalence === "target_only") {
      notes.push("Worktree is ahead of targetCommit and no longer contains this active change.");
      return { contentEquivalence, syncState: "removed_ahead_of_target", hasCommittedDiscrepancy: true, notes };
    }
    return { contentEquivalence, syncState: "ahead_of_target", hasCommittedDiscrepancy: true, notes };
  }

  if (ancestry.gitAncestry === "diverged" && bKnown) {
    if (sDigest === bDigest && tDigest !== bDigest) {
      notes.push("Worktree did not modify this change since mergeBase; targetCommit moved forward, so this is an older copy rather than new work.");
      return { contentEquivalence, syncState: "behind_target", hasCommittedDiscrepancy: false, notes };
    }
    if (tDigest === bDigest && sDigest !== bDigest) {
      if (contentEquivalence === "target_only") {
        notes.push("Worktree removed this active change since mergeBase while targetCommit kept the base copy.");
        return { contentEquivalence, syncState: "removed_ahead_of_target", hasCommittedDiscrepancy: true, notes };
      }
      return { contentEquivalence, syncState: "ahead_of_target", hasCommittedDiscrepancy: true, notes };
    }
    notes.push("Both this worktree and targetCommit modified this change since mergeBase.");
    return { contentEquivalence, syncState: "diverged_change", hasCommittedDiscrepancy: true, notes };
  }

  if (ancestry.mergeBaseAmbiguous) {
    notes.push("Multiple merge bases exist between sourceCommit and targetCommit; staleness cannot be established with certainty.");
  } else if (ancestry.gitAncestry === "unrelated") {
    notes.push("sourceCommit and targetCommit have no common Git ancestor.");
  } else {
    notes.push("Git ancestry between sourceCommit and targetCommit could not be established.");
  }
  return { contentEquivalence, syncState: "uncertain", hasCommittedDiscrepancy: true, notes };
}

export async function resolveRepositoryTarget(
  workspace: OpenSpecWorkspace,
  rawTargetRef: string,
): Promise<ResolvedRepositoryTarget> {
  const targetRef = validateTargetRef(rawTargetRef);

  // Reuse SpecPlanner's existing workspace validation (absolute path, realpath, .git, symlink & external store checks).
  const wsIdentity = await workspace.identity();
  await workspace.checkTree();

  // Verify this is a genuine Git repository root (not a placeholder .git directory or subdirectory).
  let toplevelRaw: string;
  let commonDirRaw: string;
  try {
    toplevelRaw = (await gitExec(wsIdentity.path, ["rev-parse", "--show-toplevel"])).stdout.trim();
    commonDirRaw = (await gitExec(wsIdentity.path, ["rev-parse", "--git-common-dir"])).stdout.trim();
  } catch (error) {
    throw new Error(`workspacePath is not a valid Git repository: ${error instanceof Error ? error.message : String(error)}`);
  }
  const canonicalToplevel = await realpath(toplevelRaw);
  if (canonicalToplevel !== wsIdentity.path) {
    throw new Error("workspacePath must be the Git worktree root directory.");
  }
  const commonDirPath = isAbsolute(commonDirRaw) ? commonDirRaw : resolve(wsIdentity.path, commonDirRaw);
  const commonDir = await realpath(commonDirPath);
  const repositoryId = digest(commonDir);

  // Resolve and pin targetRef to a full commit SHA (works even when targetRef has no checked-out worktree).
  let targetCommit: string;
  try {
    targetCommit = (await gitExec(wsIdentity.path, ["rev-parse", "--verify", "--end-of-options", `${targetRef}^{commit}`])).stdout.trim();
  } catch {
    throw new Error(`targetRef '${targetRef}' could not be resolved to a Git commit in this repository.`);
  }
  if (!OID_PATTERN.test(targetCommit)) {
    throw new Error(`targetRef '${targetRef}' did not resolve to a valid commit SHA.`);
  }
  const objectFormat: "sha1" | "sha256" = targetCommit.length === 64 ? "sha256" : "sha1";

  const symbolic = await gitExec(wsIdentity.path, ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", targetRef], [0, 1, 128]);
  const fullRef = symbolic.code === 0 && symbolic.stdout.trim() ? symbolic.stdout.trim() : null;

  const remoteRes = await gitExec(wsIdentity.path, ["config", "--get", "remote.origin.url"], [0, 1]);
  const project = remoteRes.code === 0 ? parseCanonicalProject(remoteRes.stdout) : null;

  return {
    workspacePath: wsIdentity.path,
    workspaceId: wsIdentity.id,
    commonDir,
    repositoryId,
    project,
    targetRef,
    fullRef,
    targetCommit,
    objectFormat,
  };
}

export async function collectIntegrationData(
  workspace: OpenSpecWorkspace,
  options: { targetRef: string; change_id?: string; maxTaskDiffs: number },
  dataDir?: string,
): Promise<CollectedIntegrationData> {
  const selectedChangeId = options.change_id === undefined ? undefined : changeId(options.change_id);
  const maxTaskDiffs = options.maxTaskDiffs;
  const resolved = await resolveRepositoryTarget(workspace, options.targetRef);
  const { workspacePath, commonDir, repositoryId: repoId, project, fullRef, targetCommit, objectFormat } = resolved;
  const wsIdentity = { path: workspacePath, id: resolved.workspaceId };

  // Discover registered Git worktrees belonging strictly to this repository.
  const wtList = await gitExec(wsIdentity.path, ["worktree", "list", "--porcelain", "-z"]);
  const rawWorktrees = parseWorktreeListPorcelain(wtList.stdout);

  const uncertainties: string[] = [];
  const inspectedWorktrees: InspectedWorktree[] = [];

  for (const raw of rawWorktrees) {
    if (raw.bare) {
      const barePath = await realpath(raw.path).catch(() => raw.path);
      uncertainties.push(`Bare worktree entry '${barePath}' has no working tree and was not scanned for local files.`);
      inspectedWorktrees.push({
        worktreePath: barePath,
        branch: null,
        headCommit: null,
        detached: false,
        bare: true,
        locked: raw.locked,
        prunable: raw.prunable,
        unborn: false,
        accessible: false,
        worktreeDirty: null,
        gitAncestry: "unknown",
        mergeBase: null,
        mergeBaseAmbiguous: false,
        statusReason: "Bare repository entry has no working tree.",
        dirtyChangeFiles: new Map(),
        dirtyOutsideAnyChange: false,
        workingTreeChangeIds: new Set(),
        objectFormat,
      });
      continue;
    }

    if (raw.prunable) {
      const reason = raw.prunableReason || "Worktree directory is missing or prunable.";
      uncertainties.push(`Worktree '${raw.path}' is inaccessible (${reason}).`);
      inspectedWorktrees.push({
        worktreePath: raw.path,
        branch: raw.branch,
        headCommit: raw.head && OID_PATTERN.test(raw.head) && !ZERO_OID_PATTERN.test(raw.head) ? raw.head : null,
        detached: raw.detached,
        bare: false,
        locked: raw.locked,
        prunable: true,
        unborn: false,
        accessible: false,
        worktreeDirty: null,
        gitAncestry: "unknown",
        mergeBase: null,
        mergeBaseAmbiguous: false,
        statusReason: reason,
        dirtyChangeFiles: new Map(),
        dirtyOutsideAnyChange: false,
        workingTreeChangeIds: new Set(),
        objectFormat,
      });
      continue;
    }

    let wtPath: string;
    try {
      const st = await lstat(raw.path);
      if (!st.isDirectory()) throw new Error("Registered worktree path is not a directory.");
      wtPath = await realpath(raw.path);
      const wtToplevelRaw = (await gitExec(wtPath, ["rev-parse", "--show-toplevel"])).stdout.trim();
      const wtToplevel = await realpath(wtToplevelRaw);
      if (wtToplevel !== wtPath) {
        throw new Error("Registered worktree path is not a Git worktree root directory.");
      }
      const wtCommonRaw = (await gitExec(wtPath, ["rev-parse", "--git-common-dir"])).stdout.trim();
      const wtCommon = await realpath(isAbsolute(wtCommonRaw) ? wtCommonRaw : resolve(wtPath, wtCommonRaw));
      if (wtCommon !== commonDir) {
        throw new Error("Registered worktree path does not belong to this repository's Git common directory.");
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      uncertainties.push(`Worktree '${raw.path}' could not be inspected (${reason}).`);
      inspectedWorktrees.push({
        worktreePath: raw.path,
        branch: raw.branch,
        headCommit: null,
        detached: raw.detached,
        bare: false,
        locked: raw.locked,
        prunable: raw.prunable,
        unborn: false,
        accessible: false,
        worktreeDirty: null,
        gitAncestry: "unknown",
        mergeBase: null,
        mergeBaseAmbiguous: false,
        statusReason: reason,
        dirtyChangeFiles: new Map(),
        dirtyOutsideAnyChange: false,
        workingTreeChangeIds: new Set(),
        objectFormat,
      });
      continue;
    }

    let headCommit: string | null = raw.head && OID_PATTERN.test(raw.head) && !ZERO_OID_PATTERN.test(raw.head) ? raw.head : null;
    let unborn = false;
    if (!headCommit) {
      const headRes = await gitExec(wtPath, ["rev-parse", "--verify", "HEAD^{commit}"], [0, 1, 128]);
      if (headRes.code === 0 && OID_PATTERN.test(headRes.stdout.trim())) {
        headCommit = headRes.stdout.trim();
      } else {
        unborn = true;
        uncertainties.push(`Worktree '${wtPath}' is on an unborn branch with no HEAD commit.`);
      }
    }

    if (raw.detached) {
      uncertainties.push(`Worktree '${wtPath}' is in detached HEAD state at ${headCommit ? headCommit.slice(0, 12) : "unknown"}.`);
    }

    // Read worktree status without leaking non-OpenSpec paths.
    let worktreeDirty = false;
    let dirtyOutsideAnyChange = false;
    const dirtyChangeFiles = new Map<string, { path: string; status: string }[]>();

    try {
      const overallStatus = await gitExec(wtPath, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=normal",
        "--ignore-submodules=all",
      ]);
      const overallRecords = parsePorcelainStatus(overallStatus.stdout);
      worktreeDirty = overallRecords.length > 0;
      for (const rec of overallRecords) {
        // Untracked directories under openspec/ (e.g. collapsed "openspec/" or "openspec/changes/")
        // are expanded file-by-file in the openspec-scoped status call below.
        if (rec.status === "??" && (rec.path === "openspec/" || rec.path.startsWith("openspec/"))) {
          continue;
        }
        const insidePrimary = extractChangeIdFromRepoPath(rec.path) !== null;
        const insideOrig = rec.origPath !== undefined ? extractChangeIdFromRepoPath(rec.origPath) !== null : false;
        if (!insidePrimary || (rec.origPath !== undefined && !insideOrig)) {
          dirtyOutsideAnyChange = true;
        }
      }

      const openspecStatus = await gitExec(wtPath, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--ignore-submodules=all",
        "--",
        "openspec",
      ]);
      for (const rec of parsePorcelainStatus(openspecStatus.stdout)) {
        const extracted = extractChangeIdFromRepoPath(rec.path);
        const origExtracted = rec.origPath !== undefined ? extractChangeIdFromRepoPath(rec.origPath) : null;
        if (!extracted || (rec.origPath !== undefined && !origExtracted)) {
          dirtyOutsideAnyChange = true;
        }
        if (extracted) {
          const list = dirtyChangeFiles.get(extracted.id) ?? [];
          list.push({ path: extracted.relPath, status: rec.status });
          dirtyChangeFiles.set(extracted.id, list);
        }
        if (origExtracted) {
          const list = dirtyChangeFiles.get(origExtracted.id) ?? [];
          list.push({ path: origExtracted.relPath, status: rec.status });
          dirtyChangeFiles.set(origExtracted.id, list);
        }
      }
      for (const [id, list] of dirtyChangeFiles) {
        list.sort((a, b) => compareCodePoint(a.path, b.path) || compareCodePoint(a.status, b.status));
        dirtyChangeFiles.set(id, list);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      uncertainties.push(`Unable to read git status for worktree '${wtPath}' (${reason}).`);
      inspectedWorktrees.push({
        worktreePath: wtPath,
        branch: raw.branch,
        headCommit,
        detached: raw.detached,
        bare: false,
        locked: raw.locked,
        prunable: false,
        unborn,
        accessible: false,
        worktreeDirty: null,
        gitAncestry: "unknown",
        mergeBase: null,
        mergeBaseAmbiguous: false,
        statusReason: `git status failed: ${reason}`,
        dirtyChangeFiles: new Map(),
        dirtyOutsideAnyChange: false,
        workingTreeChangeIds: new Set(),
        objectFormat,
      });
      continue;
    }

    const ancestry = await computeAncestry(wsIdentity.path, headCommit, targetCommit);
    if (ancestry.mergeBaseAmbiguous) {
      uncertainties.push(`Multiple merge bases exist between worktree '${wtPath}' (${headCommit?.slice(0, 12)}) and targetCommit (${targetCommit.slice(0, 12)}).`);
    }

    const workingTreeChangeIds = await listWorkingTreeChangeIds(wtPath);

    inspectedWorktrees.push({
      worktreePath: wtPath,
      branch: raw.branch,
      headCommit,
      detached: raw.detached,
      bare: false,
      locked: raw.locked,
      prunable: false,
      unborn,
      accessible: true,
      worktreeDirty,
      gitAncestry: ancestry.gitAncestry,
      mergeBase: ancestry.mergeBase,
      mergeBaseAmbiguous: ancestry.mergeBaseAmbiguous,
      dirtyChangeFiles,
      dirtyOutsideAnyChange,
      workingTreeChangeIds,
      objectFormat,
    });
  }

  inspectedWorktrees.sort((a, b) => a.worktreePath.localeCompare(b.worktreePath));

  const accessibleWorktrees = inspectedWorktrees.filter(wt => wt.accessible);
  const checkedOutInWorktrees = accessibleWorktrees
    .filter(wt => wt.headCommit === targetCommit && (!fullRef || !fullRef.startsWith("refs/heads/") || wt.branch === fullRef))
    .map(wt => wt.worktreePath);

  // Discover all candidate active change IDs across targetCommit and accessible worktrees.
  let candidateChangeIds: string[];
  if (selectedChangeId) {
    candidateChangeIds = [selectedChangeId];
  } else {
    const idSet = new Set<string>();
    const commitsToList = new Set<string>([targetCommit]);
    for (const wt of accessibleWorktrees) {
      if (wt.headCommit) commitsToList.add(wt.headCommit);
      for (const id of wt.dirtyChangeFiles.keys()) idSet.add(id);
      for (const id of wt.workingTreeChangeIds) idSet.add(id);
    }
    for (const commit of commitsToList) {
      for (const id of await listActiveChangeIdsAtCommit(wsIdentity.path, commit)) {
        idSet.add(id);
      }
    }
    candidateChangeIds = [...idSet].sort();
  }

  // Memoize committed change inspections per unique commit SHA (target, worktree HEADs, single merge bases).
  const commitsToInspect = new Set<string>([targetCommit]);
  for (const wt of accessibleWorktrees) {
    if (wt.headCommit) commitsToInspect.add(wt.headCommit);
    if (wt.mergeBase && !wt.mergeBaseAmbiguous) commitsToInspect.add(wt.mergeBase);
  }
  const snapshotsByCommit = new Map<string, Map<string, ChangeSnapshot>>();
  for (const commit of commitsToInspect) {
    snapshotsByCommit.set(commit, await inspectChangesAtCommit(wsIdentity.path, commit, candidateChangeIds));
  }

  const targetArchiveDirs = await listArchiveDirNamesAtCommit(wsIdentity.path, targetCommit);
  const emptySnapshot: ChangeSnapshot = {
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

  let assessments: VerificationAssessment[] = [];
  if (dataDir) {
    const loaded = await loadRepositoryAssessments(dataDir, repoId);
    assessments = loaded.assessments;
    uncertainties.push(...loaded.uncertainties);
  }

  let behindTargetWorktreeEntries = 0;
  const collectedChanges: CollectedIntegrationChange[] = [];

  for (const id of candidateChangeIds) {
    const targetSnap = snapshotsByCommit.get(targetCommit)?.get(id) ?? emptySnapshot;
    const archiveCandidates = targetSnap.present
      ? []
      : targetArchiveDirs.filter(name => archiveMatchesChange(name, id));

    const discrepancyKinds = new Set<string>();
    const allWtReports: IntegrationWorktreeChange[] = [];
    let anySourceEvidenceOnOtherCommit = false;

    for (const wt of accessibleWorktrees) {
      const sourceSnap = wt.headCommit ? (snapshotsByCommit.get(wt.headCommit)?.get(id) ?? emptySnapshot) : emptySnapshot;
      const baseSnap = wt.mergeBase && !wt.mergeBaseAmbiguous
        ? (snapshotsByCommit.get(wt.mergeBase)?.get(id) ?? emptySnapshot)
        : null;

      const dirtyFiles = wt.dirtyChangeFiles.get(id) ?? [];
      const changeDirty = dirtyFiles.length > 0;
      const dirtyOutsideChange = wt.dirtyOutsideAnyChange || [...wt.dirtyChangeFiles.keys()].some(otherId => otherId !== id);

      // Skip worktrees where this change is completely absent in committed HEAD, target, and local working tree.
      if (!sourceSnap.present && !targetSnap.present && !changeDirty) continue;

      const classification = classifyCommittedSync(sourceSnap, targetSnap, baseSnap, {
        gitAncestry: wt.gitAncestry,
        mergeBase: wt.mergeBase,
        mergeBaseAmbiguous: wt.mergeBaseAmbiguous,
      });

      let syncState = classification.syncState;
      const notes = [...classification.notes];

      if (wt.detached) {
        notes.push("Worktree is on a detached HEAD; branch identity is absent.");
      }

      const committedTaskDiff = diffTasks(sourceSnap, targetSnap, maxTaskDiffs);

      let workingTreeSnap: ChangeSnapshot | null = null;
      let diffVsHeadIds: string[] = [];
      let diffVsTargetIds: string[] = [];
      let omittedDiffVsTarget = 0;

      if (changeDirty) {
        workingTreeSnap = await inspectWorkingTreeChange(wt.worktreePath, id, wt.objectFormat);
        const diffVsHead = diffTasks(workingTreeSnap, sourceSnap, maxTaskDiffs);
        const diffVsTarget = diffTasks(workingTreeSnap, targetSnap, maxTaskDiffs);
        diffVsHeadIds = diffVsHead.differingTaskIds;
        diffVsTargetIds = diffVsTarget.differingTaskIds;
        omittedDiffVsTarget = diffVsTarget.omittedDifferingTasks;
        if (workingTreeSnap.unsafeReason) {
          notes.push(`Local working-tree change issue: ${workingTreeSnap.unsafeReason}`);
        }
        if (!sourceSnap.present && !targetSnap.present) {
          syncState = "local_only";
          notes.push("Change exists only as uncommitted local files in this worktree.");
        } else {
          notes.push("Uncommitted local edits exist under openspec/changes/" + id + "/; reported separately from committed HEAD.");
        }
      }

      if (sourceSnap.evidenceCandidateCount > 0 && wt.headCommit !== targetCommit) {
        anySourceEvidenceOnOtherCommit = true;
        notes.push("Evidence candidate file(s) exist on this worktree's commit, but evidence from another branch/build remains unverified for target.commit.");
      }

      const hasDiscrepancy = classification.hasCommittedDiscrepancy || changeDirty;

      if (syncState === "behind_target") {
        behindTargetWorktreeEntries++;
      }

      if (hasDiscrepancy) {
        if (classification.hasCommittedDiscrepancy) discrepancyKinds.add(syncState);
        if (committedTaskDiff.differingTaskIds.length > 0 || committedTaskDiff.unidentifiedTaskDiffCount > 0) {
          if (classification.hasCommittedDiscrepancy) discrepancyKinds.add("task_mismatch");
        }
        if (changeDirty) discrepancyKinds.add("local_uncommitted");
      }

      const boundedDirtyFiles = dirtyFiles.slice(0, MAX_DIRTY_FILES_PER_CHANGE);
      const omittedChangedFiles = Math.max(0, dirtyFiles.length - boundedDirtyFiles.length);

      allWtReports.push({
        worktreePath: wt.worktreePath,
        branch: wt.branch,
        detached: wt.detached,
        sourceCommit: wt.headCommit,
        targetCommit,
        mergeBase: wt.mergeBase,
        mergeBaseAmbiguous: wt.mergeBaseAmbiguous,
        gitAncestry: wt.gitAncestry,
        contentEquivalence: classification.contentEquivalence,
        syncState,
        hasDiscrepancy,
        committed: {
          present: sourceSnap.present,
          contentDigest: sourceSnap.contentDigest,
          planning: sourceSnap.planning,
          tasks: sourceSnap.tasks,
          evidenceCandidateCount: sourceSnap.evidenceCandidateCount,
          deltaSpecCount: sourceSnap.deltaSpecCount,
          differingTaskIds: committedTaskDiff.differingTaskIds,
          differingTasks: committedTaskDiff.differingTasks,
          omittedDifferingTasks: committedTaskDiff.omittedDifferingTasks,
          unidentifiedTaskDiffCount: committedTaskDiff.unidentifiedTaskDiffCount,
          ...(committedTaskDiff.taskComparisonNote ? { taskComparisonNote: committedTaskDiff.taskComparisonNote } : {}),
        },
        localUncommitted: {
          worktreeDirty: wt.worktreeDirty === true,
          changeDirty,
          dirtyOutsideChange,
          changedFiles: boundedDirtyFiles,
          omittedChangedFiles,
          workingTreeContentDigest: workingTreeSnap ? workingTreeSnap.contentDigest : null,
          matchesTargetContent: workingTreeSnap ? (workingTreeSnap.contentDigest !== null && workingTreeSnap.contentDigest === targetSnap.contentDigest) : null,
          tasks: workingTreeSnap ? workingTreeSnap.tasks : null,
          differingTaskIdsVsHead: diffVsHeadIds,
          differingTaskIdsVsTarget: diffVsTargetIds,
          omittedDifferingTasksVsTarget: omittedDiffVsTarget,
        },
        notes,
      });
    }

    // Discrepancies first, then deterministic path order.
    allWtReports.sort((a, b) => Number(b.hasDiscrepancy) - Number(a.hasDiscrepancy) || a.worktreePath.localeCompare(b.worktreePath));

    const changeHasDiscrepancy = allWtReports.some(item => item.hasDiscrepancy) || Boolean(targetSnap.unsafeReason);
    if (targetSnap.unsafeReason) discrepancyKinds.add("target_tree_unsafe");

    const evaluatedVerification = evaluateTargetVerification({
      assessments,
      repositoryId: repoId,
      targetCommit,
      change_id: id,
      task_id: null,
      targetChangePresent: targetSnap.present,
      targetContentDigest: targetSnap.contentDigest,
    });

    collectedChanges.push({
      change_id: id,
      hasDiscrepancy: changeHasDiscrepancy,
      discrepancyKinds: [...discrepancyKinds].sort(),
      targetSnap,
      archiveCandidates,
      allWorktrees: allWtReports,
      anySourceEvidenceOnOtherCommit,
      evaluatedVerification,
    });
  }

  if (selectedChangeId && collectedChanges.length === 1 && !collectedChanges[0].targetSnap.present && collectedChanges[0].allWorktrees.length === 0) {
    uncertainties.push(`Active change '${selectedChangeId}' was not found in targetCommit or any accessible registered worktree.`);
  }
  if (project === null) {
    uncertainties.push("Canonical project (owner/repo) could not be derived unambiguously from remote.origin.url.");
  }

  const worktreesOverview: WorktreeOverview[] = inspectedWorktrees.map(wt => ({
    worktreePath: wt.worktreePath,
    branch: wt.branch,
    headCommit: wt.headCommit,
    detached: wt.detached,
    bare: wt.bare,
    locked: wt.locked,
    prunable: wt.prunable,
    unborn: wt.unborn,
    accessible: wt.accessible,
    worktreeDirty: wt.worktreeDirty,
    gitAncestry: wt.gitAncestry,
    mergeBase: wt.mergeBase,
    mergeBaseAmbiguous: wt.mergeBaseAmbiguous,
    ...(wt.statusReason ? { statusReason: wt.statusReason } : {}),
  }));

  return {
    resolved,
    worktreesOverview,
    accessibleWorktreesCount: accessibleWorktrees.length,
    dirtyWorktreesCount: accessibleWorktrees.filter(wt => wt.worktreeDirty === true).length,
    detachedWorktreesCount: accessibleWorktrees.filter(wt => wt.detached).length,
    checkedOutInWorktrees,
    behindTargetWorktreeEntries,
    changes: collectedChanges,
    assessments,
    uncertainties,
  };
}

export async function integrationStatus(
  workspace: OpenSpecWorkspace,
  input: IntegrationStatusInput,
  dataDir?: string,
): Promise<IntegrationStatusResult> {
  const targetRef = validateTargetRef(input.targetRef);
  const selectedChangeId = input.change_id === undefined ? undefined : changeId(input.change_id);
  const includeMatched = input.includeMatched === true;
  const maxChanges = input.maxChanges ?? DEFAULT_MAX_CHANGES;
  const maxWorktrees = input.maxWorktrees ?? DEFAULT_MAX_WORKTREES;
  const maxTaskDiffs = input.maxTaskDiffs ?? DEFAULT_MAX_TASK_DIFFS;

  if (!Number.isInteger(maxChanges) || maxChanges < 1 || maxChanges > 50) throw new Error("maxChanges must be an integer between 1 and 50.");
  if (!Number.isInteger(maxWorktrees) || maxWorktrees < 1 || maxWorktrees > 50) throw new Error("maxWorktrees must be an integer between 1 and 50.");
  if (!Number.isInteger(maxTaskDiffs) || maxTaskDiffs < 1 || maxTaskDiffs > 100) throw new Error("maxTaskDiffs must be an integer between 1 and 100.");

  const collected = await collectIntegrationData(
    workspace,
    { targetRef, change_id: selectedChangeId, maxTaskDiffs },
    dataDir,
  );
  const { resolved, worktreesOverview, checkedOutInWorktrees, behindTargetWorktreeEntries, uncertainties } = collected;

  let totalWorktreeEntriesOmittedAsUnchanged = 0;
  let totalWorktreeEntriesTruncated = 0;
  let totalDifferingTasksTruncated = 0;
  let totalDirtyFilesTruncated = 0;

  const allChangeReports: IntegrationChangeReport[] = [];

  for (const item of collected.changes) {
    const filteredWt = includeMatched ? item.allWorktrees : item.allWorktrees.filter(wt => wt.hasDiscrepancy);
    const unchangedOrMatched = item.allWorktrees.length - filteredWt.length;
    const boundedWt = filteredWt.slice(0, maxWorktrees);
    const truncatedWt = Math.max(0, filteredWt.length - boundedWt.length);

    totalWorktreeEntriesOmittedAsUnchanged += unchangedOrMatched;
    totalWorktreeEntriesTruncated += truncatedWt;
    for (const wt of boundedWt) {
      totalDifferingTasksTruncated += wt.committed.omittedDifferingTasks + wt.localUncommitted.omittedDifferingTasksVsTarget;
      totalDirtyFilesTruncated += wt.localUncommitted.omittedChangedFiles;
    }

    const ev = item.evaluatedVerification;
    const isExactVerified = ev.targetStatus === "verified" && ev.latestTargetAssessment !== null;
    const latestSummary = ev.latestTargetAssessment ? summarizeAssessment(ev.latestTargetAssessment) : undefined;
    const otherCount = ev.otherCommitAssessments.length;

    allChangeReports.push({
      change_id: item.change_id,
      hasDiscrepancy: item.hasDiscrepancy,
      discrepancyKinds: item.discrepancyKinds,
      target: {
        present: item.targetSnap.present,
        commit: resolved.targetCommit,
        contentDigest: item.targetSnap.contentDigest,
        planning: item.targetSnap.planning,
        tasks: item.targetSnap.tasks,
        evidenceCandidateCount: item.targetSnap.evidenceCandidateCount,
        deltaSpecCount: item.targetSnap.deltaSpecCount,
        archiveCandidates: item.archiveCandidates,
      },
      verification: isExactVerified
        ? {
            targetStatus: "verified",
            basis: ev.basis,
            latestTargetAssessment: latestSummary,
            ...(otherCount > 0 ? { otherCommitAssessmentCount: otherCount } : {}),
            ...(item.anySourceEvidenceOnOtherCommit
              ? { sourceEvidenceNote: "Candidate evidence files on non-target commits are historical/branch-local and remain unverified for target.commit." }
              : {}),
          }
        : {
            targetStatus: "unverified",
            basis: UNVERIFIED_TARGET_BASIS,
            ...(latestSummary ? { latestTargetAssessment: latestSummary, assessmentNote: ev.basis } : {}),
            ...(otherCount > 0 ? { otherCommitAssessmentCount: otherCount } : {}),
            ...(item.anySourceEvidenceOnOtherCommit
              ? { sourceEvidenceNote: "Candidate evidence files on non-target commits are historical/branch-local and remain unverified for target.commit." }
              : {}),
          },
      worktrees: boundedWt,
      omittedWorktrees: {
        unchangedOrMatched,
        truncated: truncatedWt,
      },
    });
  }

  allChangeReports.sort((a, b) => Number(b.hasDiscrepancy) - Number(a.hasDiscrepancy) || a.change_id.localeCompare(b.change_id));

  const changesWithDiscrepancies = allChangeReports.filter(item => item.hasDiscrepancy).length;
  const changesMatched = allChangeReports.length - changesWithDiscrepancies;

  const filteredChanges = includeMatched || selectedChangeId !== undefined
    ? allChangeReports
    : allChangeReports.filter(item => item.hasDiscrepancy);
  const matchedChangesOmitted = allChangeReports.length - filteredChanges.length;
  const boundedChanges = filteredChanges.slice(0, maxChanges);
  const changesTruncated = Math.max(0, filteredChanges.length - boundedChanges.length);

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
      activeChangesTotal: allChangeReports.length,
      changesWithDiscrepancies,
      changesMatched,
      behindTargetWorktreeEntries,
    },
    worktrees: worktreesOverview,
    changes: boundedChanges,
    omissions: {
      matchedChangesOmitted,
      changesTruncated,
      worktreeEntriesOmittedAsUnchanged: totalWorktreeEntriesOmittedAsUnchanged,
      worktreeEntriesTruncated: totalWorktreeEntriesTruncated,
      differingTasksTruncated: totalDifferingTasksTruncated,
      dirtyFilesTruncated: totalDirtyFilesTruncated,
    },
    uncertainties,
  };

  const revision = digest(JSON.stringify([
    resolved.workspaceId,
    { targetRef, change_id: selectedChangeId ?? null, includeMatched, maxChanges, maxWorktrees, maxTaskDiffs },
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
