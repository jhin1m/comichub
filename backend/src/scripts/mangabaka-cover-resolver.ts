/**
 * MangaBaka cover resolver.
 *
 * Looks up a manga on MangaBaka (https://api.mangabaka.dev) and returns its
 * stable imgproxy cover URL. Used by mangaball-import to swap the unstable
 * MangaBall cover for the MangaBaka one whenever a confident match exists.
 *
 * Tiered match strategy (stop at first hit):
 *   T1: normalized title equals AND year within ±1 AND type matches → auto-pick
 *   T2: normalized title equals AND type matches → auto-pick iff exactly 1 hit
 *   Fallback: return the supplied MangaBall cover.
 *
 * On API failure (timeout/5xx/network) → fallback + warn. Never throws.
 */
import { apiFetch } from '@/common/utils/throttled-fetch.util.js';
import type {
  MangaBakaSeries,
  MangaBakaCoverProxy,
} from '@/modules/import/types/mangabaka-api.types.js';
import type { ExternalLink } from '@/modules/import/types/external-manga.types.js';

const BASE = process.env.MANGABAKA_BASE_URL || 'https://api.mangabaka.dev';
const API_KEY = process.env.MANGABAKA_API_KEY || '';
const HEADERS: Record<string, string> = {
  Accept: 'application/json',
  ...(API_KEY ? { 'x-api-key': API_KEY } : {}),
};

/** Polite throttle window for MangaBaka — ~1 req/sec with light jitter. */
const THROTTLE: { jitter: [number, number] } = { jitter: [900, 1200] };

const SOURCE_TYPE_MAP: Record<string, string> = {
  my_anime_list: 'mal',
  anilist: 'anilist',
  manga_updates: 'mu',
};

export type CoverSource = 'mangabaka' | 'mangaball' | 'none';

export interface ResolveCoverInput {
  title: string;
  year?: number | null;
  type?: string | null;
  fallbackCover?: string | null;
}

export interface ResolveCoverResult {
  coverUrl: string | null;
  source: CoverSource;
  mangabakaId?: number;
  links?: ExternalLink[];
}

/** Lowercase + strip diacritics + drop punctuation + collapse whitespace. */
export function normalizeTitle(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // combining diacritical marks block
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Collect every candidate title for a MangaBaka series (primary + alts). */
function candidateTitles(s: MangaBakaSeries): string[] {
  const out: string[] = [s.title];
  if (s.native_title) out.push(s.native_title);
  if (s.romanized_title) out.push(s.romanized_title);
  if (s.secondary_titles) {
    for (const entries of Object.values(s.secondary_titles)) {
      for (const entry of entries) {
        if (entry?.title) out.push(entry.title);
      }
    }
  }
  return out;
}

function normalizeType(t?: string | null): string {
  const v = (t ?? '').toLowerCase();
  if (v === 'manhwa' || v === 'manhua' || v === 'doujinshi') return v;
  return 'manga';
}

function pickProxy(p?: MangaBakaCoverProxy): string | undefined {
  return p?.x1 ?? p?.x2 ?? p?.x3;
}

/** Tier within a matched series: x350 → x250 → x150 → raw. */
export function pickCoverUrl(series: MangaBakaSeries): string | null {
  const c = series.cover;
  if (!c) return null;
  return (
    pickProxy(c.x350) ??
    pickProxy(c.x250) ??
    pickProxy(c.x150) ??
    c.raw?.url ??
    null
  );
}

function extractLinks(series: MangaBakaSeries): ExternalLink[] {
  const links: ExternalLink[] = [];
  if (series.source) {
    for (const [key, data] of Object.entries(series.source)) {
      const type = SOURCE_TYPE_MAP[key];
      if (type && data?.id != null) {
        links.push({ type, externalId: String(data.id) });
      }
    }
  }
  return links;
}

function buildResult(
  series: MangaBakaSeries,
  fallback: string | null,
): ResolveCoverResult {
  const cover = pickCoverUrl(series);
  if (cover) {
    return {
      coverUrl: cover,
      source: 'mangabaka',
      mangabakaId: series.id,
      links: extractLinks(series),
    };
  }
  // Matched series but no usable cover field — fallback to MangaBall.
  return {
    coverUrl: fallback ?? null,
    source: fallback ? 'mangaball' : 'none',
  };
}

/**
 * Resolve a MangaBaka cover for a MangaBall import. Never throws —
 * any network/parse failure falls back to the supplied MangaBall cover.
 */
export async function resolveMangaBakaCover(
  input: ResolveCoverInput,
): Promise<ResolveCoverResult> {
  const fallback = input.fallbackCover ?? null;
  const normQuery = normalizeTitle(input.title);
  if (!normQuery) {
    return { coverUrl: fallback, source: fallback ? 'mangaball' : 'none' };
  }
  const wantedType = normalizeType(input.type);

  let payload:
    | { data?: MangaBakaSeries[]; results?: MangaBakaSeries[] }
    | undefined;
  try {
    payload = await apiFetch(
      BASE,
      `/v1/series/search?q=${encodeURIComponent(input.title)}&limit=10`,
      { headers: HEADERS, ...THROTTLE },
    );
  } catch (err) {
    console.warn(
      `[mangabaka-cover] API lookup failed for "${input.title}": ${(err as Error).message}`,
    );
    return { coverUrl: fallback, source: fallback ? 'mangaball' : 'none' };
  }

  const results = payload?.data ?? payload?.results ?? [];
  if (results.length === 0) {
    return { coverUrl: fallback, source: fallback ? 'mangaball' : 'none' };
  }

  // Candidates with normalized-title equality (on any candidate title)
  // AND matching type.
  const titleAndTypeMatches = results.filter((s) => {
    if (normalizeType(s.type) !== wantedType) return false;
    return candidateTitles(s).some((t) => normalizeTitle(t) === normQuery);
  });

  // T1: title+type+year(±1) — auto-pick the first.
  if (input.year != null) {
    const t1 = titleAndTypeMatches.find(
      (s) => s.year != null && Math.abs(s.year - input.year!) <= 1,
    );
    if (t1) return buildResult(t1, fallback);
  }

  // T2: title+type — auto-pick only when exactly one candidate (safe-fallback
  // on ambiguity to avoid mis-picking sequels/spin-offs).
  if (titleAndTypeMatches.length === 1) {
    return buildResult(titleAndTypeMatches[0], fallback);
  }

  // Ambiguous or no normalized-title hit — fallback.
  return { coverUrl: fallback, source: fallback ? 'mangaball' : 'none' };
}
