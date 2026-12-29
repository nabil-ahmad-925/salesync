import { z } from 'zod';
import { createRepository, type IndexKeys } from './repository';
import { tables } from './client';
import { normalize, pad } from './util';
import { Contact } from '../types/contact';
import { Organization } from '../types/organization';
import { Lead } from '../types/lead';
import { Deal } from '../types/deal';
import { Pipeline, Stage } from '../types/pipeline';
import { Activity } from '../types/activity';
import { SchedulingLink } from '../types/scheduling';
import { Note, NoteComment } from '../types/note';
import { FileRecord } from '../types/file';
import { Label, Channel, FieldOption, SavedFilter, ViewPreference } from '../types/config';
import { EmailAccount, CalendarAccount } from '../types/accounts';
import { EmailThread, EmailDraft, EmailTemplate } from '../types/email';
import { BoardColumn, PortfolioProject, ProjectComment } from '../types/project-board';
import { ProjectTask } from '../types/project-task';
import { Canvas, CanvasFolder, CanvasNode, CanvasEdge } from '../types/canvas';
import { Role } from '../types/role';
import { User } from '../types/user';
import { DuplicateRuleSet } from '../types/duplicate-rules';

const owner = (entity: string, ownerId: string, sort: string) => ({ GSI1PK: `OWNER#${ownerId}#${entity}`, GSI1SK: sort });
const byType = (entity: string, createdAt: string, id: string) => ({ GSI2PK: `TYPE#${entity}`, GSI2SK: `${createdAt}#${id}` });
export const searchKeys = (entity: string, name: string, id: string) => {
  const n = normalize(name);
  return { GSI5PK: `SEARCH#${entity}#${n.slice(0, 2).padEnd(2, '_')}`, GSI5SK: `${n}#${id}` };
};
export const searchPk = (entity: string, q: string) => `SEARCH#${entity}#${normalize(q).slice(0, 2).padEnd(2, '_')}`;

const meta = (prefix: string) => (id: string) => ({ PK: `${prefix}#${id}`, SK: 'META' });
const config = (kind: string) => (id: string) => ({ PK: `CONFIG#${kind}`, SK: id });
const cfgKeys = (kind: string) => (e: { id: string }): IndexKeys => ({ PK: `CONFIG#${kind}`, SK: e.id });

export const contactRepo = createRepository({
  entityType: 'Contact', schema: Contact, metaKey: meta('CONTACT'), table: () => tables.contacts,
  keys: (p) => ({
    PK: `CONTACT#${p.id}`, SK: 'META',
    ...owner('CONTACT', p.ownerId, `${p.updatedAt}#${p.id}`), ...byType('CONTACT', p.createdAt, p.id),
    GSI4PK: `CONTACT#STATUS#${p.statusId ?? 'none'}`, GSI4SK: `${normalize(p.name)}#${p.id}`,
    ...searchKeys('CONTACT', p.name, p.id),
  }),
});
export const orgRepo = createRepository({
  entityType: 'Organization', schema: Organization, metaKey: meta('ORG'), table: () => tables.organizations,
  keys: (o) => ({
    PK: `ORG#${o.id}`, SK: 'META',
    ...owner('ORG', o.ownerId, `${o.updatedAt}#${o.id}`), ...byType('ORG', o.createdAt, o.id),
    ...searchKeys('ORG', o.name, o.id),
  }),
});
export const leadRepo = createRepository({
  entityType: 'Lead', schema: Lead, metaKey: meta('LEAD'), table: () => tables.leads,
  keys: (l) => ({
    PK: `LEAD#${l.id}`, SK: 'META',
    ...owner('LEAD', l.ownerId, `${l.updatedAt}#${l.id}`), ...byType('LEAD', l.createdAt, l.id),
    GSI4PK: `LEAD#ARCHIVED#${l.isArchived ? 1 : 0}`, GSI4SK: `${l.createdAt}#${l.id}`,
    ...searchKeys('LEAD', l.title, l.id),
  }),
});
                                                                                               
export const dealStatePk = (d: { status: string; pipelineId: string; stageId: string }) =>
  d.status === 'open' ? `DEAL#STAGE#${d.pipelineId}#${d.stageId}` : `DEAL#CLOSED#${d.pipelineId}#${d.status}`;
