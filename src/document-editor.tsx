import { fullText } from "./panel-reading.js";
import { MarkdownDocument } from "./markdown-document.js";
import { useEffect, useState, useRef } from "react";
import type { ReviewComment } from "./document-store.js";
import { sourceSelection, type ReviewRange } from "./review-selection.js";
type Document = { path: string; content: string; revision: string; identity: string; comments: ReviewComment[]; warning?: string };
type CommentTarget = ReviewRange & { revision: string; expectedIdentity: string; quote: string };
const wholeDocument = { start: 0, end: 0 };
type Call = (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
export function DocumentEditor({ id, path, call, onDirty, locked = false }: { id: string; path: string; call: Call; onDirty: (path: string, dirty: boolean) => void; locked?: boolean }) {
  const reviewRef = useRef<HTMLDetailsElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  function openReview() {
    if (reviewRef.current) reviewRef.current.open = true;
    commentRef.current?.focus();
    reviewRef.current?.scrollIntoView({ block: "nearest" });
  }
  const [editing, setEditing] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [document, setDocument] = useState<Document>();
  const [draft, setDraft] = useState("");
  const [comment, setComment] = useState<{ text: string; target: CommentTarget }>();
  const [selection, setSelection] = useState(wholeDocument);
  const [working, setBusy] = useState(false);
  const busy = working || locked;
  const [error, setError] = useState("");
  const dirty = !!document && draft !== document.content;
  const target = comment?.target ?? (document && {
    ...selection, revision: document.revision, expectedIdentity: document.identity,
    quote: dirty ? "" : document.content.slice(selection.start, selection.end),
  });
  const targetReplaced = !!(target && document && target.expectedIdentity !== document.identity);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || comment) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, comment]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : "Operation failed."); } finally { setBusy(false); }
  }
  async function load() {
    const next = await fullText(call, "read_document", { id, path }) as unknown as Document;
    setDocument(next); setDraft(next.content); setSelection(wholeDocument);
  }
  useEffect(() => { void run(load); }, [id, path]);
  // A pending comment also prevents the parent from replacing this editor.
  useEffect(() => { onDirty(path, dirty || !!comment); }, [dirty, comment, path]);
  return <article className="document-editor" aria-label={path}><header className="document-heading"><h2>{path}</h2><div className="document-mode"><button disabled={busy} aria-pressed={!editing} onClick={() => { setEditing(false); setSelection(wholeDocument); }}>Read</button><button disabled={busy} aria-pressed={editing} onClick={() => setEditing(true)}>Edit / select text</button></div></header>
    {document && <>
      <div className="review-shortcuts"><button disabled={busy || dirty} onClick={openReview}>{comment ? "Continue comment" : target?.quote ? "Comment on selection" : "Add document comment"}</button><button onClick={openReview}>View comments ({document.comments.length})</button></div>
      {!editing && <p className="selection-hint">Use Edit / select text to comment on a passage.</p>}
      {!editing ? <MarkdownDocument content={draft} /> : <label className="source-editor">Document text<textarea aria-label={`Edit ${path}`} value={draft} disabled={busy} spellCheck={false}
        onChange={event => { setDraft(event.target.value); setSelection(wholeDocument); }}
        onSelect={event => setSelection(sourceSelection(draft, { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd }))} /></label>}
      <div className="document-actions"><button disabled={busy || !dirty} onClick={() => void run(async () => {
        setConfirmReload(false);
        const next = (await call("save_document", { id, path, expectedRevision: document.revision, expectedIdentity: document.identity, content: draft })).result as Document;
        setDocument(next); setDraft(next.content); setSelection(wholeDocument);
      })}>Save document</button><button disabled={busy} onClick={() => { if (dirty) setConfirmReload(true); else void run(load); }}>Reload saved</button><span role="status">{dirty ? "Unsaved changes" : "Saved"}</span></div>
      {document.warning && <p role="alert">{document.warning}</p>}
      {confirmReload && <div role="group" aria-label="Discard edits"><p>Discard your unsaved document edits?</p><button disabled={busy} onClick={() => { setConfirmReload(false); void run(load); }}>Discard and reload</button><button onClick={() => setConfirmReload(false)}>Keep editing</button></div>}
      <details ref={reviewRef} className="document-review"><summary>Comments ({document.comments.length})</summary>
      {target && <form onSubmit={event => {
        event.preventDefault();
        if (busy || dirty || targetReplaced || !comment?.text.trim()) return;
        const { revision, expectedIdentity, start, end } = comment.target;
        void run(async () => {
          const added = (await call("add_comment", { id, path, revision, expectedIdentity, start, end, text: comment.text })).result as ReviewComment;
          setDocument({ ...document, comments: [...document.comments, added] }); setComment(undefined);
        });
      }}>
        <label>Review comment<textarea ref={commentRef} aria-label={`Comment on ${path}`} value={comment?.text ?? ""} disabled={busy || dirty} maxLength={10000}
          onChange={event => {
            const text = event.currentTarget.value;
            setComment(previous => text ? { text, target: previous?.target ?? target } : undefined);
          }} /></label>
        <p>{target.quote ? "Commenting on selected text." : "Commenting on the whole document."}{target.revision !== document.revision && " Earlier saved version."}</p>
        {target.quote && <blockquote>{target.quote}</blockquote>}
        {dirty && <p>Save your edits before commenting.</p>}
        {targetReplaced && <p role="alert">This draft belongs to a replaced change. Copy its text before discarding it.</p>}
        <button disabled={busy || dirty || targetReplaced || !comment?.text.trim()}>Add comment</button>
        {comment && <button type="button" disabled={busy} onClick={() => setComment(undefined)}>Discard comment</button>}
      </form>}
      <ul className="review-comments">{document.comments.map(item => <li key={item.id}>
        <small>{item.revision === document.revision ? "Current version" : "Earlier version"} · {new Date(item.createdAt).toLocaleString()}</small>
        {item.quote && <blockquote>{item.quote}</blockquote>}<p>{item.text}</p>
      </li>)}</ul></details>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>;
}
