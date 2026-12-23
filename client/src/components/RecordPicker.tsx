'use client';
import { useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api/client';
import { Field } from './ui';

                                                                           
export function RecordPicker({ label, kind, value, onChange }: { label: string; kind: 'contacts' | 'organizations'; value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (q.length < 2) { setOpts([]); return; }
    const t = setTimeout(() => get<Page<{ id: string; name: string }>>(`/${kind}`, { q, limit: 8 }).then((r) => setOpts(r.items)).catch(() => setOpts([])), 250);
    return () => clearTimeout(t);
  }, [q, kind]);
  return (
    <Field label={label}>
      {value ? <div className="chips"><span className="chip">{value.name} <a href="#" onClick={(e) => { e.preventDefault(); onChange(null); }} aria-label={`Remove ${value.name}`}>✕</a></span></div>
        : <><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type 2+ letters to search" aria-label={label} />
          {opts.length > 0 && <select size={Math.min(opts.length + 1, 6)} onChange={(e) => { const o = opts.find((x) => x.id === e.target.value); if (o) { onChange(o); setQ(''); setOpts([]); } }}>{opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}</>}
    </Field>
  );
}
