/** Parse ?period=today|7d|30d|90d|all or ?from=YYYY-MM-DD&to=YYYY-MM-DD (to is inclusive). */
export function parsePeriod(params: URLSearchParams): { from: Date; to: Date; period: string } {
    const DAY = 24 * 60 * 60 * 1000;
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const fromParam = params.get('from');
    const toParam = params.get('to');

    if (fromParam && dateRe.test(fromParam)) {
        const from = new Date(`${fromParam}T00:00:00Z`);
        const to = toParam && dateRe.test(toParam) ? new Date(new Date(`${toParam}T00:00:00Z`).getTime() + DAY) : new Date();
        if (!isNaN(from.getTime()) && !isNaN(to.getTime()) && from < to) return { from, to, period: 'custom' };
    }

    const now = new Date();
    const period = params.get('period') || '30d';
    if (period === 'today') {
        const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        return { from: start, to: new Date(now.getTime() + 60_000), period };
    }
    if (period === 'all') return { from: new Date('2020-01-01T00:00:00Z'), to: new Date(now.getTime() + 60_000), period };
    const days = period === '7d' ? 7 : period === '90d' ? 90 : 30;
    return { from: new Date(now.getTime() - days * DAY), to: new Date(now.getTime() + 60_000), period: `${days}d` };
}