export const dealRepo = createRepository({
  entityType: 'Deal', schema: Deal, metaKey: meta('DEAL'), table: () => tables.deals,
  keys: (d) => ({
    PK: `DEAL#${d.id}`, SK: 'META',
    ...owner('DEAL', d.ownerId, `${d.updatedAt}#${d.id}`), ...byType('DEAL', d.createdAt, d.id),
    GSI4PK: dealStatePk(d), GSI4SK: `${d.stageChangedAt}#${d.id}`,
    ...searchKeys('DEAL', d.title, d.id),
  }),
});
export const pipelineRepo = createRepository({
  entityType: 'Pipeline', schema: Pipeline, metaKey: meta('PIPELINE'), table: () => tables.pipelines,
  keys: (p) => ({ PK: `PIPELINE#${p.id}`, SK: 'META', GSI2PK: 'TYPE#PIPELINE', GSI2SK: `${pad(p.order)}#${p.id}` }),
});
                                                                                                                           
export const stageSk = (s: { order: number; id: string }) => `STAGE#${pad(s.order)}#${s.id}`;
export const StageItem = Stage;
export const activityRepo = createRepository({
  entityType: 'Activity', schema: Activity, metaKey: meta('ACT'), table: () => tables.activities,
  keys: (a) => ({
    PK: `ACT#${a.id}`, SK: 'META',
    ...owner('ACT', a.ownerId, `${a.dueDate}#${a.id}`), ...byType('ACT', a.createdAt, a.id),
    GSI4PK: `ACT#DONE#${a.done ? 1 : 0}`, GSI4SK: `${a.dueDate}#${a.dueTime ?? '00:00'}#${a.id}`,
  }),
});
export const noteRepo = createRepository({ entityType: 'Note', schema: Note, metaKey: meta('NOTE'), table: () => tables.notes, keys: (n) => ({ PK: `NOTE#${n.id}`, SK: 'META' }) });
export const noteCommentRepo = createRepository({
  entityType: 'NoteComment', schema: NoteComment,
  table: () => tables.notes,
  metaKey: (id) => ({ PK: 'NOTE#unknown', SK: `COMMENT#${id}` }),
  keys: (c) => ({ PK: `NOTE#${c.noteId}`, SK: `COMMENT#${c.id}` }),
});
export const fileRepo = createRepository({ entityType: 'FileRecord', schema: FileRecord, metaKey: meta('FILE'), table: () => tables.files, keys: (f) => ({ PK: `FILE#${f.id}`, SK: 'META' }) });

export const labelRepo = createRepository({ entityType: 'Label', schema: Label, metaKey: config('LABEL'), table: () => tables.settings, keys: cfgKeys('LABEL') });
export const channelRepo = createRepository({ entityType: 'Channel', schema: Channel, metaKey: config('CHANNEL'), table: () => tables.settings, keys: cfgKeys('CHANNEL') });
export const fieldOptionRepo = createRepository({ entityType: 'FieldOption', schema: FieldOption, metaKey: config('FIELDOPT'), table: () => tables.settings, keys: cfgKeys('FIELDOPT') });
export const savedFilterRepo = createRepository({ entityType: 'SavedFilter', schema: SavedFilter, metaKey: config('FILTER'), table: () => tables.settings, keys: cfgKeys('FILTER') });
export const roleRepo = createRepository({ entityType: 'Role', schema: Role, metaKey: config('ROLE'), table: () => tables.settings, keys: cfgKeys('ROLE') });
export const duplicateRuleRepo = createRepository({
  entityType: 'DuplicateRuleSet', schema: DuplicateRuleSet, table: () => tables.settings,
  metaKey: (id) => ({ PK: 'CONFIG#DUPLICATE_RULES', SK: id }),
  keys: (rules) => ({ PK: 'CONFIG#DUPLICATE_RULES', SK: rules.id }),
});
export const boardColumnRepo = createRepository({ entityType: 'BoardColumn', schema: BoardColumn, metaKey: config('BOARDCOL'), table: () => tables.settings, keys: cfgKeys('BOARDCOL') });
export const canvasFolderRepo = createRepository({ entityType: 'CanvasFolder', schema: CanvasFolder, metaKey: meta('CANVASFOLDER'), table: () => tables.canvases, keys: (f) => ({ PK: `CANVASFOLDER#${f.id}`, SK: 'META', GSI2PK: 'TYPE#CANVAS_FOLDER', GSI2SK: `${f.rank}#${f.id}` }) });
export const templateRepo = createRepository({ entityType: 'EmailTemplate', schema: EmailTemplate, metaKey: meta('TEMPLATE'), table: () => tables.emailTemplates, keys: (t) => ({ PK: `TEMPLATE#${t.id}`, SK: 'META', ...byType('TEMPLATE', t.createdAt, t.id) }) });

