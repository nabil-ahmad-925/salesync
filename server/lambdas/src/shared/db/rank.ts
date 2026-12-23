   
                                                                                          
                                                                              
   
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const MID = DIGITS.length >> 1;

export function rankBetween(before: string | null, after: string | null): string {
  const a = before ?? '';
  const b = after ?? '';
  if (b && a >= b) throw new Error(`rankBetween: "${a}" must sort before "${b}"`);
  let out = '';
  for (let i = 0; ; i++) {
    const lo = i < a.length ? DIGITS.indexOf(a[i]!) : 0;
    const hi = b && i < b.length && out === b.slice(0, i) ? DIGITS.indexOf(b[i]!) : DIGITS.length;
    if (hi - lo > 1) return out + DIGITS[lo + Math.max(1, Math.floor((hi - lo) / 2))]!;
    out += DIGITS[lo]!;
    if (i > 64) throw new Error('rank too long');
  }
}
export const firstRank = (): string => DIGITS[MID]!;
