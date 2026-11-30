import { Info } from 'lucide-react';

/** Affiliate disclosure shown under every set of results (required by partner programmes and the FTC). */
export function PartnerDisclosure({ kind }: { kind: 'flights' | 'hotels' }) {
    return (
        <p className="flex items-start gap-2 text-[11px] leading-relaxed text-slate-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
                {kind === 'flights'
                    ? 'Prices marked "recent" were found by other travellers in the last 48 hours; live fares are checked now. '
                    : 'Rates are live for your dates but can change. '}
                You book on the partner&apos;s site, and the final price is shown there. We may earn a commission when you book, at no extra cost
                to you. It never changes how we rank results.
            </span>
        </p>
    );
}
