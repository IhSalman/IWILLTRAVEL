/**
 * Free cross-check from Wikipedia / Wikidata.
 *
 * For each verified venue we look for an English Wikipedia article within
 * 300 m whose title matches the venue name. A match means the place is a
 * notable landmark (ranking boost) and gives a short factual description and
 * a source link. No match changes nothing: Google stays the source of truth.
 *
 * The match logic is pure and unit-tested; the HTTP call is cached 30 days.
 */
import { cached, DAY_MS } from '@/utils/cache';
import { foldText } from '@/lib/geo/destination';
import { haversineKm, type LatLng } from '@/lib/agents/geo-cluster';

export interface WikiFact {
    title: string;
    description: string;
    wikipediaUrl: string;
    wikidataId?: string;
    distanceM: number;
}

interface GeoPage {
    title: string;
    description?: string;
    wikidataId?: string;
    lat: number;
    lng: number;
}

const STOPWORDS = new Set(['the', 'of', 'de', 'del', 'la', 'le', 'el', 'di', 'da', 'and', 'y', 'et', 'des', 'du', 'museum', 'museo', 'musee']);

const tokens = (s: string) => foldText(s).split(' ').filter((t) => t.length > 1 && !STOPWORDS.has(t));

/** Similarity of two place names: token overlap, or one name containing the other. */
export function nameSimilarity(a: string, b: string): number {
    const fa = foldText(a);
    const fb = foldText(b);
    if (!fa || !fb) return 0;
    if (fa === fb) return 1;
    // Containment only counts when the shorter name is specific (2+ meaningful words),
    // so "Museum" never matches "Museum of Fine Arts".
    const [short, long] = fa.length <= fb.length ? [a, fb] : [b, fa];
    if (tokens(short).length >= 2 && long.includes(foldText(short))) return 0.9;
    const ta = new Set(tokens(a));
    const tb = new Set(tokens(b));
    if (!ta.size || !tb.size) return 0;
    let inter = 0;
    ta.forEach((t) => {
        if (tb.has(t)) inter++;
    });
    return inter / (ta.size + tb.size - inter);
}

/** Best article for a venue: within 300 m and a similar name. */
export function matchArticle(venue: { name: string } & LatLng, pages: GeoPage[]): WikiFact | null {
    let best: WikiFact | null = null;
    let bestScore = 0;
    for (const p of pages) {
        const distanceM = Math.round(haversineKm(venue, p) * 1000);
        if (distanceM > 300) continue;
        const sim = nameSimilarity(venue.name, p.title);
        if (sim < 0.5) continue;
        const score = sim - distanceM / 3000;
        if (score > bestScore) {
            bestScore = score;
            best = {
                title: p.title,
                description: p.description || '',
                wikipediaUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
                wikidataId: p.wikidataId,
                distanceM,
            };
        }
    }
    return best;
}

async function geosearch(point: LatLng): Promise<GeoPage[] | null> {
    const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        generator: 'geosearch',
        ggscoord: `${point.lat}|${point.lng}`,
        ggsradius: '300',
        ggslimit: '10',
        prop: 'description|pageprops|coordinates',
        ppprop: 'wikibase_item',
        origin: '*',
    });
    try {
        const res = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, {
            headers: { 'User-Agent': 'IWILLTRAVEL-itinerary/2.0', 'Api-User-Agent': 'IWILLTRAVEL-itinerary/2.0' },
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return null;
        const data = await res.json();
        return (data?.query?.pages || [])
            .filter((p: any) => p?.coordinates?.[0])
            .map((p: any) => ({
                title: p.title,
                description: p.description,
                wikidataId: p.pageprops?.wikibase_item,
                lat: p.coordinates[0].lat,
                lng: p.coordinates[0].lon,
            }));
    } catch {
        return null;
    }
}

/** Wikipedia match for one venue, cached 30 days per place ID. */
export async function wikiFactFor(venue: { placeId: string; name: string } & LatLng): Promise<WikiFact | null> {
    // Wrapped so an empty list ("no nearby articles") is cached too; a failed call (null) is retried next time.
    const hit = await cached(`wiki:v1:${venue.placeId}`, 30 * DAY_MS, async () => {
        const pages = await geosearch(venue);
        return pages ? { pages } : null;
    });
    return hit ? matchArticle(venue, hit.pages) : null;
}

/** Enrich many venues with bounded concurrency; never throws, never blocks for long. */
export async function wikiFactsFor<T extends { placeId: string; name: string } & LatLng>(
    venues: T[],
    opts: { concurrency?: number; budgetMs?: number } = {},
): Promise<Map<string, WikiFact>> {
    const out = new Map<string, WikiFact>();
    const queue = [...venues];
    const deadline = Date.now() + (opts.budgetMs ?? 6000);
    const worker = async () => {
        while (queue.length && Date.now() < deadline) {
            const v = queue.shift()!;
            const fact = await wikiFactFor(v).catch(() => null);
            if (fact) out.set(v.placeId, fact);
        }
    };
    await Promise.all(Array.from({ length: opts.concurrency ?? 6 }, worker));
    return out;
}
