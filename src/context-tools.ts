import { z } from "zod";
import { changeInput, changePathInput, commentReadInput, documentReadOutput, explicitWorkspacePathInput, pagesInput as pages, projectDocumentReadOutput, targetRefInput, taskIdInput, textInput as text, verificationCheckInput } from "./tool-schemas.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { OpenSpecWorkspace } from "./openspec.js";
import { ContextReader, type DocumentReadInput } from "./context-reader.js";
import { ArchiveService } from "./archive.js";
import { digest, page, type PageInput, type TextInput } from "./context.js";
import { integrationStatus, type IntegrationStatusInput } from "./integration-status.js";
import { recordVerification, verificationStatus, type RecordVerificationInput, type VerificationStatusInput } from "./verification-status.js";
import { projectStatus, type ProjectStatusInput } from "./project-status.js";

// Structured content is the data contract. Do not duplicate whole documents in text blocks.
export const reply = (result: unknown) => ({ content: [{ type: "text" as const, text: "Result in structuredContent.result." }], structuredContent: { result } });
type Scope = { workspacePath?: string | null };
type DocumentInput = Scope & DocumentReadInput & { id: string; path: string };
type ArchiveInput = TextInput & PageInput & { workspacePath: string; action: "preview" | "inspect" | "read" | "apply" | "result"; id?: string; token?: string; dependsOn?: string[]; overlapOrder?: string[]; section?: string; path?: string; version?: "before" | "after"; verification?: { summary: string; evidencePaths: string[] }; dependenciesReviewed?: boolean; specDiffsReviewed?: boolean; unknownTasksAcknowledged?: boolean };
export function registerContextTools(server: McpServer, workspaceInput: { workspacePath: z.ZodOptional<z.ZodNullable<z.ZodString>> }, required: (path?: string | null) => OpenSpecWorkspace, data: string) {
  const read = (path?: string | null) => new ContextReader(required(path), data);
  const annotations = { readOnlyHint: true, openWorldHint: false };
  const _meta = { ui: { visibility: ["model", "app"] } };
  registerAppTool(server, "list_changes", { description: "List active change IDs, sorted and paginated. Select an ID, then change_status/read_change. Stale or cross-project cursors fail.", inputSchema: { ...workspaceInput, ...pages }, annotations, _meta }, async ({ workspacePath, ...input }: Scope & PageInput) => reply(await read(workspacePath).changes(input)));
  registerAppTool(server, "list_project_documents", { description: "Explicit paginated inventory: project guidance (default), baseline specifications, archive, or all. Fetch exact text with read_project_document.", inputSchema: { ...workspaceInput, ...pages, category: z.enum(["project", "specification", "archive", "all"]).default("project").describe("Library section: project guidance/configuration, baseline specification, archived changes, or all. Defaults to project.") }, annotations, _meta }, async ({ workspacePath, category, ...input }: Scope & PageInput & { category: "project" | "specification" | "archive" | "all" }) => reply(await read(workspacePath).projectDocuments(category, input)));
  registerAppTool(server, "read_change", { description: "List files and review counts for one active OpenSpec change. Returns result.id, paginated result.documents, result.review and next-step guidance, without file bodies. Select an ID from list_changes. Use read_document for its Markdown and reviews, or read_change_file for other text/evidence. Follow documents.nextCursor before treating the inventory as complete; stale or cross-project cursors fail.", inputSchema: { ...workspaceInput, id: changeInput, ...pages }, annotations, _meta }, async ({ workspacePath, id, ...input }: Scope & PageInput & { id: string }) => reply(await read(workspacePath).change(id, input)));
  registerAppTool(server, "read_change_file", { description: "Read one active change file selected from read_change, including metadata or verification logs. Prefer read_document for Markdown with review comments; use read_project_document for library paths. Returns result with id, path and a text slice (content, revision, total, nextOffset); matching knownRevision omits text. Continue with nextOffset and expectedRevision. Binary files or files over 1 MB require repository file tools; missing files and stale revisions fail.", inputSchema: { ...workspaceInput, id: changeInput, path: z.string().describe("File path relative to openspec/changes/<id>/, selected from read_change; no absolute paths or traversal."), ...text }, annotations, _meta }, async ({ workspacePath, id, path, ...input }: Scope & TextInput & { id: string; path: string }) => reply(await read(workspacePath).file(id, path, input)));
  registerAppTool(server, "read_document", { description: "Read a selected change Markdown document and its retained review comments. Select id/path from list_changes/read_change; use read_project_document instead for guidance, baseline specs or paths from list_project_documents. Returns result as documented by outputSchema. Document text and comment previews paginate independently; follow nextOffset with expectedRevision and commentsPage.nextCursor with commentsCursor. Read truncated originals via commentId/commentField and their textPage/quotePage metadata. Reuse knownRevision AND knownCommentsRevision only while their content remains in context. For archives, supply the original change id plus archiveName. Invalid paths, stale revisions and changed identities fail; reload instead of combining inconsistent reads.", outputSchema: documentReadOutput, inputSchema: { ...workspaceInput, id: changeInput, path: changePathInput, ...text, ...commentReadInput, archiveName: z.string().optional().describe("Archived directory name, usually YYYY-MM-DD-<original-id>, from list_project_documents. Keep id as the original change ID; omit for active changes.") }, annotations, _meta }, async ({ workspacePath, id, path, ...input }: DocumentInput) => reply(await (input.commentId || input.commentField ? read(workspacePath).comment(id, path, input) : read(workspacePath).document(id, path, input))));
  registerAppTool(server, "read_project_document", { description: "Read project guidance, baseline specifications or archived documents selected from list_project_documents. Use read_document for a file in a known active change, and read_change_file for its non-Markdown evidence. Returns result as documented by outputSchema. Continue text with nextOffset/expectedRevision and reviews with commentsPage.nextCursor/commentsCursor. Archived reviews are included only when a saved archive operation record identifies the original change; otherwise reviewHistory reports the uncertainty. For those retained reviews, reuse knownRevision together with knownCommentsRevision and read original comment fields via commentId/commentField. Missing library paths, stale revisions and changed identities fail; restart the read after a conflict.", outputSchema: projectDocumentReadOutput, inputSchema: { ...workspaceInput, path: z.string().describe("Exact path returned by list_project_documents, relative to openspec/, such as specs/retries/spec.md or changes/archive/YYYY-MM-DD-add-retries/proposal.md."), ...text, ...commentReadInput }, annotations, _meta }, async ({ workspacePath, path, ...input }: Scope & DocumentReadInput & { path: string }) => reply(await read(workspacePath).projectDocument(path, input)));
  registerAppTool(server, "change_status", { description: "Compact planning/task status and review counts. Evidence is unassessed; validation and checked tasks never trigger archive. Reuse knownRevision. Follow evidence/deltaSpecs pages using section and cursor, or preview closeout for exact details.", inputSchema: { ...workspaceInput, id: changeInput, knownRevision: z.string().optional().describe("Revision of a retained status response for this same change and workspace; a match returns id/revision/unchanged only."), section: z.enum(["evidence", "deltaSpecs"]).optional().describe("Select a paginated evidence or delta-spec inventory instead of the status summary; follow result.nextCursor."), ...pages }, annotations, _meta }, async ({ workspacePath, id, knownRevision, section, ...input }: Scope & PageInput & { id: string; knownRevision?: string; section?: "evidence" | "deltaSpecs" }) => {
    const status = await new ArchiveService(required(workspacePath), data).status(id);
    const manifest = await read(workspacePath).change(id, { limit: 100 });
    const revision = digest(JSON.stringify([await required(workspacePath).identity(), manifest.documents.revision, manifest.review, status]));
    if (section) return reply(page<unknown>(status[section], input, revision));
    if (revision === knownRevision) return reply({ id, revision, unchanged: true });
    return reply({ ...status, review: manifest.review, tasks: { status: status.tasks.status, total: status.tasks.total, completed: status.tasks.completed, remaining: status.tasks.total - status.tasks.completed, unreadable: status.tasks.unreadable.length }, evidence: page(status.evidence, {}, revision), deltaSpecs: page(status.deltaSpecs, {}, revision), revision, unchanged: false });
  });
  registerAppTool(server, "integration_status", {
    description: "Read-only cross-worktree comparison of active OpenSpec changes against a pinned Git target commit. Requires explicit workspacePath and targetRef (including a target without its own checkout). Discrepancies-first by default; filter one change with change_id or include matched entries with includeMatched. Uses merge bases to separate older copies from new work, separates committed state from local uncommitted changes, and reflects exact full-scope verified target-commit assessments when present while keeping targetStatus='unverified' otherwise. Never fetches, checks out, writes, or executes repository code.",
    inputSchema: {
      workspacePath: explicitWorkspacePathInput,
      targetRef: targetRefInput,
      change_id: changeInput.optional().describe("Optional single active OpenSpec change ID to inspect. When set, only that change is evaluated and returned even if matched."),
      includeMatched: z.boolean().optional().describe("Include clean matched/unchanged changes and worktrees; defaults to false (discrepancies-first)."),
      maxChanges: z.number().int().min(1).max(50).optional().describe("Maximum change entries returned, 1–50; defaults to 20. Overflow is reported in omissions."),
      maxWorktrees: z.number().int().min(1).max(50).optional().describe("Maximum worktree entries returned per change, 1–50; defaults to 20. Overflow is reported in omissions."),
      maxTaskDiffs: z.number().int().min(1).max(100).optional().describe("Maximum differing task IDs returned per worktree comparison, 1–100; defaults to 20. Overflow is reported in omissions."),
      knownRevision: z.string().optional().describe("Revision from an earlier integration_status response for the same workspace and query; a match returns a compact unchanged summary."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta,
  }, async ({ workspacePath, ...input }: { workspacePath: string } & IntegrationStatusInput) => reply(await integrationStatus(new OpenSpecWorkspace(workspacePath), input, data)));
  registerAppTool(server, "record_verification", {
    description: "Record an explicit caller-supplied verification assessment bound to a pinned Git target commit, repository ID, OpenSpec change_id, optional task_id, and OpenSpec change content digest. Persists strictly outside the Git repository in SpecPlanner's private data directory using atomic writes; never mutates repository files, executes repository code, independently proves checks, or triggers archive. Every evidence path must exist as a regular non-symlink blob under openspec/changes/<change_id>/ in target.commit.",
    inputSchema: {
      workspacePath: explicitWorkspacePathInput,
      targetRef: targetRefInput,
      change_id: changeInput,
      task_id: taskIdInput.nullable().optional(),
      outcome: z.enum(["verified", "failed", "inconclusive"]).describe("Caller-assessed verification outcome on target.commit."),
      scope: z.enum(["full", "partial"]).describe("Scope of verification on target.commit. Only 'full' with outcome='verified' establishes targetStatus='verified'; 'partial' (e.g. reduced_load) never establishes full target acceptance."),
      scopeNote: z.string().min(1).max(200).optional().describe("Optional scope qualification, such as 'reduced_load' or 'unit_tests_only'."),
      summary: z.string().min(1).max(10000).describe("Non-empty English summary of caller-observed verification outcomes and limits."),
      evidencePaths: z.array(z.string().min(1).max(1000)).max(100).describe("Relative file paths under openspec/changes/<change_id>/ verified to exist as regular non-symlink blobs in target.commit; at least one path is required when outcome='verified'."),
      checks: z.array(verificationCheckInput).max(50).optional().describe("Optional structured list of checks executed by the caller."),
      notes: z.string().max(4000).optional().describe("Optional caller notes or caveats."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta,
  }, async ({ workspacePath, ...input }: { workspacePath: string } & RecordVerificationInput) => reply(await recordVerification(new OpenSpecWorkspace(workspacePath), input, data)));
  registerAppTool(server, "verification_status", {
    description: "Read-only evaluation of caller-recorded target-commit verification assessments for a pinned targetRef, change_id, and optional task_id. Returns targetStatus='verified' (targetVerified=true, fullAcceptanceMet=true) ONLY when the latest exact full-scope assessment matches (repositoryId, targetCommit, change_id, task_id scope, changeContentDigest) with outcome='verified'. Partial assessments report targetStatus='partial' (fullAcceptanceMet=false). Assessments on other commits never verify target.commit and appear separately in otherCommitAssessments with Git ancestry and caveats. Candidate evidence files in target.commit are reported separately as unassessed hints.",
    inputSchema: {
      workspacePath: explicitWorkspacePathInput,
      targetRef: targetRefInput,
      change_id: changeInput,
      task_id: taskIdInput.nullable().optional(),
      maxOtherAssessments: z.number().int().min(1).max(50).optional().describe("Maximum non-target commit assessments returned, 1–50; defaults to 20. Overflow is reported in omissions."),
      knownRevision: z.string().optional().describe("Revision from an earlier verification_status response for the same workspace and query; a match returns a compact unchanged summary."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta,
  }, async ({ workspacePath, ...input }: { workspacePath: string } & VerificationStatusInput) => reply(await verificationStatus(new OpenSpecWorkspace(workspacePath), input, data)));
  registerAppTool(server, "project_status", {
    description: "Read-only cross-change rollup combining cross-worktree Git integration status and target-commit verification across active OpenSpec changes against a pinned targetRef. Returns compact, deterministic, discrepancies-first per-change entries keeping four dimensions separate: target planning/task checklists, Git integration summary, OpenSpec content equivalence, and target verification status. Never collapses them into a single 'done' flag and never fetches, checks out, writes repository files, or executes code.",
    inputSchema: {
      workspacePath: explicitWorkspacePathInput,
      targetRef: targetRefInput,
      includeMatched: z.boolean().optional().describe("Include changes that are cleanly matched across worktrees, complete in target planning/tasks, and verified on target.commit; defaults to false (discrepancies-first)."),
      maxChanges: z.number().int().min(1).max(50).optional().describe("Maximum change entries returned, 1–50; defaults to 20. Overflow is reported in omissions."),
      maxWorktrees: z.number().int().min(1).max(50).optional().describe("Maximum worktree entries returned per change, 1–50; defaults to 20. Overflow is reported in omissions."),
      maxTaskDiffs: z.number().int().min(1).max(100).optional().describe("Maximum differing task IDs returned per change and worktree, 1–100; defaults to 20. Overflow is reported in omissions."),
      knownRevision: z.string().optional().describe("Revision from an earlier project_status response for the same workspace and query; a match returns a compact unchanged summary."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta,
  }, async ({ workspacePath, ...input }: { workspacePath: string } & ProjectStatusInput) => reply(await projectStatus(new OpenSpecWorkspace(workspacePath), input, data)));
  registerAppTool(server, "archive_change", {
    description: "Explicit closeout: preview simulates official sync+archive in a temporary repo; inspect/read exposes every original input and exact spec diff. Resolve overlaps/dependencies, verify implementation using saved evidence, then explicitly apply the token with review confirmations. Concurrent edits invalidate previews. result reports actual mutations and recovery. Never archives from validation or task completion alone.",
    inputSchema: { workspacePath: z.string().min(1).describe("Trusted absolute repository path from this chat. Required for every archive action; personal storage and implicit workspace defaults are not accepted."), action: z.enum(["preview", "inspect", "read", "apply", "result"]).describe("preview creates a review token for id; inspect lists a token section; read retrieves a token file; apply archives the reviewed token with verification; result retrieves the operation outcome."), id: changeInput.optional().describe("Active change ID, required only for preview. All later actions use its returned token."), token: z.string().optional().describe("Opaque token returned by preview in this workspace, required for inspect/read/apply/result. Changed inputs invalidate it; create and review a fresh preview."),
      dependsOn: z.array(z.string()).max(100).optional().describe("Change IDs this preview depends on; supplied during preview. Inspect proposal/design for dependencies before declaring the list complete."), overlapOrder: z.array(z.string()).max(100).optional().describe("Reviewed order containing this change and every overlapping active change exactly once; required during preview when capabilities overlap."), section: z.enum(["files", "specs", "tasks", "evidence", "deltaSpecs", "planningArtifacts", "overlaps", "blockers", "diagnostics", "changes", "remaining", "observedChanges", "pendingSpecs"]).optional().describe("Token inventory to inspect; required for action=inspect. Choose from the preview/outcome sections and follow returned nextCursor values."),
      path: z.string().optional().describe("Specification path from affectedSpecs or inspect section=specs, relative to openspec/, or $diagnostics for complete CLI diagnostics. Required for action=read; other change files use read_change_file."), version: z.enum(["before", "after"]).optional().describe("Token file version to read; defaults to after. Use before/after to inspect exact specification changes."), cursor: pages.cursor, limit: z.number().int().min(1).max(64000).optional().describe("For inspect: entries per page, 1–100 (default 20). For read: UTF-16 units per slice, 1–64,000 (default 12,000)."), offset: text.offset, expectedRevision: text.expectedRevision,
      verification: z.object({ summary: z.string().min(1).max(10000).describe("English summary of actual implementation verification and observed outcomes; task checkboxes or document validation alone are insufficient."), evidencePaths: z.array(z.string()).min(1).max(100).describe("Saved evidence files relative to openspec/changes/<id>/, selected from the reviewed change inventory; 1–100 paths.") }).optional().describe("Required for apply: verification summary and existing saved evidence, reviewed against this token."), dependenciesReviewed: z.boolean().optional().describe("Must be true for apply after reviewing dependencies and overlaps."), specDiffsReviewed: z.boolean().optional().describe("Must be true for apply after inspecting the exact before/after specification changes."), unknownTasksAcknowledged: z.boolean().optional().describe("Explicitly acknowledge unassessed task status when the preview requires it; does not replace implementation verification.") },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, _meta,
  }, async (input: ArchiveInput) => {
    const service = new ArchiveService(new OpenSpecWorkspace(input.workspacePath), data);
    const requireValue = (value: string | undefined, name: string) => { if (!value) throw new Error(`${name} is required for ${input.action}.`); return value; };
    if (input.action === "preview") return reply(await service.preview(requireValue(input.id, "id"), { dependsOn: input.dependsOn, overlapOrder: input.overlapOrder }));
    const token = requireValue(input.token, "token");
    if (input.action === "inspect") return reply(await service.inspect(token, requireValue(input.section, "section"), input));
    if (input.action === "read") return reply(await service.read(token, requireValue(input.path, "path"), input.version ?? "after", input));
    if (input.action === "result") return reply(await service.result(token));
    if (!input.verification) throw new Error("Explicit implementation verification with saved evidence is required.");
    return reply(await service.apply(token, { verification: input.verification, dependenciesReviewed: input.dependenciesReviewed === true, specDiffsReviewed: input.specDiffsReviewed === true, unknownTasksAcknowledged: input.unknownTasksAcknowledged }));
  });
}
