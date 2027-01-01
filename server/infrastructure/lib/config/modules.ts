import type { SalesyncTables } from '../stacks/dynamodb-stack';

export type TableKey = keyof SalesyncTables;
export type FilesPrefix = 'files/' | 'imports/' | 'mail/';
/**
 * The DynamoDB actions a Lambda can be given on a table. Table-management actions (DescribeTable and the like) are left out on purpose:
 * no Lambda needs them. A transaction is allowed by the actions inside it (PutItem, UpdateItem, DeleteItem, ConditionCheckItem).
 * Scan reads a whole table, every company's rows included, so only the platform's list of companies has it.
 */
export type TableAction = 'GetItem' | 'BatchGetItem' | 'Query' | 'Scan' | 'PutItem' | 'UpdateItem' | 'DeleteItem' | 'ConditionCheckItem';
export type CognitoAction = 'AdminCreateUser' | 'AdminDeleteUser' | 'AdminDisableUser' | 'AdminEnableUser' | 'AdminGetUser';

/**
 * Exactly what one Lambda may touch. Nothing is granted unless it is listed here.
 * The lists come from tracing each handler's code (its imports, the repositories it calls, and the parent records
 * whose counters it updates), so a table or an action appears here only if that Lambda's code can reach it.
 * When a handler starts using another table, or a new action on one it has, add it here, or that call fails with AccessDeniedException.
 * Repository methods need: get/require GetItem, getMany BatchGetItem, query/all Query, create/buildPut PutItem,
 * buildUpdate/buildSoftDelete UpdateItem, update GetItem and UpdateItem.
 */
