import { Icon } from './icons';
import { PAGE_SIZES, type PagerState } from '@/lib/paging';

export function Pager({ from, to, page, size, total, loading, next, prev, setSize }: PagerState) {
  if (!prev && !next && to <= PAGE_SIZES[0]!) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <label className="pager-size"><span>Rows per page</span><select value={size} disabled={loading} onChange={(e) => setSize(Number(e.target.value))}>{PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      <span className="pager-range" role="status">{from}–{to}{total !== undefined ? ` of ${total}` : next ? '' : ` of ${to}`}</span>
      <div className="pager-nav">
        <button type="button" className="btn sm" disabled={!prev || loading} onClick={prev}><Icon name="chevronRight" size={14} style={{ transform: 'rotate(180deg)' }} /> Previous</button>
        <b aria-current="page">Page {page + 1}</b>
        <button type="button" className="btn sm" disabled={!next || loading} onClick={next}>Next <Icon name="chevronRight" size={14} /></button>
      </div>
    </nav>
  );
}
