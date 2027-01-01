import type { SalesyncTables } from '../stacks/dynamodb-stack';

export type TableKey = keyof SalesyncTables;
/** Folders in the files bucket: uploaded attachments, CSV imports, and synced email bodies. */
export type FilesPrefix = 'files/' | 'imports/' | 'mail/';
export type CognitoAction = 'AdminCreateUser' | 'AdminDeleteUser' | 'AdminDisableUser' | 'AdminEnableUser' | 'AdminGetUser';

/**
 * Exactly what one Lambda may touch. Nothing is granted unless it is listed here.
 * The lists come from tracing each handler's code (its imports, the repositories it calls, and the parent records
 * whose counters it updates), so a table appears here only if that Lambda's code can reach it.
 * When a handler starts using another table, add it here, or that call fails with AccessDeniedException.
 */
export interface Access {
  /** Tables it reads and writes (indexes included). */
  readonly write?: readonly TableKey[];
  /** Tables it only reads (indexes included). */
  readonly read?: readonly TableKey[];
  /** Files bucket access, per folder. */
  readonly files?: Partial<Record<FilesPrefix, readonly ('get' | 'put' | 'delete')[]>>;
  /** The key that encrypts stored mailbox, calendar and project credentials. */
  readonly kms?: 'decrypt' | 'encrypt-decrypt';
  /** The Google and Microsoft OAuth client secrets. */
  readonly oauth?: boolean;
  /** Put messages on the outgoing-mail queue. */
  readonly sendQueue?: boolean;
  readonly cognito?: readonly CognitoAction[];
}

export interface ModuleSpec {
  readonly prefixes: readonly string[];
  readonly memory?: number;
  readonly timeoutSeconds?: number;
  readonly access: Access;
}

export const MODULES = {
  users: {
    prefixes: ['me', 'users', 'roles'],
    access: { write: ['users', 'settings'], read: ['tenants'], cognito: ['AdminCreateUser', 'AdminDeleteUser', 'AdminDisableUser', 'AdminEnableUser', 'AdminGetUser'] },
  },
  contacts: {
    prefixes: ['contacts', 'organizations', 'imports', 'search'],
    // Deleting or merging a contact moves or removes its deals, activities, notes, files and email threads.
    access: {
      write: ['contacts', 'organizations', 'leads', 'deals', 'activities', 'notes', 'files', 'emailThreads', 'imports', 'events', 'relationships'],
      read: ['settings', 'users'],
      files: { 'imports/': ['put'] },
    },
  },
  leads: {
    prefixes: ['leads'],
    // Converting a lead creates a deal and updates the contact's and organization's open-deal counts.
    access: { write: ['leads', 'deals', 'contacts', 'organizations', 'events', 'relationships'], read: ['pipelines', 'settings', 'users'] },
  },
  deals: {
    prefixes: ['deals', 'pipelines'],
    access: { write: ['deals', 'pipelines', 'contacts', 'organizations', 'events', 'relationships'], read: ['leads', 'settings', 'users'] },
  },
  activities: {
    prefixes: ['activities'],
    // Updates the activity counts on its contact, organization, lead or deal, and pushes meetings to a connected calendar.
    access: {
      write: ['activities', 'contacts', 'organizations', 'leads', 'deals', 'calendarAccounts', 'events', 'relationships'],
      read: ['settings', 'users'], kms: 'decrypt', oauth: true,
    },
  },
  notes: {
    prefixes: ['notes', 'files', 'history'],
    access: {
      write: ['notes', 'files', 'contacts', 'organizations', 'leads', 'deals', 'events', 'relationships'],
      read: ['canvases', 'projects', 'settings'],
      files: { 'files/': ['get', 'put', 'delete'] },
    },
  },
  settings: {
    prefixes: ['labels', 'channels', 'field-options', 'saved-filters', 'view-preferences', 'users-directory'],
    access: { write: ['settings'], read: ['contacts', 'organizations', 'users'] },
  },
  insights: {
    prefixes: ['insights', 'outreach-events'],
    access: { write: ['contacts', 'events'], read: ['pipelines', 'settings', 'stats'] },
  },
  projects: {
    prefixes: ['project-board', 'project-columns', 'projects', 'project-tasks'],
    access: { write: ['projects', 'projectTasks', 'settings', 'events'], read: ['deals', 'users'], kms: 'encrypt-decrypt' },
  },
  canvas: {
    prefixes: ['canvas-folders', 'canvases'],
    access: { write: ['canvases', 'files', 'events'], read: ['settings'] },
  },
  calendar: {
    prefixes: ['integrations', 'calendar', 'scheduling-links'],
    access: {
      write: ['calendarAccounts', 'emailAccounts', 'schedulingLinks', 'activities'], read: ['settings', 'users'],
      kms: 'encrypt-decrypt', oauth: true,
    },
  },
  inbox: {
    prefixes: ['inbox', 'email-templates'],
    access: {
      write: ['emailThreads', 'emailMessages', 'emailDrafts', 'emailTemplates', 'contacts', 'organizations', 'leads', 'deals', 'events', 'relationships'],
      read: ['emailAccounts', 'settings'],
      files: { 'mail/': ['get', 'put'] }, sendQueue: true,
    },
  },
  // Customer companies, for the platform admin only (create a company and invite its first admin).
  tenants: {
    prefixes: ['tenants', 'platform'],
    // Creating a company writes its record, its first admin, and its default roles, channels, field options and pipelines.
    access: { write: ['tenants', 'users', 'settings', 'pipelines'], cognito: ['AdminCreateUser', 'AdminDeleteUser', 'AdminGetUser'] },
  },
  // A new company's example records: made on first open, removed by a company admin. Runs the CRM modules' own code, so it needs what they need.
  'sample-data': {
    prefixes: ['sample-data'], timeoutSeconds: 29,
    access: {
      write: ['contacts', 'organizations', 'leads', 'deals', 'activities', 'notes', 'files', 'projects', 'projectTasks', 'emailThreads', 'imports', 'calendarAccounts', 'settings', 'stats', 'events', 'relationships'],
      read: ['pipelines', 'tenants', 'canvases', 'users'],
      files: { 'files/': ['get', 'put', 'delete'], 'imports/': ['put'] }, kms: 'encrypt-decrypt', oauth: true,
    },
  },
} as const satisfies Record<string, ModuleSpec>;
export type ModuleName = keyof typeof MODULES;
export const MODULE_NAMES = Object.keys(MODULES) as ModuleName[];

