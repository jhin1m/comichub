import {
  Injectable,
  Logger,
  BadRequestException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parse as parseHtml } from 'node-html-parser';
import type { SourceAdapter } from './source-adapter.interface.js';
import { ImportSource } from '../types/import-source.enum.js';
import type {
  ExternalManga,
  ExternalChapter,
  ExternalChapterImage,
} from '../types/external-manga.types.js';
import type {
  MangaBallSmartSearchResponse,
  MangaBallAdvancedSearchResponse,
  MangaBallChapterListResponse,
} from '../types/mangaball-api.types.js';
import { throttledFetch } from '../../../common/utils/throttled-fetch.util.js';
import { ImportService } from '../services/import.service.js';

/**
 * MangaBall stores licensed publishers' chapter "name" as the publisher brand
 * (e.g. "VIZ MEDIA", "MANGA PLUS", "MANGA UP!") because the original licensors
 * don't expose real chapter titles. We don't want those polluting our chapter
 * titles — they make the chapter list read like a publisher catalog. Returning
 * undefined lets the UI fall back to "Chapter {number}". Genuine titles are
 * either mixed-case ("Creating Sparks") or single-word punctuated ("BOOM!"),
 * so we only flag multi-word ALL-CAPS strings as publisher placeholders.
 */
/** Single-word ALL-CAPS filler tokens MangaBall sometimes drops in `name`
 *  for licensed content where the licensor exposes no real chapter title. */
const SINGLE_WORD_FILLERS = new Set([
  'SCAN',
  'SCANS',
  'SCANSLATION',
  'OFFICIAL',
  'RAW',
  'TRANSLATION',
]);

export function cleanChapterTitle(raw?: string): string | undefined {
  if (!raw) return undefined;
  const t = raw.trim();
  if (!t) return undefined;
  // Multi-word ALL-CAPS short string = publisher/scanlator brand
  // ("VIZ MEDIA", "MIST SCANS", "OFFICIAL TRANSLATION").
  if (/\s/.test(t) && /^[A-Z0-9 !+&\-:.]{2,30}$/.test(t)) return undefined;
  // Single-word ALL-CAPS fillers we've observed.
  if (SINGLE_WORD_FILLERS.has(t.toUpperCase())) return undefined;
  return t;
}

/**
 * MangaBall source adapter.
 *
 * Manages per-instance PHPSESSID + CSRF token (refreshed from a bootstrap
 * homepage GET). Cookie `show18PlusContent=true` is set when configured to
 * include NSFW titles in search results. Adapter is single-domain so the
 * cookie state is global to the instance.
 */
@Injectable()
export class MangaBallAdapter implements SourceAdapter, OnModuleInit {
  readonly source = ImportSource.MANGABALL;
  private readonly logger = new Logger(MangaBallAdapter.name);
  private readonly baseUrl: string;
  private readonly languages: string[];
  private readonly includeNsfw: boolean;

