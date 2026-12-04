'use client';

import { useEffect, useState } from 'react';

/**
 * Owner state for the BingX feature, shared by the dashboard panel and
 * every signal card. Fetches /api/bingx/status once per page load and
 * caches it; the panel dispatches a `bingx-owner-changed` window event
 * after a successful sign-in so cards re-check without a reload.
 *
 * Returns true (owner signed in), false (visitor), or null (unknown
 * while the first check is in flight). Visitors see signals only.
 */
let cachedOwner: boolean | null = null;
let cachedPromise: Promise<boolean> | null = null;

async function fetchOwner(): Promise<boolean> {
    if (cachedPromise) return cachedPromise;
    cachedPromise = fetch('/api/bingx/status')
        .then((r) => r.json())
        .then((j) => {
            cachedOwner = (j as { owner?: boolean }).owner === true;
            return cachedOwner;
        })
        .catch(() => false);
    return cachedPromise;
}

export function useBingXOwner(): boolean | null {
    const [isOwner, setIsOwner] = useState<boolean | null>(cachedOwner);

    useEffect(() => {
        let cancelled = false;
        fetchOwner().then((v) => {
            if (!cancelled) setIsOwner(v);
        });
        const onChange = () => {
            cachedPromise = null;
            cachedOwner = null;
            fetchOwner().then((v) => {
                if (!cancelled) setIsOwner(v);
            });
        };
        window.addEventListener('bingx-owner-changed', onChange);
        return () => {
            cancelled = true;
            window.removeEventListener('bingx-owner-changed', onChange);
        };
    }, []);

    return isOwner;
}
