/** The day in the person's own time zone. `toISOString()` would give the UTC day, which is wrong for part of every day. */
export const localDay = (d: Date = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const dayText = (day: string) => { const [y, m, d] = day.split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d).toLocaleDateString(undefined, { dateStyle: 'medium' }); };
export const timeText = (t: string) => { const [h, m] = t.split(':').map(Number) as [number, number]; return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