  private csrfToken: string | null = null;
  private phpSessId: string | null = null;
  private bootstrapPromise: Promise<void> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly importService: ImportService,
  ) {
    this.baseUrl = (
      this.config.get<string>('import.mangaball.baseUrl') ??
      'https://mangaball.net'
    ).replace(/\/+$/, '');
    this.languages = this.config.get<string[]>(
      'import.mangaball.languages',
    ) ?? ['en'];
    this.includeNsfw =
      this.config.get<boolean>('import.mangaball.includeNsfw') ?? false;
  }

  onModuleInit(): void {
    this.importService.registerAdapter(ImportSource.MANGABALL, this);
  }

  async searchManga(query: string): Promise<ExternalManga[]> {
    await this.ensureSession();

    // Primary: smart-search (handles typos, fewer empty results).
    const body = new URLSearchParams({ search_input: query.trim() });
    const smart = await this.postJson<MangaBallSmartSearchResponse>(
      '/api/v1/smart-search/search/',
      body,
    );
    const smartMangas = smart.data?.manga ?? [];

    let results = smartMangas.map((m) => ({
      slug: this.slugFromUrl(m.url),
      title: m.title,
      cover: m.img,
    }));

    // Fallback: advanced-search with language filter (only if smart returns nothing).
    if (results.length === 0) {
      const advBody = new URLSearchParams();
      advBody.append('search_input', query.trim());
      advBody.append('filters[sort]', '6'); // 6 = popular (per Mihon ext)
      advBody.append('filters[page]', '1');
      advBody.append('filters[contentRating]', 'any');
      advBody.append('filters[demographic]', 'any');
      advBody.append('filters[person]', 'any');
      advBody.append('filters[publicationYear]', '');
      advBody.append('filters[publicationStatus]', 'any');
      advBody.append('filters[tag_included_mode]', 'AND');
      advBody.append('filters[tag_excluded_mode]', 'OR');
      for (const lang of this.languages) {
        advBody.append('filters[translatedLanguage][]', lang);
      }
      const adv = await this.postJson<MangaBallAdvancedSearchResponse>(
        '/api/v1/title/search-advanced/',
        advBody,
      );
      results = (adv.data ?? []).map((m) => ({
        slug: this.slugFromUrl(m.url),
        title: m.name,
        cover: m.cover,
      }));
    }

    return results
      .filter((r) => r.slug)
      .map(
        (r): ExternalManga => ({
          externalId: r.slug,
          title: r.title,
          altTitles: [],
          coverUrl: r.cover,
          genres: [],
          themes: [],
          authors: [],
          artists: [],
          links: [],
        }),
      );
  }

  async fetchManga(externalId: string): Promise<ExternalManga> {
    await this.ensureSession();
    const html = await this.getHtml(`/title-detail/${externalId}/`);
    return this.parseTitleDetail(html, externalId);
  }

  /**
   * Paginated bulk listing — goes straight to advanced-search with the
   * configured language filter. Used by mangaball-import.ts bulk mode.
   *
   * @param page  MangaBall page number (1-based)
   * @param sort  MangaBall sort enum: 0=latest, 6=popular (matches Mihon)
   */
  async listPage(
    page: number,
    sort = 6,
  ): Promise<
    { slug: string; title: string; cover: string; hasNext: boolean }[]
  > {
    await this.ensureSession();
    const body = new URLSearchParams();
    body.append('search_input', '');
    body.append('filters[sort]', String(sort));
    body.append('filters[page]', String(page));
    body.append('filters[contentRating]', 'any');
    body.append('filters[demographic]', 'any');
    body.append('filters[person]', 'any');
    body.append('filters[publicationYear]', '');
    body.append('filters[publicationStatus]', 'any');
    body.append('filters[tag_included_mode]', 'AND');
    body.append('filters[tag_excluded_mode]', 'OR');
    for (const lang of this.languages) {
      body.append('filters[translatedLanguage][]', lang);
    }
    const res = await this.postJson<MangaBallAdvancedSearchResponse>(
      '/api/v1/title/search-advanced/',
      body,
    );
    const items = (res.data ?? [])
      .map((m) => ({
        slug: this.slugFromUrl(m.url),
        title: m.name,
        cover: m.cover,
      }))
      .filter((m) => m.slug);
    const hasNext =
      (res.pagination?.current_page ?? page) < (res.pagination?.last_page ?? 0);
    return items.map((m) => ({ ...m, hasNext }));
  }

  /**
   * Recently-updated-chapter feed — backs the public /recently-updated-chapter/
   * page. Returns titles whose most recent chapter publication is the freshest
   * across the whole catalog (12 per page; total ~90k pages). Used by the
   * hourly cron to catch new chapter releases regardless of which title they
   * belong to — sort=0 on advanced-search returns "latest-created TITLES"
   * which on this site changes far slower than chapter releases do.
   */
  async listRecentlyUpdatedChapter(
    page: number,
  ): Promise<
    { slug: string; title: string; cover: string; hasNext: boolean }[]
  > {
    await this.ensureSession();
    const body = new URLSearchParams();
    body.append('search_type', 'getRecentlyUpdatedChapter');
    body.append('page', String(page));
    const res = await this.postJson<MangaBallAdvancedSearchResponse>(
      '/api/v1/title/search/',
      body,
    );
    const items = (res.data ?? [])
      .map((m) => ({
        slug: this.slugFromUrl(m.url),
        title: m.name,
        cover: m.cover,
      }))
      .filter((m) => m.slug);
    const hasNext =
      (res.pagination?.current_page ?? page) < (res.pagination?.last_page ?? 0);
    return items.map((m) => ({ ...m, hasNext }));
  }

  async fetchChapters(
    externalId: string,
    lang = 'en',
    _page = 1,
  ): Promise<ExternalChapter[]> {
    await this.ensureSession();

    const titleId = this.titleIdFromSlug(externalId);
    if (!titleId) {
      throw new BadRequestException(
        `MangaBall slug missing hex title_id suffix: ${externalId}`,
      );
    }

    const body = new URLSearchParams({ title_id: titleId });
    const res = await this.postJson<MangaBallChapterListResponse>(
      '/api/v1/chapter/chapter-listing-by-title-id/',
      body,
    );

    const wantedLang = lang || this.languages[0] || 'en';
    // First-seen-wins dedup: MangaBall sometimes lists the same chapter from
    // multiple scanlator groups. We take the first translation in listing order.
    const seen = new Set<number>();
    const out: ExternalChapter[] = [];
    for (const container of res.ALL_CHAPTERS ?? []) {
      for (const t of container.translations ?? []) {
        if (t.language !== wantedLang) continue;
        if (seen.has(container.number_float)) continue;
        seen.add(container.number_float);
        const rawTitle = t.name?.trim() || container.title?.trim();
        out.push({
          externalId: t.id,
          number: container.number_float,
          title: cleanChapterTitle(rawTitle),
          volume: t.volume > 0 ? String(t.volume) : undefined,
          language: t.language,
          publishedAt: this.toIsoDate(t.date),
          groups: t.group?.name
            ? [{ externalId: t.group._id, name: t.group.name }]
            : undefined,
        });
        break; // next chapter container
      }
    }
    return out;
  }


  async fetchChapterImages(
    chapterExternalId: string,
  ): Promise<ExternalChapterImage[]> {
    await this.ensureSession();
    const html = await this.getHtml(`/chapter-detail/${chapterExternalId}/`);

    // Inline: const chapterImages = JSON.parse(`["url", "url", ...]`);
    const match = html.match(
      /const\s+chapterImages\s*=\s*JSON\.parse\(`([^`]+)`\)/,
    );
    if (!match) {
      throw new BadRequestException(
        `MangaBall chapter ${chapterExternalId}: chapterImages not found in HTML`,
      );
    }

    let urls: string[];
    try {
      urls = JSON.parse(match[1]) as string[];
    } catch (err) {
      throw new BadRequestException(
        `MangaBall chapter ${chapterExternalId}: chapterImages JSON parse failed: ${(err as Error).message}`,
      );
    }

    return urls.map((url, idx) => ({ url, pageNumber: idx + 1 }));
  }

  // ─── HTML parsing ──────────────────────────────────────────────

  private parseTitleDetail(html: string, slug: string): ExternalManga {
    const doc = parseHtml(html);

    const title =
      doc.querySelector('#comicDetail h6')?.text.trim() ||
      doc.querySelector('title')?.text?.split(' Online Free')[0]?.trim() ||
      slug;

    const coverUrl =
      doc.querySelector('img.featured-cover')?.getAttribute('src') ?? undefined;

    const description =
      doc.querySelector('#descriptionContent p')?.text?.trim() || undefined;

    const altTitles = (
      doc.querySelector('div.alternate-name-container')?.text ?? ''
    )
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);

    const genres = doc
      .querySelectorAll('#comicDetail span[data-tag-id]')
      .map((el) => el.text.trim())
      .filter(Boolean);

    const authors = doc
      .querySelectorAll('#comicDetail span[data-person-id]')
      .map((el) => el.text.trim())
      .filter(Boolean);

    const statusText = doc.querySelector('span.badge-status')?.text.trim();
    const status = this.normalizeStatus(statusText);

    const flagSrc = doc
      .querySelector('#featuredComicsCarousel img[src*="/flags/"]')
      ?.getAttribute('src');
    const type = this.normalizeType(flagSrc);

    // NSFW: presence of an 18+ badge / NSFW tag class.
    const isNsfw =
      doc.querySelector(
        '.badge-18plus, .badge-adult, span.nsfw, [data-content-rating="18plus"]',
      ) !== null ||
      genres.some((g) =>
        /^(hentai|adult|smut|mature|nsfw|18\+|erotica)$/i.test(g),
      );

    return {
      externalId: slug,
      title,
      altTitles,
      description,
      coverUrl,
      status,
      type,
      contentRating: isNsfw ? 'pornographic' : 'safe',
      genres,
      themes: [],
      authors,
      artists: [],
      links: [
        { type: 'mangaball', url: `${this.baseUrl}/title-detail/${slug}/` },
      ],
    };
  }

  private normalizeStatus(text?: string): ExternalManga['status'] {
    switch ((text ?? '').toLowerCase()) {
      case 'ongoing':
        return 'ongoing';
      case 'completed':
        return 'completed';
      case 'hiatus':
        return 'hiatus';
      case 'cancelled':
      case 'canceled':
        return 'cancelled';
      case 'dropped':
        return 'dropped';
      default:
        return 'ongoing';
    }
  }

  private normalizeType(flagSrc?: string | null): ExternalManga['type'] {
    if (!flagSrc) return 'manga';
    if (flagSrc.includes('/jp')) return 'manga';
    if (flagSrc.includes('/kr')) return 'manhwa';
    if (flagSrc.includes('/cn')) return 'manhua';
    return 'manga';
  }

  // ─── HTTP plumbing ─────────────────────────────────────────────

  /**
   * Capture PHPSESSID + CSRF token from a homepage GET. Guarded by a single
   * inflight promise so concurrent first calls don't double-fetch.
   */
  private async ensureSession(): Promise<void> {
    if (this.csrfToken && this.phpSessId) return;
    if (this.bootstrapPromise) return this.bootstrapPromise;
    this.bootstrapPromise = this.bootstrapSession().finally(() => {
      this.bootstrapPromise = null;
    });
    return this.bootstrapPromise;
  }

  private async bootstrapSession(): Promise<void> {
    const html = await this.getHtml('/');
    const csrf = html.match(
      /<meta\s+name=["']csrf-token["']\s+content=["']([^"']+)["']/i,
    );
    if (!csrf) {
      throw new BadRequestException(
        'MangaBall bootstrap: csrf-token meta not found',
      );
    }
    this.csrfToken = csrf[1];
    if (!this.phpSessId) {
      this.logger.warn(
        'MangaBall bootstrap: PHPSESSID not captured from set-cookie — API calls may fail',
      );
    }
  }

  private async refreshCsrf(): Promise<void> {
    this.csrfToken = null;
    this.phpSessId = null;
    await this.ensureSession();
  }

  private cookieHeader(): string {
    const parts: string[] = [];
    if (this.phpSessId) parts.push(`PHPSESSID=${this.phpSessId}`);
    parts.push(`show18PlusContent=${this.includeNsfw ? 'true' : 'false'}`);
    return parts.join('; ');
  }

  private captureSetCookie(res: Response): void {
    const getter = (res.headers as any).getSetCookie?.bind(res.headers);
    const cookies: string[] = getter ? getter() : [];
    if (!cookies.length) {
      const raw = res.headers.get('set-cookie');
      if (raw) cookies.push(raw);
    }
    for (const c of cookies) {
      const m = c.match(/^PHPSESSID=([^;]+)/);
      if (m) this.phpSessId = m[1];
    }
  }

  private commonHeaders(
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Referer: `${this.baseUrl}/`,
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: this.cookieHeader(),
      ...extra,
    };
  }

  private async getHtml(path: string): Promise<string> {
    const res = await throttledFetch(`${this.baseUrl}${path}`, {
      jitter: [200, 600],
      headers: this.commonHeaders({ Accept: 'text/html,*/*;q=0.8' }),
    });
    this.captureSetCookie(res);
    if (!res.ok) {
      throw new BadRequestException(
        `MangaBall GET ${path} → ${res.status} ${res.statusText}`,
      );
    }
    return res.text();
  }

  private async postJson<T>(
    path: string,
    body: URLSearchParams,
    retried = false,
  ): Promise<T> {
    if (!this.csrfToken) await this.ensureSession();
    const res = await throttledFetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      jitter: [200, 600],
      body,
      headers: this.commonHeaders({
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-TOKEN': this.csrfToken ?? '',
      }),
    });
    this.captureSetCookie(res);
    if (res.status === 403 && !retried) {
      this.logger.warn(`MangaBall ${path} → 403, refreshing CSRF and retrying`);
      await this.refreshCsrf();
      return this.postJson<T>(path, body, true);
    }
    if (!res.ok) {
      throw new BadRequestException(
        `MangaBall POST ${path} → ${res.status} ${res.statusText}`,
      );
    }
    return (await res.json()) as T;
  }

  // ─── Helpers ───────────────────────────────────────────────────

  private slugFromUrl(url: string): string {
    // MangaBall search returns either "/title-detail/{slug}/" or absolute URL.
    const m = url.match(/title-detail\/([^/]+)/);
    return m ? m[1] : '';
  }

  /** title_id is the trailing hex ObjectId segment of the slug (24 hex chars). */
  private titleIdFromSlug(slug: string): string | null {
    const m = slug.match(/([a-f0-9]{24})$/i);
    return m ? m[1] : null;
  }

  private toIsoDate(raw?: string): string | undefined {
    if (!raw) return undefined;
    // MangaBall returns "YYYY-MM-DD HH:mm:ss" (UTC assumed).
    const iso = raw.replace(' ', 'T') + 'Z';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  }
}
