import { z } from "zod";

const storedSceneSchema = z.object({
  elements: z.array(z.object({
    id: z.string().min(1).max(200),
    type: z.enum(["rectangle", "diamond", "ellipse", "text", "line", "arrow", "freedraw", "frame"]),
    x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite(), height: z.number().finite(),
  }).passthrough()).max(2000),
}).refine(value => new Set(value.elements.map(element => element.id)).size === value.elements.length, "Element IDs must be unique.").refine(value => JSON.stringify(value).length <= 2_000_000, "The board exceeds the 2 MB limit.");

const coordinate = z.number().finite();
const point = z.tuple([coordinate, coordinate]);
const binding = z.object({ elementId: z.string(), focus: coordinate.optional(), gap: coordinate, fixedPoint: point.nullish() });
const arrowhead = z.enum(["arrow", "bar", "dot", "circle", "circle_outline", "triangle", "triangle_outline", "diamond", "diamond_outline", "crowfoot_one", "crowfoot_many", "crowfoot_one_or_many"]);
const commonFields = z.object({
  strokeColor: z.string().optional(), backgroundColor: z.string().optional(),
  fillStyle: z.enum(["hachure", "cross-hatch", "solid", "zigzag"]).optional(),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  roundness: z.object({ type: z.literal([1, 2, 3]), value: coordinate.optional() }).nullish(),
  strokeWidth: coordinate.optional(), roughness: coordinate.optional(), opacity: coordinate.optional(),
  angle: coordinate.optional(), seed: z.number().int().optional(), updated: coordinate.optional(),
  version: z.number().int().nonnegative().optional(), versionNonce: z.number().int().optional(),
  index: z.string().nullish(), groupIds: z.array(z.string()).optional(), frameId: z.string().nullish(),
  boundElements: z.array(z.object({ id: z.string(), type: z.enum(["arrow", "text"]) })).nullish(),
  boundElementIds: z.array(z.string()).nullish(),
  link: z.string().nullish(), locked: z.boolean().optional(), isDeleted: z.boolean().optional(),
});
const lineFields = z.object({
  points: z.array(point), lastCommittedPoint: point.nullish(),
  startBinding: binding.nullish(), endBinding: binding.nullish(),
  startArrowhead: arrowhead.nullish(), endArrowhead: arrowhead.nullish(),
});
type ElementType = z.infer<typeof storedSceneSchema>["elements"][number]["type"];
const fieldsByType: Partial<Record<ElementType, z.ZodType>> = {
  text: z.object({
    text: z.string(), originalText: z.string().optional(), font: z.string().optional(),
    fontSize: coordinate.positive().optional(), fontFamily: z.number().int().positive().optional(),
    lineHeight: coordinate.positive().optional(), containerId: z.string().nullish(),
    textAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(["top", "middle", "bottom"]).optional(), autoResize: z.boolean().optional(),
  }),
  line: lineFields,
  arrow: lineFields.extend({
    elbowed: z.boolean().optional(), startIsSpecial: z.boolean().nullish(), endIsSpecial: z.boolean().nullish(),
    fixedSegments: z.array(z.object({ start: point, end: point, index: z.number().int().nonnegative() })).nullish(),
  }),
  freedraw: z.object({ points: z.array(point), pressures: z.array(coordinate), simulatePressure: z.boolean().optional(), lastCommittedPoint: point.nullish() }),
  frame: z.object({ name: z.string().nullish() }),
};

export const sceneSchema = storedSceneSchema.superRefine(({ elements }, context) => {
  for (const [index, element] of elements.entries()) {
    for (const schema of [commonFields, fieldsByType[element.type]]) {
      const result = schema?.safeParse(element);
      if (result && !result.success) {
        for (const issue of result.error.issues) {
          context.addIssue({ code: "custom", path: ["elements", index, ...issue.path], message: issue.message });
        }
      }
    }
  }
});

export const boardSchema = z.object({ revision: z.number().int().nonnegative(), scene: storedSceneSchema });
export type Scene = z.infer<typeof sceneSchema>;
export type Board = z.infer<typeof boardSchema>;
export const emptyBoard = (): Board => ({ revision: 0, scene: { elements: [] } });

export const storedProposalSchema = z.object({
  id: z.string().uuid(), baseRevision: z.number().int().nonnegative(),
  summary: z.string().min(1).max(4000), scene: storedSceneSchema,
});
export const proposalSchema = storedProposalSchema.extend({ scene: sceneSchema });
export type BoardProposal = z.infer<typeof proposalSchema>;
export const proposalSummarySchema = proposalSchema.omit({ scene: true }).extend({ elementCount: z.number().int().nonnegative() });
export type ProposalSummary = z.infer<typeof proposalSummarySchema>;
export function proposalSummary({ id, baseRevision, summary, scene }: BoardProposal): ProposalSummary {
  return { id, baseRevision, summary, elementCount: scene.elements.length };
}
