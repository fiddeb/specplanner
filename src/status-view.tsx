import { useEffect, useMemo, useRef, useState } from "react";
import type { IntegrationStatusResult } from "./integration-status.js";
import type { PanelClient } from "./panel-client.js";
import type { ProjectStatusResult } from "./project-status.js";
import type {
  RecordVerificationResult,
  VerificationStatusResult,
} from "./verification-status.js";
import type {
  VerificationOutcome,
  VerificationScope,
} from "./verification-store.js";
import {
  buildProjectStatusView,
  buildRecordVerificationPayload,
  buildSelectedChangeDetailView,
  createEmptySelectedDetailState,
  createInitialRecordVerificationFormState,
  detailQueryKey,
  displayBranch,
  mergeIntegrationStatusResponse,
  mergeProjectStatusResponse,
  mergeVerificationStatusResponse,
  normalizeTargetRef,
  normalizeTaskIdFilter,
  projectQueryKey,
  RECORD_VERIFICATION_NOTICE,
  shortSha,
  shouldFollowUpSelectedDetail,
  statusPanelMode,
} from "./status-model.js";

function extractToolError(result: { content?: { type: string; text?: string }[] }, fallback: string): string {
  const message = result.content
    ?.filter(item => item.type === "text" && typeof item.text === "string")
    .map(item => item.text)
    .join(" ")
    .trim();
  return message || fallback;
}

