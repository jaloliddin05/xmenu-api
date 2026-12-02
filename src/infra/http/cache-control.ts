/**
 * Cache-Control of public reads whose freshness comes from live events (menu, branches, checkout settings, venue
 * config, delivery area). A browser keeps the answer but asks again every time (ETag: an unchanged answer is a
 * short 304): after `content.changed` an open page refetches and must get the new data, not a copy the browser
 * still holds as fresh. ISR pages of QR and the delivery site cache on the server, not here.
 */
export const LIVE_PUBLIC_CACHE_CONTROL = 'public, no-cache';
