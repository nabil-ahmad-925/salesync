import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, Html, Audit } from './primitives';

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
export const CreateFolderInput = z.object({ name: CanvasFolder.shape.name, parentId: Id.nullable().default(null) });
export const CreateCanvasInput = z.object({ title: Canvas.shape.title, folderId: Id.nullable().default(null), tags: z.array(z.string()).default([]) });
export const UpdateCanvasInput = z.object({
  title: Canvas.shape.title.optional(), folderId: Id.nullable().optional(), tags: z.array(z.string()).optional(),
  isArchived: z.boolean().optional(), viewport: Canvas.shape.viewport.optional(),
});
                                                                                                 
const nodeUpsert = z.object({ id: Id, version: z.number().int().nonnegative().optional() }).passthrough();
export const CanvasChangesInput = z.object({
  upsertNodes: z.array(nodeUpsert).max(200).default([]),
  deleteNodeIds: z.array(Id).max(200).default([]),
  upsertEdges: z.array(z.object({ id: Id }).passthrough()).max(200).default([]),
  deleteEdgeIds: z.array(Id).max(200).default([]),
  viewport: Canvas.shape.viewport.optional(),
});
export type CanvasFolder = z.infer<typeof CanvasFolder>;
export type Canvas = z.infer<typeof Canvas>;
export type CanvasNode = z.infer<typeof CanvasNode>;
export type CanvasEdge = z.infer<typeof CanvasEdge>;
export type StoredCanvasFolder = CanvasFolder & DynamoPrimaryKey;
export type StoredCanvas = Canvas & DynamoPrimaryKey;
export type StoredCanvasNode = CanvasNode & DynamoPrimaryKey;
export type StoredCanvasEdge = CanvasEdge & DynamoPrimaryKey;
