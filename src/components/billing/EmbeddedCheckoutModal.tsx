'use client';

/**
 * Stripe Embedded Checkout in a modal, so buyers pay without leaving the site.
 *
 * Card details are typed into Stripe's own iframe and never touch our code.
 * Plans and credits are still granted only by the Stripe webhook.
 */
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Loader2, Lock, X } from 'lucide-react';
import type { Stripe } from '@stripe/stripe-js';
// The /pure entry does not inject Stripe.js on import: it loads only when checkout first opens.
import { loadStripe } from '@stripe/stripe-js/pure';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';

let stripePromise: Promise<Stripe | null> | null = null;

function getStripeJs(): Promise<Stripe | null> {
    const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    if (!key) return Promise.resolve(null);
    stripePromise ??= loadStripe(key).catch((err) => {
        console.error('[Checkout] Stripe.js failed to load:', err);
        stripePromise = null; // allow a retry next time the modal opens
        return null;
    });
    return stripePromise;
}

interface EmbeddedCheckoutModalProps {
    clientSecret: string;
    /** e.g. "Upgrade to Pro" */
    title: string;
    /** e.g. "€12 per month · cancel anytime" */
    subtitle?: string;
    onClose: () => void;
    onComplete: () => void;
}

export default function EmbeddedCheckoutModal({ clientSecret, title, subtitle, onClose, onComplete }: EmbeddedCheckoutModalProps) {
    const [stripe] = useState(getStripeJs);
    const [loadFailed, setLoadFailed] = useState(false);
    // Stripe forbids changing these after mount, so keep the object stable.
    const options = useMemo(() => ({ clientSecret, onComplete }), [clientSecret, onComplete]);

    useEffect(() => {
        let active = true;
        stripe.then((s) => { if (active && !s) setLoadFailed(true); });
        return () => { active = false; };
    }, [stripe]);

    // Escape closes; the page behind must not scroll while the sheet is open.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [onClose]);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-3 sm:p-6 bg-black/75 backdrop-blur-xl overflow-y-auto"
            onClick={onClose}
        >
            <motion.div
                role="dialog"
                aria-modal="true"
                aria-label={title}
                initial={{ opacity: 0, scale: 0.97, y: 16 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{ type: 'spring', damping: 28, stiffness: 320 }}
                className="w-full max-w-3xl my-auto"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="apple-liquid-glass rounded-[28px] p-2 sm:p-3">
                    {/* Header */}
                    <div className="flex items-start justify-between gap-4 px-4 pt-3 pb-4 sm:px-5">
                        <div className="min-w-0">
                            <h2 className="text-xl sm:text-2xl font-serif font-bold text-white truncate">{title}</h2>
                            {subtitle && <p className="text-slate-300/80 text-xs sm:text-sm mt-0.5">{subtitle}</p>}
                            <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-mono text-emerald-300/90">
                                <Lock className="w-3 h-3" />
                                Secure payment by Stripe · we never see your card
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close checkout"
                            className="shrink-0 p-2 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>

                    {/* Stripe's form renders on a light surface of its own. */}
                    <div className="relative rounded-[22px] bg-white overflow-hidden min-h-[420px]">
                        {loadFailed ? (
                            <div className="flex flex-col items-center justify-center text-center gap-3 p-10 min-h-[420px]">
                                <p className="text-slate-900 font-semibold">Payment form could not load</p>
                                <p className="text-slate-500 text-sm max-w-sm">
                                    Check your connection or disable any blocker for stripe.com, then try again. You have not been charged.
                                </p>
                                <button
                                    type="button"
                                    onClick={onClose}
                                    className="mt-2 rounded-full bg-slate-900 text-white text-xs font-medium px-5 py-2.5"
                                >
                                    Close
                                </button>
                            </div>
                        ) : (
                            <>
                                <div className="absolute inset-0 flex items-center justify-center text-slate-400 pointer-events-none">
                                    <Loader2 className="w-6 h-6 animate-spin" />
                                </div>
                                <EmbeddedCheckoutProvider stripe={stripe} options={options}>
                                    {/* No background here, so the spinner shows until Stripe's iframe paints over it. */}
                                    <EmbeddedCheckout className="relative z-10" />
                                </EmbeddedCheckoutProvider>
                            </>
                        )}
                    </div>
                </div>
            </motion.div>
        </motion.div>
    );
}