export const userRepo = createRepository({
  entityType: 'User', schema: User, metaKey: meta('USER'), table: () => tables.users,
  keys: (u) => ({ PK: `USER#${u.id}`, SK: 'META', GSI1PK: `USER#${u.id}`, GSI1SK: u.tenantId, GSI2PK: 'TYPE#USER', GSI2SK: `${u.createdAt}#${u.id}` }),
});
export const viewPrefRepo = createRepository({
  entityType: 'ViewPreference', schema: ViewPreference.extend({ id: z.string() }),
  table: () => tables.settings,
  metaKey: (id) => { const [u, k] = id.split('|'); return { PK: `USER#${u}`, SK: `VIEW#${k}` }; },
  keys: (v) => ({ PK: `USER#${v.userId}`, SK: `VIEW#${v.viewKey}` }),
});
export const schedulingRepo = createRepository({
  entityType: 'SchedulingLink', schema: SchedulingLink,
  table: () => tables.schedulingLinks,
  metaKey: meta('SCHED'), keys: (s) => ({ PK: `SCHED#${s.id}`, SK: 'META', GSI1PK: `OWNER#${s.ownerId}#SCHED`, GSI1SK: s.id, GSI2PK: 'TYPE#SCHEDULING_LINK', GSI2SK: s.id }),
});
export const emailAccountRepo = createRepository({
  entityType: 'EmailAccount', schema: EmailAccount, metaKey: meta('EMAILACCOUNT'),
  table: () => tables.emailAccounts,
  keys: (a) => ({ PK: `EMAILACCOUNT#${a.id}`, SK: 'META', GSI1PK: `OWNER#${a.ownerId}#EMAILACCT`, GSI1SK: a.id, GSI2PK: 'TYPE#EMAIL_ACCOUNT', GSI2SK: a.id }),
});
export const calendarAccountRepo = createRepository({
  entityType: 'CalendarAccount', schema: CalendarAccount, metaKey: meta('CALENDARACCOUNT'),
  table: () => tables.calendarAccounts,
  keys: (a) => ({ PK: `CALENDARACCOUNT#${a.id}`, SK: 'META', GSI1PK: `OWNER#${a.ownerId}#CALACCT`, GSI1SK: a.id, GSI2PK: 'TYPE#CALENDAR_ACCOUNT', GSI2SK: a.id }),
});
export const threadRepo = createRepository({
  entityType: 'EmailThread', schema: EmailThread, metaKey: meta('THREAD'),
  table: () => tables.emailThreads,
  keys: (t) => ({
    PK: `THREAD#${t.id}`, SK: 'META', ...owner('THREAD', t.ownerId, `${t.lastMessageAt}#${t.id}`),
    GSI4PK: `THREAD#${t.accountId}#${t.folder}`, GSI4SK: `${t.lastMessageAt}#${t.id}`,
  }),
});
export const draftRepo = createRepository({
  entityType: 'EmailDraft', schema: EmailDraft, metaKey: meta('DRAFT'),
  table: () => tables.emailDrafts,
  keys: (d) => ({ PK: `DRAFT#${d.id}`, SK: 'META', ...owner('DRAFT', d.authorId, `${d.updatedAt}#${d.id}`), ...(d.status === 'queued' && d.scheduledAt ? { GSI2PK: 'DRAFT#SCHEDULED', GSI2SK: `${d.scheduledAt}#${d.id}` } : {}), GSI4PK: `DRAFT#${d.authorId}#${d.status}`, GSI4SK: `${d.updatedAt}#${d.id}` }),
});
/**
 * Project index layout (projects table):
 *  - GSI4  `PROJECT#COL#{columnId}` / `{rank}#{id}`           board column, rank order (active projects only)
 *  - GSI4  `PROJECT#COL#archived` / `{archivedAt}#{id}`        archive listing (newest archived last; query backwards)
 *  - GSI2  `TYPE#PROJECT` / `{createdAt}#{id}`                 active-project list (archived projects have no GSI2 keys)
 *  - GSI5  `SEARCH#PROJECT#{xx}` / `{title}#{id}`              title prefix search
 */
