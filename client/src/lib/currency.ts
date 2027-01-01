export const CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'INR', 'CAD', 'AUD'];
const nameOf = (code: string) => { try { return `${code} · ${new Intl.DisplayNames(undefined, { type: 'currency' }).of(code)}`; } catch { return code; } };
export const currencyOptions = (current: string) => [...new Set([current, ...CURRENCIES])].filter(Boolean).map((code) => ({ code, label: nameOf(code) }));
