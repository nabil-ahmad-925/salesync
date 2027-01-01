'use client';
type Listener = () => void;
function store<T>(initial: T) {
  let value = initial; const listeners = new Set<Listener>();
  return {
    get: () => value,
    set: (next: T) => { value = next; for (const l of [...listeners]) l(); },
    subscribe: (l: Listener) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}

export const pending = store(0);
export async function track<T>(work: Promise<T>): Promise<T> {
  pending.set(pending.get() + 1);
  try { return await work; } finally { pending.set(pending.get() - 1); }
}

export interface Toast { id: number; text: string; kind: 'ok' | 'bad' }
export const toasts = store<Toast[]>([]);
let nextId = 1;
export const dismiss = (id: number) => toasts.set(toasts.get().filter((t) => t.id !== id));
export function notify(text: string, kind: Toast['kind'] = 'ok') {
  if (toasts.get().some((t) => t.text === text)) return;
  const id = nextId++;
  toasts.set([...toasts.get().slice(-2), { id, text, kind }]);
  setTimeout(() => dismiss(id), kind === 'bad' ? 8000 : 3500);
}
export const notifyError = (e: unknown) => notify(e instanceof Error ? e.message : String(e), 'bad');

export interface Question { text: string; ok: string; danger: boolean; answer: (yes: boolean) => void }
export const question = store<Question | null>(null);
export function ask(text: string, ok?: string): Promise<boolean> {
  question.get()?.answer(false);
  const verb = /^(Delete|Remove|Disconnect|Discard|Deactivate|Merge|Cancel|Sign out|Make)\b/.exec(text)?.[1];
  return new Promise((resolve) => question.set({
    text, ok: ok ?? (verb === 'Cancel' ? 'Yes, cancel it' : verb === 'Make' ? 'Make admin' : verb ?? 'Continue'), danger: !!verb && verb !== 'Make' && verb !== 'Merge',
    answer: (yes) => { question.set(null); resolve(yes); },
  }));
}
