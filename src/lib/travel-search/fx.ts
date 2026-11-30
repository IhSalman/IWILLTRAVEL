/** Currency conversion for providers that answer in their own currency (free open.er-api.com, cached 12h). */
import { cached } from '@/utils/cache';

async function ratesFor(base: string): Promise<Record<string, number> | null> {
    const b = base.toUpperCase();
    if (!/^[A-Z]{3}$/.test(b)) return null;
    return cached(`fx:v1:${b}`, 12 * 60 * 60 * 1000, async () => {
        try {
            const res = await fetch(`https://open.er-api.com/v6/latest/${b}`, { signal: AbortSignal.timeout(5000) });
            const data = await res.json();
            return data?.result === 'success' ? (data.rates as Record<string, number>) : null;
        } catch {
            return null;
        }
    });
}

/** Convert `amount` from one currency to another; null when no rate is available. */
export async function convert(amount: number, from: string, to: string): Promise<number | null> {
    if (from.toUpperCase() === to.toUpperCase()) return amount;
    const rates = await ratesFor(from);
    const rate = rates?.[to.toUpperCase()];
    return rate ? Math.round(amount * rate * 100) / 100 : null;
}