export function StatusView({
  app,
  workspacePath,
  preview = false,
  active = true,
  onOpenInPlan,
}: {
  app: PanelClient | null;
  workspacePath?: string | null;
  preview?: boolean;
  active?: boolean;
  onOpenInPlan?: (changeId: string) => void;
}) {
  const mode = statusPanelMode({ app, workspacePath, preview });

  const [targetRefDraft, setTargetRefDraft] = useState("main");
  const [appliedTargetRef, setAppliedTargetRef] = useState("main");
  const [includeMatched, setIncludeMatched] = useState(false);

  const [projectResult, setProjectResult] = useState<ProjectStatusResult | null>(null);
  const [projectRevision, setProjectRevision] = useState<string | null>(null);
  const [loadedProjectKey, setLoadedProjectKey] = useState<string | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [refreshNote, setRefreshNote] = useState("");

  const [selectedChangeId, setSelectedChangeId] = useState<string | null>(null);
  const [taskFilterDraft, setTaskFilterDraft] = useState("");
  const [appliedTaskFilter, setAppliedTaskFilter] = useState<string | null>(null);
  const [integrationResult, setIntegrationResult] = useState<IntegrationStatusResult | null>(null);
  const [integrationRevision, setIntegrationRevision] = useState<string | null>(null);
  const [verificationResult, setVerificationResult] = useState<VerificationStatusResult | null>(null);
  const [verificationRevision, setVerificationRevision] = useState<string | null>(null);
  const [loadedDetailKey, setLoadedDetailKey] = useState<string | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailRefreshNote, setDetailRefreshNote] = useState("");

  // Collapsible opt-in record_verification form state
  const [recordTaskId, setRecordTaskId] = useState("");
  const [recordOutcome, setRecordOutcome] = useState<VerificationOutcome>("verified");
  const [recordScope, setRecordScope] = useState<VerificationScope>("full");
  const [recordScopeNote, setRecordScopeNote] = useState("");
  const [recordSummary, setRecordSummary] = useState("");
  const [recordSelectedEvidence, setRecordSelectedEvidence] = useState<string[]>([]);
  const [recordAdditionalEvidence, setRecordAdditionalEvidence] = useState("");
  const [recordNotes, setRecordNotes] = useState("");
  const [recordBusy, setRecordBusy] = useState(false);
  const [recordErrors, setRecordErrors] = useState<string[]>([]);
  const [recordReceipt, setRecordReceipt] = useState<RecordVerificationResult | null>(null);

  const projectReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const selectedChangeIdRef = useRef<string | null>(null);
  const appliedTaskFilterRef = useRef<string | null>(null);
  const pinnedTargetCommitRef = useRef<string | null>(null);
  const detailTargetCommitRef = useRef<string | null>(null);

  function clearDetailState() {
    const empty = createEmptySelectedDetailState();
    detailTargetCommitRef.current = null;
    setIntegrationResult(empty.integrationResult);
    setIntegrationRevision(empty.integrationRevision);
    setVerificationResult(empty.verificationResult);
    setVerificationRevision(empty.verificationRevision);
    setLoadedDetailKey(empty.loadedDetailKey);
    setDetailError(empty.detailError);
    setDetailRefreshNote(empty.detailRefreshNote);
  }

  function resetRecordForm(nextTaskId = "") {
    const initial = createInitialRecordVerificationFormState(nextTaskId);
    setRecordTaskId(initial.taskId);
    setRecordOutcome(initial.outcome);
    setRecordScope(initial.scope);
    setRecordScopeNote(initial.scopeNote);
    setRecordSummary(initial.summary);
    setRecordSelectedEvidence(initial.selectedEvidence);
    setRecordAdditionalEvidence(initial.additionalEvidence);
    setRecordNotes(initial.notes);
    setRecordErrors(initial.errors);
    setRecordReceipt(initial.receipt);
  }

  async function callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    if (!app) throw new Error("Connect a local Git repository to load status.");
    const response = await app.callServerTool({ name, arguments: args });
    if (response.isError) {
      throw new Error(extractToolError(response, `${name} failed.`));
    }
    const structured = response.structuredContent as { result?: T } | undefined;
    if (!structured || structured.result === undefined) {
      throw new Error(`${name} did not return structured result data.`);
    }
    return structured.result;
  }

  async function loadProjectStatus(options?: {
    targetRef?: string;
    includeMatched?: boolean;
    forceFresh?: boolean;
  }): Promise<ProjectStatusResult | null> {
    if (mode !== "connected") return null;
    const refInput = options?.targetRef ?? targetRefDraft;
    const checkedRef = normalizeTargetRef(refInput);
    if (!checkedRef.ok) {
      setProjectError(checkedRef.error);
      return null;
    }
    const nextRef = checkedRef.value;
    const nextIncludeMatched = options?.includeMatched ?? includeMatched;
    const queryKey = projectQueryKey(nextRef, nextIncludeMatched);
    const useKnownRevision = !options?.forceFresh && loadedProjectKey === queryKey && projectRevision !== null;

    const reqId = ++projectReqRef.current;
    setProjectBusy(true);
    setProjectError("");
    setRefreshNote("");
    try {
      const response = await callTool<ProjectStatusResult>("project_status", {
        targetRef: nextRef,
        includeMatched: nextIncludeMatched,
        ...(useKnownRevision ? { knownRevision: projectRevision } : {}),
      });
      if (reqId !== projectReqRef.current) return null;
      const merged = mergeProjectStatusResponse(
        loadedProjectKey === queryKey ? projectResult : null,
        response,
      );
      const previousTargetCommit = pinnedTargetCommitRef.current;
      const nextTargetCommit = merged.data.target.commit;
      pinnedTargetCommitRef.current = nextTargetCommit;
      if (previousTargetCommit !== null && previousTargetCommit !== nextTargetCommit) {
        detailReqRef.current++;
        clearDetailState();
        resetRecordForm("");
      }
      setAppliedTargetRef(nextRef);
      setProjectResult(merged.data);
      setProjectRevision(merged.revision);
      setLoadedProjectKey(queryKey);
      setRefreshNote(merged.reusedPrevious ? "Up to date (unchanged)" : "Loaded latest status");
      return merged.data;
    } catch (error) {
      if (reqId === projectReqRef.current) {
        setProjectError(error instanceof Error ? error.message : "Failed to load project status.");
      }
      return null;
    } finally {
      if (reqId === projectReqRef.current) setProjectBusy(false);
    }
  }

  async function loadChangeDetails(options: {
    changeId: string;
    targetRef?: string;
    taskId?: string | null;
    includeMatched?: boolean;
    forceFresh?: boolean;
  }): Promise<void> {
    if (mode !== "connected") return;
    const nextRef = options.targetRef ?? appliedTargetRef;
    const nextTaskId = options.taskId !== undefined ? options.taskId : appliedTaskFilter;
    const nextIncludeMatched = options.includeMatched ?? includeMatched;
    const queryKey = detailQueryKey(nextRef, options.changeId, nextTaskId, nextIncludeMatched);
    const sameQuery = !options.forceFresh && loadedDetailKey === queryKey;

    const reqId = ++detailReqRef.current;
    setDetailBusy(true);
    setDetailError("");
    setDetailRefreshNote("");
    try {
      const [intResponse, verResponse] = await Promise.all([
        callTool<IntegrationStatusResult>("integration_status", {
          targetRef: nextRef,
          change_id: options.changeId,
          includeMatched: nextIncludeMatched,
          ...(sameQuery && integrationRevision ? { knownRevision: integrationRevision } : {}),
        }),
        callTool<VerificationStatusResult>("verification_status", {
          targetRef: nextRef,
          change_id: options.changeId,
          ...(nextTaskId !== null ? { task_id: nextTaskId } : {}),
          ...(sameQuery && verificationRevision ? { knownRevision: verificationRevision } : {}),
        }),
      ]);
      if (reqId !== detailReqRef.current || selectedChangeIdRef.current !== options.changeId) return;

      const mergedInt = mergeIntegrationStatusResponse(
        sameQuery ? integrationResult : null,
        intResponse,
      );
      const mergedVer = mergeVerificationStatusResponse(
        sameQuery ? verificationResult : null,
        verResponse,
      );
      if (
        mergedVer.data.change_id !== options.changeId ||
        mergedInt.data.target.commit !== mergedVer.data.target.commit
      ) {
        clearDetailState();
        resetRecordForm("");
        setDetailError("Target commit moved while loading change details. Refresh to load a consistent snapshot.");
        return;
      }
      const previousDetailCommit = detailTargetCommitRef.current;
      const nextDetailCommit = mergedVer.data.target.commit;
      detailTargetCommitRef.current = nextDetailCommit;
      if (previousDetailCommit !== null && previousDetailCommit !== nextDetailCommit) {
        resetRecordForm("");
      }
      setIntegrationResult(mergedInt.data);
      setIntegrationRevision(mergedInt.revision);
      setVerificationResult(mergedVer.data);
      setVerificationRevision(mergedVer.revision);
      setLoadedDetailKey(queryKey);
      setDetailRefreshNote(
        mergedInt.reusedPrevious && mergedVer.reusedPrevious
          ? "Details up to date (unchanged)"
          : "Loaded change details",
      );
    } catch (error) {
      if (reqId === detailReqRef.current && selectedChangeIdRef.current === options.changeId) {
        setDetailError(error instanceof Error ? error.message : "Failed to load change details.");
      }
    } finally {
      if (reqId === detailReqRef.current) setDetailBusy(false);
    }
  }

  useEffect(() => {
    if (mode !== "connected" || !active || hasLoadedOnceRef.current) return;
    hasLoadedOnceRef.current = true;
    void loadProjectStatus({ targetRef: appliedTargetRef, includeMatched });
  }, [mode, active]);

  const projectView = useMemo(
    () => (projectResult ? buildProjectStatusView(projectResult) : null),
    [projectResult],
  );

  const detailView = useMemo(
    () =>
      selectedChangeId
        ? buildSelectedChangeDetailView({
            change_id: selectedChangeId,
            integration: integrationResult,
            verification: verificationResult,
          })
        : null,
    [selectedChangeId, integrationResult, verificationResult],
  );

  function selectChange(changeId: string) {
    selectedChangeIdRef.current = changeId;
    appliedTaskFilterRef.current = null;
    setSelectedChangeId(changeId);
    setTaskFilterDraft("");
    setAppliedTaskFilter(null);
    clearDetailState();
    resetRecordForm("");
    void loadChangeDetails({
      changeId,
      targetRef: appliedTargetRef,
      taskId: null,
      includeMatched,
      forceFresh: true,
    });
  }

  async function handleRefreshSubmit(event: React.FormEvent) {
    event.preventDefault();
    const checked = normalizeTargetRef(targetRefDraft);
    if (!checked.ok) {
      setProjectError(checked.error);
      return;
    }
    const targetChanged = checked.value !== appliedTargetRef;
    if (targetChanged) {
      detailReqRef.current++;
      clearDetailState();
      resetRecordForm("");
    }
    const initialSelection = selectedChangeIdRef.current;
    const refreshed = await loadProjectStatus({ targetRef: checked.value, includeMatched });
    if (
      !shouldFollowUpSelectedDetail({
        refreshedProject: refreshed,
        initialChangeId: initialSelection,
        currentChangeId: selectedChangeIdRef.current,
      })
    ) {
      return;
    }
    await loadChangeDetails({
      changeId: initialSelection!,
      targetRef: checked.value,
      taskId: appliedTaskFilterRef.current,
      includeMatched,
      forceFresh: targetChanged,
    });
  }

  async function handleIncludeMatchedToggle(checked: boolean) {
    setIncludeMatched(checked);
    const initialSelection = selectedChangeIdRef.current;
    const refreshed = await loadProjectStatus({ targetRef: appliedTargetRef, includeMatched: checked });
    if (
      !shouldFollowUpSelectedDetail({
        refreshedProject: refreshed,
        initialChangeId: initialSelection,
        currentChangeId: selectedChangeIdRef.current,
      })
    ) {
      return;
    }
    await loadChangeDetails({
      changeId: initialSelection!,
      targetRef: appliedTargetRef,
      taskId: appliedTaskFilterRef.current,
      includeMatched: checked,
      forceFresh: true,
    });
  }

  async function handleTaskFilterSubmit(event: React.FormEvent) {
    event.preventDefault();
    const currentSelection = selectedChangeIdRef.current;
    if (!currentSelection) return;
    const checked = normalizeTaskIdFilter(taskFilterDraft);
    if (!checked.ok) {
      setDetailError(checked.error);
      return;
    }
    appliedTaskFilterRef.current = checked.value;
    setAppliedTaskFilter(checked.value);
    setRecordTaskId(checked.value ?? "");
    await loadChangeDetails({
      changeId: currentSelection,
      targetRef: appliedTargetRef,
      taskId: checked.value,
      includeMatched,
      forceFresh: true,
    });
  }

  async function handleRecordVerification(event: React.FormEvent) {
    event.preventDefault();
    if (!detailView || recordBusy || detailBusy || projectBusy) return;
    const submittingChangeId = detailView.change_id;
    const submittingTargetCommit = detailView.targetCommit;
    setRecordErrors([]);
    setRecordReceipt(null);

    const built = buildRecordVerificationPayload({
      targetCommit: submittingTargetCommit,
      change_id: submittingChangeId,
      task_id: recordTaskId,
      outcome: recordOutcome,
      scope: recordScope,
      scopeNote: recordScopeNote,
      summary: recordSummary,
      selectedEvidencePaths: recordSelectedEvidence,
      additionalEvidenceText: recordAdditionalEvidence,
      notes: recordNotes,
    });

    if (!built.ok) {
      setRecordErrors(built.errors);
      return;
    }

    setRecordBusy(true);
    try {
      const receipt = await callTool<RecordVerificationResult>(
        "record_verification",
        built.payload as Record<string, unknown>,
      );
      if (
        selectedChangeIdRef.current === submittingChangeId &&
        detailTargetCommitRef.current === submittingTargetCommit
      ) {
        resetRecordForm(appliedTaskFilterRef.current ?? "");
        setRecordReceipt(receipt);
      }
      const refreshed = await loadProjectStatus({ targetRef: appliedTargetRef, includeMatched, forceFresh: true });
      if (
        !shouldFollowUpSelectedDetail({
          refreshedProject: refreshed,
          initialChangeId: submittingChangeId,
          currentChangeId: selectedChangeIdRef.current,
        })
      ) {
        return;
      }
      await loadChangeDetails({
        changeId: submittingChangeId,
        targetRef: appliedTargetRef,
        taskId: appliedTaskFilterRef.current,
        includeMatched,
        forceFresh: true,
      });
    } catch (error) {
      if (selectedChangeIdRef.current === submittingChangeId) {
        setRecordErrors([error instanceof Error ? error.message : "Failed to record target verification."]);
      }
    } finally {
      setRecordBusy(false);
    }
  }

  if (mode === "personal") {
    return (
      <section className="status-pane status-empty" aria-label="Repository status">
        <span className="eyebrow">Status</span>
        <h2>Repository required for Git integration and verification</h2>
        <p>
          You are using the personal board. Cross-worktree Git integration, content equivalence, and target-commit
          verification status require a connected local Git repository.
        </p>
        <p>
          Open SpecPlanner in a local Git repository (or choose a repository above) to inspect active changes across
          worktrees and record target-commit verification assessments.
        </p>
      </section>
    );
  }

  if (mode === "unconnected") {
    return (
      <section className="status-pane status-empty" aria-label="Repository status">
        <span className="eyebrow">Status</span>
        <h2>Connect a local Git repository</h2>
        <p>
          Cross-worktree Git integration and target-commit verification status require a connected local Git repository.
          Standalone preview and unconnected sessions do not inspect Git repositories.
        </p>
      </section>
    );
  }

  return (
    <section className="status-pane" aria-label="Integration, verification, and project status">
      <form className="status-toolbar" onSubmit={event => void handleRefreshSubmit(event)}>
        <label className="status-target-input">
          Target ref
          <input
            value={targetRefDraft}
            onChange={event => setTargetRefDraft(event.target.value)}
            placeholder="main"
            disabled={projectBusy}
          />
        </label>
        <label className="status-toggle">
          <input
            type="checkbox"
            checked={includeMatched}
            disabled={projectBusy}
            onChange={event => void handleIncludeMatchedToggle(event.target.checked)}
          />
          Include matched &amp; verified
        </label>
        <button type="submit" disabled={projectBusy}>
          {projectBusy ? "Refreshing…" : "Refresh"}
        </button>
        {refreshNote && <span className="status-note" role="status">{refreshNote}</span>}
      </form>

      {projectError && <p className="status-alert" role="alert">{projectError}</p>}

      {!projectView && !projectError && (
        <p className="status-note">{projectBusy ? "Inspecting worktrees and target verification…" : "Click Refresh to inspect repository status."}</p>
      )}

      {projectView && (
        <>
          <div className="status-meta-bar">
            <span><strong>Project:</strong> {projectView.projectLabel}</span>
            <span>
              <strong>Target:</strong> <code>{projectView.targetRef}</code>{" "}
              <code title={projectView.targetCommit}>{projectView.targetShortCommit}</code>
              {projectView.targetFullRef ? ` (${projectView.targetFullRef})` : ""}
            </span>
            <span>
              {projectView.checkedOutInWorktrees.length > 0
                ? `Checked out in ${projectView.checkedOutInWorktrees.length} worktree(s)`
                : "Not checked out in any worktree (evaluated directly from Git objects)"}
            </span>
          </div>

          <div className="status-summary-grid" aria-label="Project status summary counts">
            <div className="status-summary-card">
              <span className="status-card-label">Worktrees</span>
              <strong>{projectView.summary.worktreesAccessible}/{projectView.summary.worktreesTotal} accessible</strong>
              <small>
                {projectView.summary.worktreesInaccessible} inaccessible · {projectView.summary.worktreesDirty} dirty ·{" "}
                {projectView.summary.worktreesDetached} detached
              </small>
            </div>
            <div className="status-summary-card">
              <span className="status-card-label">Integration across worktrees</span>
              <strong>{projectView.summary.changesWithIntegrationDiscrepancies} with discrepancies</strong>
              <small>
                {projectView.summary.changesMatchedAcrossWorktrees} matched · {projectView.summary.activeChangesTotal} active total
              </small>
            </div>
            <div className="status-summary-card">
              <span className="status-card-label">Target tasks (pinned commit)</span>
              <strong>
                {projectView.summary.changesByTargetTaskStatus.complete} complete ·{" "}
                {projectView.summary.changesByTargetTaskStatus.incomplete} incomplete
              </strong>
              <small>
                {projectView.summary.changesByTargetTaskStatus.unknown} unknown ·{" "}
                {projectView.summary.changesByTargetTaskStatus.absent} absent on target
              </small>
            </div>
            <div className="status-summary-card">
              <span className="status-card-label">Target verification (pinned commit)</span>
              <strong>
                {projectView.summary.changesByVerificationStatus.verified} verified ·{" "}
                {projectView.summary.changesByVerificationStatus.unverified} unverified
              </strong>
              <small>
                {projectView.summary.changesByVerificationStatus.partial} partial ·{" "}
                {projectView.summary.changesByVerificationStatus.failed} failed ·{" "}
                {projectView.summary.changesByVerificationStatus.inconclusive} inconclusive ·{" "}
                {projectView.summary.changesFullyMatchedAndVerified} clean across all 4 dimensions
              </small>
            </div>
          </div>

          {(projectView.omissionItems.length > 0 ||
            projectView.worktreeCaveats.length > 0 ||
            projectView.uncertainties.length > 0) && (
            <section className="status-caveats" aria-label="Omissions and uncertainties">
              <h3>Omissions &amp; uncertainties</h3>
              <ul>
                {projectView.omissionItems.map(item => (
                  <li key={item.key}>{item.label}: <strong>{item.count}</strong></li>
                ))}
                {projectView.worktreeCaveats.map(item => (
                  <li key={item.key}>{item.label}: <strong>{item.count}</strong></li>
                ))}
                {projectView.uncertainties.map(note => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </section>
          )}

          <div className="status-change-list" aria-label="Active changes (discrepancies first)">
            <div className="status-section-heading">
              <h2>Active changes (discrepancies first)</h2>
              <small>
                Four separate dimensions per change. Checked tasks, Git ancestry, content equivalence, and non-target
                assessments never establish target verification.
              </small>
            </div>

            {projectView.changes.length === 0 ? (
              <p className="status-note">
                {projectView.summary.activeChangesTotal === 0
                  ? "No active OpenSpec changes found across registered worktrees or target commit."
                  : "All active changes are matched and verified on the target commit. Enable 'Include matched & verified' to view them."}
              </p>
            ) : (
              <ul className="status-cards">
                {projectView.changes.map(item => (
                  <li
                    key={item.change_id}
                    className={`status-change-card ${selectedChangeId === item.change_id ? "is-selected" : ""}`}
                  >
                    <div className="status-change-header">
                      <button
                        type="button"
                        className="status-select-btn"
                        aria-pressed={selectedChangeId === item.change_id}
                        onClick={() => selectChange(item.change_id)}
                      >
                        {item.change_id}
                      </button>
                      <div className="status-change-actions">
                        <button
                          type="button"
                          onClick={() => selectChange(item.change_id)}
                        >
                          {selectedChangeId === item.change_id ? "Inspecting" : "Inspect details"}
                        </button>
                        {onOpenInPlan && (
                          <button type="button" onClick={() => onOpenInPlan(item.change_id)}>
                            Open in Plan
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="status-dimensions">
                      <div className="status-dimension">
                        <span className="status-dim-title">1. {item.planningAndTasks.label}</span>
                        <p>{item.planningAndTasks.summaryText}</p>
                        {item.planningAndTasks.planningReason && (
                          <small>{item.planningAndTasks.planningReason}</small>
                        )}
                        {item.planningAndTasks.archiveCandidates.length > 0 && (
                          <small>Archive candidates: {item.planningAndTasks.archiveCandidates.join(", ")}</small>
                        )}
                      </div>

                      <div className="status-dimension">
                        <span className="status-dim-title">2. {item.gitIntegration.label}</span>
                        <p>{item.gitIntegration.summaryText}</p>
                        {item.gitIntegration.differingTaskIds.length > 0 && (
                          <small>
                            Differing task IDs: <code>{item.gitIntegration.differingTaskIds.join(", ")}</code>
                            {item.gitIntegration.omittedDifferingTaskIds > 0
                              ? ` (+${item.gitIntegration.omittedDifferingTaskIds} omitted)`
                              : ""}
                          </small>
                        )}
                      </div>

                      <div className="status-dimension">
                        <span className="status-dim-title">3. {item.contentEquivalence.label}</span>
                        <p>{item.contentEquivalence.summaryText}</p>
                        <small>
                          Target digest:{" "}
                          <code>
                            {item.contentEquivalence.targetContentDigest
                              ? shortSha(item.contentEquivalence.targetContentDigest)
                              : "absent"}
                          </code>
                        </small>
                      </div>

                      <div className="status-dimension">
                        <span className="status-dim-title">4. {item.targetVerification.label}</span>
                        <p>{item.targetVerification.summaryText}</p>
                        {item.targetVerification.latestTargetAssessment && (
                          <small>
                            Latest target assessment: {item.targetVerification.latestTargetAssessment.outcome} (
                            {item.targetVerification.latestTargetAssessment.scope}
                            {item.targetVerification.latestTargetAssessment.scopeNote
                              ? ` · ${item.targetVerification.latestTargetAssessment.scopeNote}`
                              : ""}
                            )
                          </small>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedChangeId && (
            <section className="status-detail" aria-label={`Details for ${selectedChangeId}`}>
              <div className="status-detail-header">
                <div>
                  <span className="eyebrow">Selected change</span>
                  <h2>{selectedChangeId}</h2>
                  {detailView && (
                    <small>
                      Pinned target: <code>{detailView.targetRef}</code>{" "}
                      <code title={detailView.targetCommit}>{detailView.targetShortCommit}</code>
                    </small>
                  )}
                </div>
                <div className="status-detail-actions">
                  <button
                    type="button"
                    disabled={detailBusy}
                    onClick={() =>
                      void loadChangeDetails({
                        changeId: selectedChangeId,
                        targetRef: appliedTargetRef,
                        taskId: appliedTaskFilter,
                        includeMatched,
                      })
                    }
                  >
                    {detailBusy ? "Loading…" : "Refresh details"}
                  </button>
                  {onOpenInPlan && (
                    <button type="button" onClick={() => onOpenInPlan(selectedChangeId)}>
                      Open in Plan
                    </button>
                  )}
                </div>
              </div>

              <form className="status-task-filter" onSubmit={event => void handleTaskFilterSubmit(event)}>
                <label>
                  Task filter (optional, e.g. 3.2)
                  <input
                    value={taskFilterDraft}
                    onChange={event => setTaskFilterDraft(event.target.value)}
                    placeholder="Change-level (blank) or task ID"
                    disabled={detailBusy}
                  />
                </label>
                <button type="submit" disabled={detailBusy}>Apply task filter</button>
                {appliedTaskFilter && (
                  <button
                    type="button"
                    disabled={detailBusy}
                    onClick={() => {
                      appliedTaskFilterRef.current = null;
                      setTaskFilterDraft("");
                      setAppliedTaskFilter(null);
                      setRecordTaskId("");
                      void loadChangeDetails({
                        changeId: selectedChangeId,
                        targetRef: appliedTargetRef,
                        taskId: null,
                        includeMatched,
                        forceFresh: true,
                      });
                    }}
                  >
                    Clear filter
                  </button>
                )}
                {detailRefreshNote && <span className="status-note">{detailRefreshNote}</span>}
              </form>

              {detailError && <p className="status-alert" role="alert">{detailError}</p>}

              {detailView && (
                <>
                  {(detailView.omissionItems.length > 0 || detailView.uncertainties.length > 0) && (
                    <div className="status-caveats" aria-label="Change omissions and uncertainties">
                      <h3>Change omissions &amp; uncertainties</h3>
                      <ul>
                        {detailView.omissionItems.map(item => (
                          <li key={item.key}>{item.label}: <strong>{item.count}</strong></li>
                        ))}
                        {detailView.uncertainties.map(note => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="status-detail-block">
                    <h3>Cross-worktree Git integration</h3>
                    {detailView.worktrees.length === 0 ? (
                      <p className="status-note">
                        No discrepant worktrees listed for this change
                        {detailView.omittedWorktrees.unchangedOrMatched > 0
                          ? ` (${detailView.omittedWorktrees.unchangedOrMatched} matched/unchanged worktree(s) omitted; enable 'Include matched & verified' to inspect them).`
                          : "."}
                      </p>
                    ) : (
                      <ul className="status-worktree-list">
                        {detailView.worktrees.map(wt => (
                          <li key={wt.worktreePath} className="status-worktree-item">
                            <div className="status-worktree-head">
                              <strong>{displayBranch(wt.branch, wt.detached)}</strong>
                              <code title={wt.sourceCommit ?? ""}>{shortSha(wt.sourceCommit)}</code>
                              <span>{wt.gitAncestry}</span>
                              <span>{wt.syncState}</span>
                              <span>content: {wt.contentEquivalence}</span>
                            </div>
                            <small className="status-path">{wt.worktreePath}</small>
                            <p>
                              Committed tasks: {wt.committed.tasks.checked}/{wt.committed.tasks.total} (
                              {wt.committed.tasks.status}) · Planning: {wt.committed.planning.status}
                              {wt.mergeBase ? ` · merge-base ${shortSha(wt.mergeBase)}` : ""}
                              {wt.mergeBaseAmbiguous ? " (ambiguous merge-base)" : ""}
                            </p>
                            {wt.committed.differingTasks.length > 0 && (
                              <p>
                                Differing tasks:{" "}
                                {wt.committed.differingTasks.map(diff => (
                                  <code key={diff.task_id} className="status-chip">
                                    {diff.task_id}: source={diff.sourceDone === null ? "absent" : diff.sourceDone ? "checked" : "open"} vs target={diff.targetDone === null ? "absent" : diff.targetDone ? "checked" : "open"}
                                  </code>
                                ))}
                                {wt.committed.omittedDifferingTasks > 0
                                  ? ` (+${wt.committed.omittedDifferingTasks} omitted)`
                                  : ""}
                              </p>
                            )}
                            {wt.committed.taskComparisonNote && <small>{wt.committed.taskComparisonNote}</small>}
                            {(wt.localUncommitted.changeDirty || wt.localUncommitted.dirtyOutsideChange) && (
                              <div className="status-dirty-box">
                                <strong>Local uncommitted changes:</strong>{" "}
                                {wt.localUncommitted.changeDirty ? "OpenSpec change files modified" : "No uncommitted edits in this change"}
                                {wt.localUncommitted.dirtyOutsideChange ? " · Other files dirty outside this change" : ""}
                                {wt.localUncommitted.changedFiles.length > 0 && (
                                  <ul>
                                    {wt.localUncommitted.changedFiles.map(file => (
                                      <li key={`${file.status}:${file.path}`}>
                                        <code>{file.status}</code> {file.path}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                                {wt.localUncommitted.omittedChangedFiles > 0 && (
                                  <small>+{wt.localUncommitted.omittedChangedFiles} additional dirty change file(s) omitted</small>
                                )}
                                {wt.localUncommitted.differingTaskIdsVsTarget.length > 0 && (
                                  <small>
                                    Uncommitted task diffs vs target: <code>{wt.localUncommitted.differingTaskIdsVsTarget.join(", ")}</code>
                                  </small>
                                )}
                              </div>
                            )}
                            {wt.notes.length > 0 && (
                              <ul className="status-notes-list">
                                {wt.notes.map(note => <li key={note}>{note}</li>)}
                              </ul>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {detailView.targetVerification && (
                    <div className="status-detail-block">
                      <h3>
                        Target-commit verification{" "}
                        {detailView.taskIdFilter ? `(task ${detailView.taskIdFilter})` : "(change-level)"}
                      </h3>
                      <p>
                        <strong>Target status:</strong> <code>{detailView.targetVerification.targetStatus}</code> ·{" "}
                        <strong>Full acceptance met:</strong>{" "}
                        <code>{detailView.targetVerification.fullAcceptanceMet ? "yes" : "no"}</code>
                        {detailView.taskIdFilter !== null && (
                          <>
                            {" "}· <strong>Target checklist:</strong>{" "}
                            {detailView.taskFoundInTarget === true
                              ? detailView.taskCheckedInTarget
                                ? "checked on target"
                                : "open on target"
                              : detailView.taskFoundInTarget === false
                                ? "not found in target tasks.md"
                                : "unknown"}
                          </>
                        )}
                      </p>
                      <p className="status-note">{detailView.targetVerification.basis}</p>
                      <small className="status-note">{detailView.targetVerification.authority}</small>

                      {detailView.targetVerification.latestTargetAssessment ? (
                        <div className="status-assessment-card">
                          <strong>Latest exact target-commit assessment</strong>
                          <p>
                            Outcome: <code>{detailView.targetVerification.latestTargetAssessment.outcome}</code> · Scope:{" "}
                            <code>{detailView.targetVerification.latestTargetAssessment.scope}</code>
                            {detailView.targetVerification.latestTargetAssessment.scopeNote
                              ? ` (${detailView.targetVerification.latestTargetAssessment.scopeNote})`
                              : ""}
                            {" "}· Assessed at {detailView.targetVerification.latestTargetAssessment.assessedAt}
                          </p>
                          <p>{detailView.targetVerification.latestTargetAssessment.summary}</p>
                          {detailView.targetVerification.latestTargetAssessment.evidencePaths.length > 0 && (
                            <small>
                              Evidence paths:{" "}
                              <code>{detailView.targetVerification.latestTargetAssessment.evidencePaths.join(", ")}</code>
                            </small>
                          )}
                          {detailView.targetVerification.latestTargetAssessment.notes && (
                            <small>Notes: {detailView.targetVerification.latestTargetAssessment.notes}</small>
                          )}
                        </div>
                      ) : (
                        <p className="status-note">No exact target-commit assessment recorded for this scope.</p>
                      )}

                      {detailView.targetVerification.targetTaskAssessments.length > 0 && (
                        <div className="status-subblock">
                          <h4>Task-scoped assessments on target.commit</h4>
                          <ul>
                            {detailView.targetVerification.targetTaskAssessments.map(item => (
                              <li key={item.id}>
                                Task <code>{item.task_id}</code>: <code>{item.outcome}</code> ({item.scope}
                                {item.scopeNote ? ` · ${item.scopeNote}` : ""}) — {item.summary}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="status-subblock status-other-commits">
                        <h4>Other-commit assessments (never verify target.commit)</h4>
                        {detailView.otherCommitAssessments.length === 0 ? (
                          <p className="status-note">No assessments recorded on other commits.</p>
                        ) : (
                          <ul>
                            {detailView.otherCommitAssessments.map(item => (
                              <li key={item.id} className="status-assessment-card">
                                <p>
                                  Commit <code title={item.targetCommit}>{shortSha(item.targetCommit)}</code> (
                                  {item.gitAncestry}
                                  {item.mergeBaseAmbiguous ? ", ambiguous merge-base" : ""})
                                  {item.task_id ? <> · Task <code>{item.task_id}</code></> : " · Change-level"} ·{" "}
                                  <code>{item.outcome}</code> ({item.scope}
                                  {item.scopeNote ? ` · ${item.scopeNote}` : ""}) ·{" "}
                                  {item.contentDigestMatchesTarget
                                    ? "OpenSpec bytes match target"
                                    : "OpenSpec bytes differ from target"}
                                </p>
                                <p>{item.summary}</p>
                                {item.evidencePaths.length > 0 && (
                                  <small>Evidence on that commit: <code>{item.evidencePaths.join(", ")}</code></small>
                                )}
                                <p className="status-caveat-text">{item.caveat}</p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      {detailView.candidateEvidence && (
                        <div className="status-subblock">
                          <h4>Candidate evidence hints in target.commit (unassessed)</h4>
                          <p className="status-note">{detailView.candidateEvidence.note}</p>
                          {detailView.candidateEvidence.files.length === 0 ? (
                            <p className="status-note">No candidate evidence filenames detected in target.commit.</p>
                          ) : (
                            <ul>
                              {detailView.candidateEvidence.files.map(file => (
                                <li key={file}><code>{file}</code></li>
                              ))}
                            </ul>
                          )}
                          {detailView.candidateEvidence.omitted > 0 && (
                            <small>+{detailView.candidateEvidence.omitted} additional candidate file(s) omitted</small>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <details
                    key={`${selectedChangeId}:${detailView.targetCommit}`}
                    className="record-verification-form"
                  >
                    <summary>Record target verification (explicit caller assessment)</summary>
                    <p className="status-notice-box">{RECORD_VERIFICATION_NOTICE}</p>

                    {!detailView.canRecordVerification ? (
                      <p className="status-note">
                        This change is absent or lacks a valid OpenSpec content digest in pinned{" "}
                        <code>{detailView.targetShortCommit}</code>. Commit the change to the target ref before
                        recording a target-commit assessment.
                      </p>
                    ) : (
                      <form onSubmit={event => void handleRecordVerification(event)}>
                        <p className="status-note">
                          Pinned target commit: <code title={detailView.targetCommit}>{detailView.targetCommit}</code>{" "}
                          · Change: <code>{detailView.change_id}</code>
                        </p>

                        <div className="status-form-row">
                          <label>
                            Outcome
                            <select
                              value={recordOutcome}
                              disabled={recordBusy}
                              onChange={event => setRecordOutcome(event.target.value as VerificationOutcome)}
                            >
                              <option value="verified">verified</option>
                              <option value="failed">failed</option>
                              <option value="inconclusive">inconclusive</option>
                            </select>
                          </label>

                          <label>
                            Scope
                            <select
                              value={recordScope}
                              disabled={recordBusy}
                              onChange={event => setRecordScope(event.target.value as VerificationScope)}
                            >
                              <option value="full">full</option>
                              <option value="partial">partial (never establishes full acceptance)</option>
                            </select>
                          </label>

                          <label>
                            Optional scope note
                            <input
                              value={recordScopeNote}
                              maxLength={200}
                              disabled={recordBusy}
                              placeholder="e.g. reduced_load"
                              onChange={event => setRecordScopeNote(event.target.value)}
                            />
                          </label>

                          <label>
                            Optional task_id
                            <input
                              value={recordTaskId}
                              maxLength={64}
                              disabled={recordBusy}
                              placeholder="Blank for change-level, or e.g. 3.2"
                              onChange={event => setRecordTaskId(event.target.value)}
                            />
                          </label>
                        </div>

                        <label>
                          Verification summary (required)
                          <textarea
                            value={recordSummary}
                            maxLength={10_000}
                            disabled={recordBusy}
                            placeholder="Summarize the checks you actually ran against this pinned commit, observed results, and remaining limits."
                            onChange={event => setRecordSummary(event.target.value)}
                          />
                        </label>

                        {detailView.candidateEvidence && detailView.candidateEvidence.files.length > 0 && (
                          <fieldset className="status-evidence-picker">
                            <legend>Target-commit candidate evidence files (select after inspecting)</legend>
                            {detailView.candidateEvidence.files.map(file => (
                              <label key={file} className="status-checkbox-row">
                                <input
                                  type="checkbox"
                                  disabled={recordBusy}
                                  checked={recordSelectedEvidence.includes(file)}
                                  onChange={event =>
                                    setRecordSelectedEvidence(previous =>
                                      event.target.checked
                                        ? [...previous, file]
                                        : previous.filter(item => item !== file),
                                    )
                                  }
                                />
                                <code>{file}</code>
                              </label>
                            ))}
                          </fieldset>
                        )}

                        <label>
                          Additional evidence path(s) in target.commit (relative to openspec/changes/{detailView.change_id}/, comma or newline separated)
                          <input
                            value={recordAdditionalEvidence}
                            disabled={recordBusy}
                            placeholder="e.g. verification.md, test-results.log"
                            onChange={event => setRecordAdditionalEvidence(event.target.value)}
                          />
                        </label>
                        <small className="status-note">
                          Every evidence path is validated as a regular non-symlink file in{" "}
                          <code>{detailView.targetShortCommit}</code>. At least one path is required when outcome is{" "}
                          <code>verified</code>.
                        </small>

                        <label>
                          Optional notes or caveats
                          <textarea
                            value={recordNotes}
                            maxLength={4_000}
                            disabled={recordBusy}
                            placeholder="Optional caveats, environment notes, or follow-up items."
                            onChange={event => setRecordNotes(event.target.value)}
                          />
                        </label>

                        {recordErrors.length > 0 && (
                          <ul className="status-alert" role="alert">
                            {recordErrors.map(err => <li key={err}>{err}</li>)}
                          </ul>
                        )}

                        {recordReceipt && (
                          <div className="status-receipt" role="status">
                            <p>
                              Recorded assessment <code>{recordReceipt.assessment.id}</code> on{" "}
                              <code>{shortSha(recordReceipt.target.commit)}</code> · Effective status:{" "}
                              <code>{recordReceipt.effectiveTargetStatus}</code> · Full acceptance:{" "}
                              <code>{recordReceipt.fullAcceptanceMet ? "yes" : "no"}</code>.
                            </p>
                            {recordReceipt.uncertainties.length > 0 && (
                              <ul>
                                {recordReceipt.uncertainties.map(item => <li key={item}>{item}</li>)}
                              </ul>
                            )}
                          </div>
                        )}

                        <button type="submit" disabled={recordBusy || detailBusy || projectBusy}>
                          {recordBusy ? "Recording…" : "Record target verification"}
                        </button>
                      </form>
                    )}
                  </details>
                </>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
