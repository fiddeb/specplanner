import assert from "node:assert/strict";
import test from "node:test";
import { sourceSelection } from "../src/review-selection.js";

test("source selection preserves the selected occurrence and original line endings", () => {
  const source = "# Review 🌍\r\n\r\n**worker** retries\r\nworker retries\r";
  const textarea = source.replace(/\r\n?/g, "\n");
  const selected = "**worker** retries\n";
  const start = textarea.indexOf(selected);
  const range = sourceSelection(source, { start, end: start + selected.length });
  assert.equal(source.slice(range.start, range.end), "**worker** retries\r\n");
  const second = textarea.lastIndexOf("worker retries");
  assert.deepEqual(sourceSelection(source, { start: second, end: second }), {
    start: source.lastIndexOf("worker retries"), end: source.lastIndexOf("worker retries"),
  });
});
