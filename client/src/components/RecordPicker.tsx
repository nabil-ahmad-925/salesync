'use client';
import { useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api/client';
import { Field, Loading } from './ui';

type Item = { id: string; name: string };
export function RecordPicker({ label, kind, value, onChange }: { label: string; kind: 'contacts' | 'organizations'; value: Item | null; onChange: (v: Item | null) => void }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState<Item[]>([]); const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle'); const [open, setOpen] = useState(false);
  const ready = q.trim().length >= 2;
  useEffect(() => {
    if (!ready) { setOpts([]); setState('idle'); return; }
    let live = true; setState('busy');
    const t = setTimeout(() => get<Page<Item>>(`/${kind}`, { q: q.trim(), limit: 8 }).then((r) => { if (live) { setOpts(r.items); setState('idle'); } }).catch(() => { if (live) { setOpts([]); setState('error'); } }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, ready, kind]);
  return (
    <Field label={label}>
      {value ? <div className="chips"><span className="chip">{value.name} <button type="button" className="chip-x" onClick={() => onChange(null)} aria-label={`Remove ${value.name}`}>✕</button></span></div>
        : <div className="picker" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
          <input value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} placeholder="Type 2+ letters to search" aria-label={label} />
          {open && ready && <div className="lp-menu">{state === 'busy' ? <Loading small label="Searching…" /> : state === 'error' ? <div className="muted pad">The search did not work. Please try again.</div> : opts.length === 0 ? <div className="muted pad">No matches</div>
            : opts.map((o) => <button type="button" key={o.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o); setQ(''); setOpen(false); }}>{o.name}</button>)}</div>}
        </div>}
    </Field>
  );
}
