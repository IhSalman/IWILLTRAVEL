import type { Metadata } from 'next';
import { Suspense } from 'react';
import FlightSearchClient from './FlightSearchClient';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
    const { locale } = await params;
    const title = 'Cheap Flights: Compare Prices & Find the Best Option | iWillTravel';
    const description =
        'Compare real flight prices on any route. We rank every option by price, flying time and stops, show the cheapest and fastest flights, and point out cheaper dates nearby.';
    return {
        title,
        description,
        alternates: { canonical: `/${locale}/flight-search` },
        openGraph: { title, description, url: `/${locale}/flight-search` },
    };
}

export default function FlightSearchPage() {
    return (
        <main className="min-h-screen bg-[#0b0c0f] px-4 pb-24 pt-28 text-slate-200 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-5xl">
                <header className="mb-8 space-y-2">
                    <p className="font-mono text-xs uppercase tracking-wider text-sky-300">Flight search</p>
                    <h1 className="font-serif text-4xl font-bold text-white md:text-5xl">Find the best flight, fast</h1>
                    <p className="max-w-2xl text-sm text-slate-400">
                        We compare real fares for your route and pick the best overall, the cheapest and the fastest for you, so you don&apos;t
                        have to check ten sites.
                    </p>
                </header>
                <Suspense fallback={<div className="apple-glass-card h-72 animate-pulse rounded-[32px]" />}>
                    <FlightSearchClient />
                </Suspense>
            </div>
        </main>
    );
}