export const ARCHIVED_PK = 'PROJECT#COL#archived';
export const projectColumnPk = (columnId: string) => `PROJECT#COL#${columnId}`;
export const projectRepo = createRepository({
  entityType: 'PortfolioProject', schema: PortfolioProject, metaKey: meta('PROJECT'),
  table: () => tables.projects,
  keys: (p) => ({
    PK: `PROJECT#${p.id}`, SK: 'META',
    ...(p.isArchived
      ? { GSI4PK: ARCHIVED_PK, GSI4SK: `${p.archivedAt ?? p.updatedAt}#${p.id}` }
      : { GSI4PK: projectColumnPk(p.columnId), GSI4SK: `${p.rank}#${p.id}`, ...byType('PROJECT', p.createdAt, p.id) }),
    ...searchKeys('PROJECT', p.title, p.id),
  }),
});
export const projectCommentRepo = createRepository({
  entityType: 'ProjectComment', schema: ProjectComment, metaKey: (id) => ({ PK: 'PROJECT#unknown', SK: `COMMENT#${id}` }),
  table: () => tables.projects,
  keys: (c) => ({ PK: `PROJECT#${c.projectId}`, SK: `COMMENT#${c.id}` }),
});
export const canvasRepo = createRepository({
  entityType: 'Canvas', schema: Canvas, metaKey: meta('CANVAS'),
  table: () => tables.canvases,
  keys: (c) => ({ PK: `CANVAS#${c.id}`, SK: 'META', ...byType('CANVAS', c.createdAt, c.id), GSI4PK: `CANVAS#FOLDER#${c.isArchived ? 'archived' : (c.folderId ?? 'root')}`, GSI4SK: `${c.title.toLowerCase()}#${c.id}`, ...searchKeys('CANVAS', c.title, c.id) }),
});
export const canvasNodeRepo = createRepository({
  entityType: 'CanvasNode', schema: CanvasNode as unknown as z.ZodType<z.infer<typeof CanvasNode>>,
  table: () => tables.canvases,
  metaKey: (id) => ({ PK: 'CANVAS#unknown', SK: `NODE#${id}` }), keys: (n) => ({ PK: `CANVAS#${n.canvasId}`, SK: `NODE#${n.id}` }),
});
export const canvasEdgeRepo = createRepository({
  entityType: 'CanvasEdge', schema: CanvasEdge, metaKey: (id) => ({ PK: 'CANVAS#unknown', SK: `EDGE#${id}` }), keys: (e) => ({ PK: `CANVAS#${e.canvasId}`, SK: `EDGE#${e.id}` }),
  table: () => tables.canvases,
});

/**
 * Project task index layout (project-tasks table). `d` is the done flag (0/1) and `due` is the due date or the
 * `9999-99-99` sentinel so undated tasks sort last. Sort keys are `{due}#{id}`, which gives date-window range queries.
 *  - GSI2  `PTASK#DONE#{d}` / `{due}#{id}`                                tenant-wide task list
 *  - GSI4  `PTASK#PROJECT#{projectId}#DONE#{d}` / `{due}#{id}`            tasks of one project
 *  - GSI1  `PTASK#ASSIGNEE#{userId}#DONE#{d}` / `{due}#{id}`              one link item per assignee (SK `ASSIGNEE#{userId}` under the task's PK)
 */
export const NO_DUE_DATE = '9999-99-99';
export const taskSortKey = (t: { dueDate: string | null; id: string }) => `${t.dueDate ?? NO_DUE_DATE}#${t.id}`;
export const taskIndexPk = {
  all: (done: boolean) => `PTASK#DONE#${done ? 1 : 0}`,
  project: (projectId: string, done: boolean) => `PTASK#PROJECT#${projectId}#DONE#${done ? 1 : 0}`,
  assignee: (userId: string, done: boolean) => `PTASK#ASSIGNEE#${userId}#DONE#${done ? 1 : 0}`,
};
export const projectTaskRepo = createRepository({
  entityType: 'ProjectTask', schema: ProjectTask, metaKey: meta('PTASK'),
  table: () => tables.projectTasks,
  keys: (t) => ({
    PK: `PTASK#${t.id}`, SK: 'META',
    GSI2PK: taskIndexPk.all(t.done), GSI2SK: taskSortKey(t),
    GSI4PK: taskIndexPk.project(t.projectId, t.done), GSI4SK: taskSortKey(t),
  }),
});