export interface Access {
  readonly tables?: Partial<Record<TableKey, readonly TableAction[]>>;
  readonly files?: Partial<Record<FilesPrefix, readonly ('get' | 'put' | 'delete')[]>>;
  readonly kms?: 'decrypt' | 'encrypt-decrypt';
  readonly oauth?: boolean;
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
    access: {
      tables: {
        settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        tenants: ['GetItem'],
        users: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
      },
      cognito: ['AdminCreateUser', 'AdminDeleteUser', 'AdminDisableUser', 'AdminEnableUser', 'AdminGetUser'],
    },
  },
  contacts: {
    prefixes: ['contacts', 'organizations', 'imports', 'search'],
    access: {
      tables: {
        activities: ['GetItem', 'UpdateItem'],
        contacts: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        deals: ['GetItem', 'Query', 'UpdateItem'],
        emailThreads: ['GetItem', 'UpdateItem'],
        events: ['PutItem'],
        files: ['GetItem', 'UpdateItem'],
        imports: ['GetItem', 'PutItem'],
        leads: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        notes: ['GetItem', 'UpdateItem'],
        organizations: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
        users: ['GetItem'],
      },
      files: { 'imports/': ['put'] },
    },
  },
  leads: {
    prefixes: ['leads'],
    access: {
      tables: {
        contacts: ['GetItem', 'BatchGetItem', 'UpdateItem'],
        deals: ['PutItem'],
        events: ['PutItem'],
        leads: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        organizations: ['GetItem', 'UpdateItem'],
        pipelines: ['GetItem', 'Query'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
        users: ['GetItem', 'BatchGetItem'],
      },
    },
  },
  deals: {
    prefixes: ['deals', 'pipelines'],
    access: {
      tables: {
        contacts: ['GetItem', 'BatchGetItem', 'UpdateItem'],
        deals: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        events: ['PutItem'],
        leads: ['GetItem'],
        organizations: ['GetItem', 'BatchGetItem', 'UpdateItem'],
        pipelines: ['GetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
        users: ['GetItem', 'BatchGetItem'],
      },
    },
  },
  activities: {
    prefixes: ['activities'],
    access: {
      tables: {
        activities: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        calendarAccounts: ['GetItem', 'Query', 'PutItem', 'DeleteItem'],
        contacts: ['GetItem', 'BatchGetItem', 'UpdateItem'],
        deals: ['GetItem', 'UpdateItem'],
        events: ['PutItem'],
        leads: ['GetItem', 'UpdateItem'],
        organizations: ['GetItem', 'UpdateItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
        users: ['GetItem'],
      },
      kms: 'decrypt', oauth: true,
    },
  },
  notes: {
    prefixes: ['notes', 'files', 'history'],
    access: {
      tables: {
        canvases: ['GetItem'],
        contacts: ['BatchGetItem'],
        deals: ['BatchGetItem'],
        events: ['Query', 'PutItem'],
        files: ['GetItem', 'BatchGetItem', 'PutItem', 'UpdateItem'],
        leads: ['BatchGetItem'],
        notes: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        organizations: ['BatchGetItem'],
        projects: ['GetItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
      },
      files: { 'files/': ['get', 'put', 'delete'] },
    },
  },
  settings: {
    prefixes: ['labels', 'channels', 'field-options', 'saved-filters', 'view-preferences', 'users-directory'],
    access: {
      tables: {
        settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        users: ['Query'],
      },
    },
  },
  insights: {
    prefixes: ['insights', 'outreach-events'],
    access: {
      tables: {
        contacts: ['GetItem', 'UpdateItem'],
        events: ['PutItem'],
        pipelines: ['GetItem'],
        settings: ['GetItem', 'Query'],
        stats: ['Query'],
      },
    },
  },
  projects: {
    prefixes: ['project-board', 'project-columns', 'projects', 'project-tasks'],
    access: {
      tables: {
        deals: ['BatchGetItem'],
        events: ['PutItem'],
        projectTasks: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        projects: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'ConditionCheckItem'],
        settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        users: ['BatchGetItem'],
      },
      kms: 'encrypt-decrypt',
    },
  },
  canvas: {
    prefixes: ['canvas-folders', 'canvases'],
    access: {
      tables: {
        canvases: ['GetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem', 'ConditionCheckItem'],
        events: ['PutItem'],
        files: ['GetItem', 'ConditionCheckItem'],
        settings: ['GetItem'],
      },
    },
  },
  calendar: {
    prefixes: ['integrations', 'calendar', 'scheduling-links'],
    access: {
      tables: {
        activities: ['Query'],
        calendarAccounts: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        emailAccounts: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        schedulingLinks: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        settings: ['GetItem'],
        users: ['GetItem'],
      },
      kms: 'encrypt-decrypt', oauth: true,
    },
  },
  inbox: {
    prefixes: ['inbox', 'email-templates'],
    access: {
      tables: {
        contacts: ['BatchGetItem'],
        deals: ['BatchGetItem', 'UpdateItem'],
        emailAccounts: ['Query'],
        emailDrafts: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        emailMessages: ['Query'],
        emailTemplates: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        emailThreads: ['GetItem', 'BatchGetItem', 'Query', 'UpdateItem'],
        leads: ['BatchGetItem'],
        organizations: ['BatchGetItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem'],
      },
      files: { 'mail/': ['get'] }, sendQueue: true,
    },
  },
  tenants: {
    prefixes: ['tenants', 'platform'],
    access: {
      tables: {
        pipelines: ['Query', 'PutItem'],
        settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        tenants: ['GetItem', 'Scan', 'PutItem', 'UpdateItem'],
        users: ['Query', 'PutItem'],
      },
      cognito: ['AdminCreateUser', 'AdminDeleteUser', 'AdminGetUser'],
    },
  },
  'sample-data': {
    prefixes: ['sample-data'], timeoutSeconds: 29,
    access: {
      tables: {
        activities: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        calendarAccounts: ['GetItem', 'Query', 'PutItem', 'DeleteItem'],
        canvases: ['GetItem'],
        contacts: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        deals: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        emailThreads: ['GetItem', 'UpdateItem'],
        events: ['Query', 'PutItem'],
        files: ['GetItem', 'BatchGetItem', 'PutItem', 'UpdateItem'],
        imports: ['GetItem', 'PutItem'],
        leads: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        notes: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        organizations: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem'],
        pipelines: ['GetItem', 'Query'],
        projectTasks: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
        projects: ['GetItem', 'BatchGetItem', 'Query', 'PutItem', 'UpdateItem', 'ConditionCheckItem'],
        relationships: ['Query', 'PutItem', 'DeleteItem'],
        settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
        stats: ['Query', 'PutItem', 'UpdateItem'],
        tenants: ['GetItem'],
        users: ['GetItem', 'BatchGetItem', 'Query'],
      },
      // Removing a sample activity that someone moved to a connected calendar also removes it there.
      kms: 'decrypt', oauth: true,
    },
  },
} as const satisfies Record<string, ModuleSpec>;
export type ModuleName = keyof typeof MODULES;
export const MODULE_NAMES = Object.keys(MODULES) as ModuleName[];

export const BACKGROUND = ['aggregator', 'mailSync', 'calendarSync', 'sendMail', 'importWorker', 'canvasCleanup'] as const;
export type BackgroundName = (typeof BACKGROUND)[number];

/** Background jobs. Reading the events table's stream (aggregator) and the send queue (sendMail) is granted by their triggers. */
export const BACKGROUND_ACCESS: Record<BackgroundName, Access> = {
  aggregator: { tables: { stats: ['PutItem', 'UpdateItem'] } },
  mailSync: {
    tables: {
      contacts: ['GetItem'],
      deals: ['GetItem', 'BatchGetItem', 'PutItem', 'UpdateItem'],
      emailAccounts: ['GetItem', 'Query', 'UpdateItem'],
      emailDrafts: ['GetItem', 'Query', 'UpdateItem'],
      emailMessages: ['GetItem', 'PutItem'],
      emailThreads: ['GetItem', 'PutItem', 'UpdateItem'],
      events: ['PutItem'],
      organizations: ['GetItem'],
      relationships: ['Query', 'PutItem', 'DeleteItem'],
    },
    files: { 'mail/': ['put'] }, kms: 'decrypt', oauth: true, sendQueue: true,
  },
  calendarSync: {
    tables: {
      activities: ['GetItem', 'BatchGetItem', 'Query', 'UpdateItem'],
      calendarAccounts: ['GetItem', 'Query', 'PutItem', 'UpdateItem', 'DeleteItem'],
      contacts: ['UpdateItem'],
      deals: ['UpdateItem'],
      events: ['PutItem'],
      leads: ['UpdateItem'],
      organizations: ['UpdateItem'],
      relationships: ['Query', 'PutItem', 'DeleteItem'],
      users: ['GetItem'],
    },
    kms: 'decrypt', oauth: true,
  },
  sendMail: {
    tables: {
      contacts: ['GetItem'],
      deals: ['GetItem', 'BatchGetItem', 'PutItem', 'UpdateItem'],
      emailAccounts: ['GetItem'],
      emailDrafts: ['GetItem', 'UpdateItem'],
      emailMessages: ['GetItem', 'PutItem'],
      emailThreads: ['GetItem', 'PutItem', 'UpdateItem'],
      events: ['PutItem'],
      organizations: ['GetItem'],
      relationships: ['Query', 'PutItem', 'DeleteItem'],
      users: ['GetItem'],
    },
    files: { 'mail/': ['put'] }, kms: 'decrypt', oauth: true,
  },
  importWorker: {
    tables: {
      contacts: ['GetItem', 'PutItem'],
      events: ['PutItem'],
      imports: ['GetItem', 'UpdateItem'],
      leads: ['PutItem'],
      organizations: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
      relationships: ['PutItem'],
      settings: ['GetItem', 'Query'],
      users: ['GetItem'],
    },
    files: { 'imports/': ['get'] },
  },
  canvasCleanup: { tables: { canvases: ['Query', 'UpdateItem', 'DeleteItem', 'ConditionCheckItem'] } },
};

export const AUTHORIZER_ACCESS: Access = { tables: { users: ['Query'] } };

export const PLATFORM_SETUP_ACCESS: Access = {
  tables: {
    pipelines: ['Query', 'PutItem'],
    settings: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
    tenants: ['GetItem', 'PutItem', 'DeleteItem'],
    users: ['GetItem', 'Query', 'PutItem', 'UpdateItem'],
  },
  cognito: ['AdminCreateUser', 'AdminGetUser'],
};
