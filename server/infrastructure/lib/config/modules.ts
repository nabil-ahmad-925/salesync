                                                                                                                   
export interface ModuleSpec {
  readonly prefixes: readonly string[];
  readonly memory?: number;
  readonly timeoutSeconds?: number;
  readonly needs: readonly ('events' | 'stats' | 'files' | 'kms' | 'oauth' | 'cognito' | 'queue')[];
}

export const MODULES = {
  users: { prefixes: ['me', 'users', 'roles'], needs: ['cognito'] },
  contacts: { prefixes: ['contacts', 'organizations', 'imports', 'search'], needs: ['files'] },
  leads: { prefixes: ['leads'], needs: [] },
  deals: { prefixes: ['deals', 'pipelines'], needs: [] },
  activities: { prefixes: ['activities'], needs: ['kms'] },
  notes: { prefixes: ['notes', 'files', 'history'], needs: ['files'] },
  settings: { prefixes: ['labels', 'channels', 'field-options', 'saved-filters', 'view-preferences', 'users-directory'], needs: [] },
  insights: { prefixes: ['insights', 'outreach-events'], needs: ['stats'] },
  projects: { prefixes: ['project-board', 'project-columns', 'projects', 'project-tasks'], needs: ['kms'] },
  canvas: { prefixes: ['canvas-folders', 'canvases'], needs: [] },
  calendar: { prefixes: ['integrations', 'calendar', 'scheduling-links'], needs: ['kms', 'oauth'] },
  inbox: { prefixes: ['inbox', 'email-templates'], needs: ['files', 'queue'] },
} as const satisfies Record<string, ModuleSpec>;
export type ModuleName = keyof typeof MODULES;
export const MODULE_NAMES = Object.keys(MODULES) as ModuleName[];

export const BACKGROUND = ['aggregator', 'mailSync', 'calendarSync', 'sendMail', 'importWorker', 'canvasCleanup'] as const;
export type BackgroundName = (typeof BACKGROUND)[number];
