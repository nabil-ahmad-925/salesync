const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
                                                          
export function ulid(): string {
  let t = Date.now(); let time = '';
  for (let i = 0; i < 10; i++) { time = ALPHABET[t % 32] + time; t = Math.floor(t / 32); }
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  return time + Array.from(rnd, (b) => ALPHABET[b % 32]).join('');
}
