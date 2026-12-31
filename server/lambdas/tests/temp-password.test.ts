import { describe, expect, it } from 'vitest';
import { tempPassword } from '../src/shared/domain/temp-password';

describe('temporary password', () => {
  it('is always 6 characters with an uppercase letter, a lowercase letter, a number and no look-alikes', () => {
    const made = Array.from({ length: 2000 }, tempPassword);
    for (const p of made) expect(p).toMatch(/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)[A-HJ-NP-Za-km-np-z2-9]{6}$/);
    expect(new Set(made).size).toBeGreaterThan(1990);
  });
});
