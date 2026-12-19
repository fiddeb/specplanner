import { FONT_FAMILY, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { sceneSchema, type Scene } from "./board-model.js";

export function restoreBoardElements(scene: Scene) {
  const { elements } = sceneSchema.parse(scene);
  // Earlier proposals could omit typography while supplying valid text.
  const withTextDefaults = elements.map(element => element.type === "text"
    ? { fontFamily: FONT_FAMILY.Helvetica, fontSize: 20, ...element }
    : element);
  return restoreElements(withTextDefaults as ExcalidrawInitialDataState["elements"], null);
}
