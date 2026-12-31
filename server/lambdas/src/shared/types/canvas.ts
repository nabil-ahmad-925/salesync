import { z } from 'zod';
import { Id, Html, Audit, isSafeLink } from './primitives';

export const CanvasFolder = z.object({ id: Id, parentId: Id.nullable(), name: z.string().min(1).max(120), rank: z.string() }).merge(Audit);
export const Canvas = z.object({
  id: Id, folderId: Id.nullable(), title: z.string().min(1).max(200), tags: z.array(z.string()), isArchived: z.boolean(),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }),
}).merge(Audit);
const nodeBase = {
  id: Id, canvasId: Id, x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
  zIndex: z.number().int(), color: z.string().nullable(), version: z.number().int().nonnegative(),
};
export const CanvasNode = z.discriminatedUnion('type', [
  z.object({ ...nodeBase, type: z.literal('text'), markdown: Html }),
  z.object({ ...nodeBase, type: z.literal('file'), fileId: Id }),
  z.object({ ...nodeBase, type: z.literal('link'), url: z.string().url() }),
  z.object({ ...nodeBase, type: z.literal('folder'), targetFolderId: Id }),
  z.object({ ...nodeBase, type: z.literal('canvas'), targetCanvasId: Id }),
]);
const Side = z.enum(['top', 'right', 'bottom', 'left']);
export const CanvasEdge = z.object({
  id: Id, canvasId: Id, fromNodeId: Id, toNodeId: Id, label: z.string().max(200).nullable(),
  fromSide: Side.nullable(), toSide: Side.nullable(),
});
// Rules for what a client SENDS. The stored schemas above stay lenient so that older records still read back.
// Numbers are bounded because huge values overflow DynamoDB's number type (a 500).
const FolderName = z.string().trim().min(1).max(120);
const Title = z.string().trim().min(1).max(200);
const Tags = z.array(z.string().trim().min(1).max(40)).max(20);
const Coordinate = z.number().min(-1e7).max(1e7);
const Size = z.number().positive().max(1e5);
const Viewport = z.object({ x: Coordinate, y: Coordinate, zoom: z.number().positive().max(100) });
// Checks only the fields a change actually sends; the merged node is then validated against CanvasNode.
export const CanvasNodeFieldsInput = z.object({
  x: Coordinate, y: Coordinate, width: Size, height: Size, zIndex: z.number().int().min(-1e9).max(1e9), color: z.string().max(32).nullable(),
  url: z.string().max(2000).refine(isSafeLink, 'Links must be web addresses'),
}).partial().passthrough();
export const CreateFolderInput = z.object({ name: FolderName, parentId: Id.nullable().default(null) });

export const UpdateFolderInput = z.object({ name: FolderName.optional(), parentId: Id.nullable().optional() });
export const CreateCanvasInput =z.object({ title: Title, folderId: Id.nullable().default(null), tags: Tags.default([]) });
export const UpdateCanvasInput = z.object({
  title: Title.optional(), folderId: Id.nullable().optional(), tags: Tags.optional(),
  isArchived: z.boolean().optional(), viewport: Viewport.optional(),
});

const nodeUpsert = z.object({ id: Id, version: z.number().int().nonnegative().optional() }).passthrough();
export const CanvasChangesInput = z.object({
  upsertNodes: z.array(nodeUpsert).max(200).default([]),
  deleteNodeIds: z.array(Id).max(200).default([]),
  upsertEdges: z.array(z.object({ id: Id }).passthrough()).max(200).default([]),
  deleteEdgeIds: z.array(Id).max(200).default([]),
  viewport: Viewport.optional(),
});
export type CanvasFolder = z.infer<typeof CanvasFolder>;
export type Canvas = z.infer<typeof Canvas>;
export type CanvasNode = z.infer<typeof CanvasNode>;
export type CanvasEdge = z.infer<typeof CanvasEdge>;
