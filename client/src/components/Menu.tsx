'use client';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const GAP = 6; const EDGE = 8;
function FloatMenu({ anchor, onClose, align, width, drop, onClick, children }: { anchor: RefObject<HTMLDivElement | null>; onClose: () => void; align: 'left' | 'right'; width?: number; drop?: boolean; onClick?: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null); const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden', top: 0, left: 0 });
  useLayoutEffect(() => {
    const place = () => {
      const m = box.current; const r = anchor.current?.getBoundingClientRect(); if (!m || !r) return;
      const vw = document.documentElement.clientWidth; const vh = window.innerHeight;
      const left = Math.max(EDGE, Math.min(align === 'left' ? r.left : r.right - m.offsetWidth, vw - m.offsetWidth - EDGE));
      const below = vh - r.bottom - GAP - EDGE; const above = r.top - GAP - EDGE; const up = below < Math.min(m.scrollHeight, 260) && above > below;
      const next: CSSProperties = { left, maxHeight: Math.max(120, up ? above : below), ...(up ? { bottom: vh - r.top + GAP } : { top: r.bottom + GAP }) };
      setPos((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    place();
    const size = new ResizeObserver(place); if (box.current) size.observe(box.current);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { size.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor, align]);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    // A menu or window opened from inside this one comes later in the page, and clicks there are not "outside".
    const inLater = (t: Element) => { const other = t.closest('.menu, .overlay'); return !!other && !!box.current && !!(box.current.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING); };
    const down = (e: MouseEvent) => { const t = e.target as Element; if (!box.current?.contains(t) && !anchor.current?.contains(t) && !inLater(t)) close.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if ([...document.querySelectorAll('.menu, .overlay')].at(-1) !== box.current) return; e.stopImmediatePropagation(); close.current(); anchor.current?.querySelector<HTMLElement>('button, a')?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const at = document.activeElement as HTMLElement | null;
      if (at && /^(INPUT|SELECT|TEXTAREA)$/.test(at.tagName)) return;
      const items = [...(box.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)') ?? [])]; if (!items.length) return;
      e.preventDefault(); const i = items.indexOf(at!); items[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + items.length) % items.length]!.focus();
    };
    document.addEventListener('mousedown', down); window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true); };
  }, [anchor]);
  return createPortal(<div ref={box} className={`menu fm ${drop ? 'drop' : ''}`} style={{ ...pos, ...(width ? { width } : {}) }} onClick={onClick}>{children}</div>, document.body);
}

export function Pop({ trigger, children, align = 'right' }: { trigger: (toggle: () => void) => ReactNode; children: ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  return <div className="pop" ref={ref}>{trigger(() => setOpen(!open))}{open && <FloatMenu anchor={ref} align={align} onClose={() => setOpen(false)} onClick={() => setOpen(false)}>{children}</FloatMenu>}</div>;
}
export function Drop({ trigger, children, align = 'left', width }: { trigger: (toggle: () => void, open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: number }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  return <div className="pop" ref={ref}>{trigger(() => setOpen(!open), open)}{open && <FloatMenu anchor={ref} align={align} width={width} drop onClose={() => setOpen(false)}>{children(() => setOpen(false))}</FloatMenu>}</div>;
}
