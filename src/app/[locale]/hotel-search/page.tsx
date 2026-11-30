import type { Metadata } from 'next';
import { Suspense } from 'react';
import HotelSearchClient from './HotelSearchClient';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
    const { locale } = await params;
    const title = 'Hotel Search: Compare Real Rates & Find the Best Value | iWillTravel';
    const description =
        'Live hotel rates for your dates, ranked by price, guest rating and distance to the centre. See the best value, cheapest and top-rated stays at a glance.';
    return {
        title,
        description,
        alternates: { canonical: `/${locale}/hotel-search` },
        openGraph: { title, description, url: `/${locale}/hotel-search` },
    };
}

export default function HotelSearchPage() {
    return (
        <main className="min-h-screen bg-[#0b0c0f] px-4 pb-24 pt-28 text-slate-200 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-5xl">
                <header className="mb-8 space-y-2">
                    <p className="font-mono text-xs uppercase tracking-wider text-sky-300">Hotel search</p>
                    <h1 className="font-serif text-4xl font-bold text-white md:text-5xl">Find the right hotel, fast</h1>
                    <p className="max-w-2xl text-sm text-slate-400">
                        Live rates for your dates. We weigh price, guest reviews and location, then show the best value, the cheapest and the
                        top-rated stays first.
                    </p>
                </header>
                <Suspense fallback={<div className="apple-glass-card h-72 animate-pulse rounded-[32px]" />}>
                    <HotelSearchClient />
                </Suspense>
            </div>
        </main>
    );
}
