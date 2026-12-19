import { z } from "zod";

export const repositoryInfoSchema = z.object({ configured: z.literal(true), path: z.string().min(1) });

type WorkspaceSelection = { path?: string | null; pendingPath?: string };
type WorkspaceSelectionAction =
  | { type: "automatic"; path: string | null }
  | { type: "personal" }
  | { type: "manual"; path: string }
  | { type: "confirm" }
  | { type: "cancel" };

export function selectWorkspace(selection: WorkspaceSelection, action: WorkspaceSelectionAction): WorkspaceSelection {
  switch (action.type) {
    case "automatic":
      return selection.path === undefined ? { path: action.path } : selection;
    case "personal":
      return selection.path === undefined ? { path: null } : selection;
    case "manual":
      if (selection.path === undefined) return { path: action.path };
      if (selection.path === null) return { path: null, pendingPath: action.path };
      return selection;
    case "confirm":
      return selection.pendingPath ? { path: selection.pendingPath } : selection;
    case "cancel":
      return { path: selection.path };
  }
}
