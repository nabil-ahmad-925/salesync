'use client';
/**
 * Moves between screens without reloading the app.
 * Record pages are exported once as /deals/_/ and the server maps /deals/<id>/ onto it, so the router is sent to
 * /deals/_/?id=<id> and the address bar is then set to the normal address.
 */
const RECORD = /^\/(deals|contacts|organizations|leads|canvas)\/([^/]+)\/?$/;
const OUTSIDE = /^\/(login|forgot-password)(\/|$)/;

let push: ((href: string) => void) | null = null;
let leaving: (() => Promise<unknown>) | null = null;
const again = new Set<() => void>();
export const nav = { pending: false };
export const setPush = (f: typeof push) => { push = f; };
export const onSamePage = (f: () => void) => { again.add(f); return () => { again.delete(f); }; };
export const beforeLeaving = (f: () => Promise<unknown>) => { leaving = f; return () => { if (leaving === f) leaving = null; }; };

export function go(href: string) {
  const url = new URL(href, window.location.href);
  if (!push || url.origin !== window.location.origin || OUTSIDE.test(url.pathname)) { window.location.assign(href); return; }
  const move = push;
  const run = () => {
    if (url.pathname + url.search === window.location.pathname + window.location.search) { for (const f of again) f(); window.scrollTo(0, 0); return; }
    const m = RECORD.exec(url.pathname);
    nav.pending = true;
    move(m && m[2] !== '_' ? `/${m[1]}/_/?id=${m[2]}` : url.pathname + url.search);
  };
  if (leaving) void leaving().then(run, () => undefined); else run();
}

export function prettyAddress() {
  const m = /^\/(\w+)\/_\/$/.exec(window.location.pathname); const id = new URLSearchParams(window.location.search).get('id');
  if (m && id) window.history.replaceState(null, '', `/${m[1]}/${encodeURIComponent(id)}/`);
}

export function handleLinkClick(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a || a.target || a.hasAttribute('download') || a.origin !== window.location.origin || a.getAttribute('href')!.startsWith('#') || OUTSIDE.test(a.pathname)) return;
  e.preventDefault(); go(a.href);
}
