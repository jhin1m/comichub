/**
 * Cache-Control header applied to image objects uploaded to S3/R2.
 *
 * Images are served straight from the bucket's public URL behind Cloudflare,
 * so this is the only place the origin can declare a cache policy.
 *
 * - max-age=86400 (1 day): browsers and the CF edge serve from cache.
 * - stale-while-revalidate=604800 (7 days): once expired, the stale copy is
 *   still returned immediately while a refresh happens in the background,
 *   so no request ever blocks on a revalidation.
 *
 * Deliberately NOT `immutable`: object keys are path-based
 * (`manga/{mangaId}/chapters/{chapterId}/{page}.webp`), not content-addressed,
 * so re-uploading a page overwrites the same key and must stay revalidatable.
 */
export const IMAGE_CACHE_CONTROL =
  'public, max-age=86400, stale-while-revalidate=604800';
