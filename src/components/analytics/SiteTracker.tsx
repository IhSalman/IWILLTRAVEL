'use client';

/**
 * First-party, cookieless page-view tracker. Sends one beacon per page view to
 * /api/track and a second one with time-on-page when the visitor leaves.
 * Nothing is written to cookies or storage.
 */
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

const ENDPOINT = '/api/track';
const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

function send(payload: Record<string, unknown>) {
    const body = JSON.stringify(payload);
    try {
        if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return;
    } catch { /* fall through */ }
    fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
}

function uuid(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
}

function enabled(): boolean {
    if (typeof window === 'undefined') return false;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) || window.location.hostname.endsWith('.local');
    if (local && process.env.NEXT_PUBLIC_TRACK_DEV !== '1') return false;
    if (navigator.webdriver) return false;
    return true;
}

export function SiteTracker() {
    const pathname = usePathname();
    const current = useRef<{ id: string; start: number; visibleMs: number; visibleSince: number | null; sent: boolean } | null>(null);
    const firstView = useRef(true);

    // Flush time-on-page for the view that is ending.
    const flush = () => {
        const v = current.current;
        if (!v || v.sent) return;
        const visible = v.visibleMs + (v.visibleSince !== null ? Date.now() - v.visibleSince : 0);
        v.sent = true;
        send({ t: 'leave', id: v.id, d: visible });
    };

    useEffect(() => {
        if (!enabled() || !pathname) return;
        if (/^\/(en|es)?\/?admin(\/|$)/.test(pathname)) return;

        flush();

        const params = new URLSearchParams(window.location.search);
        const utm: Record<string, string> = {};
        for (const k of UTM_KEYS) {
            const v = params.get(`utm_${k}`);
            if (v) utm[k] = v;
        }
        if (!utm.source && params.get('ref')) utm.source = params.get('ref')!;

        const id = uuid();
        const now = Date.now();
        current.current = {
            id,
            start: now,
            visibleMs: 0,
            visibleSince: document.visibilityState === 'visible' ? now : null,
            sent: false,
        };

        send({
            t: 'view',
            id,
            path: pathname,
            ref: firstView.current ? document.referrer || undefined : undefined,
            w: window.screen?.width,
            utm: Object.keys(utm).length ? utm : undefined,
        });
        firstView.current = false;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pathname]);

    useEffect(() => {
        const onVisibility = () => {
            const v = current.current;
            if (!v) return;
            if (document.visibilityState === 'hidden') {
                if (v.visibleSince !== null) {
                    v.visibleMs += Date.now() - v.visibleSince;
                    v.visibleSince = null;
                }
                flush();
            } else if (v.visibleSince === null) {
                v.visibleSince = Date.now();
            }
        };
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('pagehide', flush);
            document.removeEventListener('visibilitychange', onVisibility);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return null;
}