export const BACKGROUND = ['aggregator', 'mailSync', 'calendarSync', 'sendMail', 'importWorker', 'canvasCleanup'] as const;
export type BackgroundName = (typeof BACKGROUND)[number];

/** Background jobs. Reading the events table's stream (aggregator) and the send queue (sendMail) is granted by their triggers. */
export const BACKGROUND_ACCESS: Record<BackgroundName, Access> = {
  aggregator: { write: ['stats'] },
  mailSync: {
    write: ['emailAccounts', 'emailThreads', 'emailMessages', 'emailDrafts', 'deals', 'events', 'relationships'], read: ['contacts', 'organizations'],
    files: { 'mail/': ['put'] }, kms: 'decrypt', oauth: true, sendQueue: true,
  },
  calendarSync: { write: ['activities', 'contacts', 'organizations', 'leads', 'deals', 'calendarAccounts', 'events', 'relationships'], read: ['users'], kms: 'decrypt', oauth: true },
  sendMail: {
    write: ['emailDrafts', 'emailThreads', 'emailMessages', 'deals', 'events', 'relationships'], read: ['emailAccounts', 'contacts', 'organizations'],
    files: { 'mail/': ['put'] }, kms: 'decrypt', oauth: true,
  },
  importWorker: { write: ['contacts', 'organizations', 'leads', 'imports', 'events', 'relationships'], read: ['settings', 'users'], files: { 'imports/': ['get'] } },
  canvasCleanup: { write: ['canvases'] },
};

/** Checks every request's token: looks up the signed-in user. */
export const AUTHORIZER_ACCESS: Access = { read: ['users'] };

/** Sets up Salesync's own company on each deploy (see lambdas/src/shared/domain/platform.ts). */
export const PLATFORM_SETUP_ACCESS: Access = { write: ['tenants', 'users', 'settings', 'pipelines'], cognito: ['AdminCreateUser', 'AdminGetUser'] };
