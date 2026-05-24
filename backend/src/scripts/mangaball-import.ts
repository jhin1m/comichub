/**
 * MangaBall import CLI.
 *
 * Modes:
 *   Single-title:  mangaball-import.ts <url-or-slug> [lang]
 *   Paginated:     mangaball-import.ts --from N --to M [--lang en] [--sort 6]
 *   Recent-chapter: mangaball-import.ts --recent --from 1 --to N [--lang en]
 *
 * Bypasses NestFactory (which fails to wire JwtService outside HTTP boot) —
 * instantiates MangaBallAdapter + ImportMappingService directly against the
 * same Drizzle client used by import-utils.
 *
 * Paginated mode iterates MangaBall's advanced-search (sort=6=popular by
 * default, language-filtered). Recent-chapter mode iterates the
 * `/recently-updated-chapter/` feed which is keyed off the latest chapter
 * release per title — the right feed for hourly incremental crons since
 * sort=0 on advanced-search is "latest-created TITLES" and rarely shifts.
 * Per-title failures are logged and skipped; the run continues.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import type { ConfigService } from '@nestjs/config';
import {
  db,
  sqlClient,
  schema,
  eq,
  and,
  flag,
  hasFlag,
} from './import-utils.js';
import { MangaBallAdapter } from '@/modules/import/adapters/mangaball.adapter.js';
import { ImportMappingService } from '@/modules/import/services/import-mapping.service.js';
import { ImportSource } from '@/modules/import/types/import-source.enum.js';
import type { ImportService } from '@/modules/import/services/import.service.js';
import type { DrizzleDB } from '@/database/drizzle.provider.js';
import type {
  ExternalManga,
  ExternalLink,
} from '@/modules/import/types/external-manga.types.js';
import { bumpMangaOnChapterRelease } from '@/modules/manga/utils/manga-chapter-release.util.js';
import {
  resolveMangaBakaCover,
  type ResolveCoverResult,
} from './mangabaka-cover-resolver.js';

function parseSlug(raw: string): string {
  const m = raw.match(/title-detail\/([^/?#]+)/);
  return m ? m[1] : raw.replace(/\/+$/, '');
}

function makeConfig(): ConfigService {
  const map: Record<string, unknown> = {
    'import.mangaball.baseUrl':
      process.env.MANGABALL_BASE_URL || 'https://mangaball.net',
    'import.mangaball.languages': (process.env.MANGABALL_LANGUAGES || 'en')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    'import.mangaball.includeNsfw': process.env.MANGABALL_INCLUDE_NSFW === '1',
  };
  return { get: <T = unknown>(key: string) => map[key] as T } as ConfigService;
}

const stubImportService = {
  registerAdapter: () => {},
} as unknown as ImportService;

interface TitleStats {
  slug: string;
  mangaId: number;
  created: boolean;
  chaptersNew: number;
  images: number;
  imageFailures: number;
  elapsedMs: number;
  coverSource: 'mb' | 'mangaball' | 'none';
}

/**
 * Idempotency check: if this MangaBall externalId already maps to a manga
 * that has a `mangabaka` secondary mapping, reuse the stored cover instead
 * of re-hitting the MangaBaka API. Keeps bulk re-runs cheap.
 */
async function lookupExistingMangaBakaCover(
  slug: string,
): Promise<ResolveCoverResult | null> {
  const [mb] = await db
    .select({ mangaId: schema.mangaSources.mangaId })
    .from(schema.mangaSources)
    .where(
      and(
        eq(schema.mangaSources.source, ImportSource.MANGABALL),
        eq(schema.mangaSources.externalId, slug),
      ),
    )
    .limit(1);
  if (!mb) return null;

  const [mbk] = await db
    .select({ externalId: schema.mangaSources.externalId })
    .from(schema.mangaSources)
    .where(
      and(
        eq(schema.mangaSources.source, ImportSource.MANGABAKA),
        eq(schema.mangaSources.mangaId, mb.mangaId),
      ),
    )
    .limit(1);
  if (!mbk) return null;

  const [m] = await db
    .select({ cover: schema.manga.cover })
    .from(schema.manga)
    .where(eq(schema.manga.id, mb.mangaId))
    .limit(1);

  const parsedId = Number(mbk.externalId);
  return {
    coverUrl: m?.cover ?? null,
    source: 'mangabaka',
    mangabakaId: Number.isFinite(parsedId) ? parsedId : undefined,
  };
}

/** Merge MangaBaka links into the MangaBall payload, dedup by type. */
function mergeLinks(
  existing: ExternalLink[],
  extra: ExternalLink[],
): ExternalLink[] {
  const seen = new Set(existing.map((l) => l.type));
  const merged = [...existing];
  for (const l of extra) {
    if (!seen.has(l.type)) {
      merged.push(l);
      seen.add(l.type);
    }
  }
  return merged;
}

async function resolveCoverForImport(
  slug: string,
  ext: ExternalManga,
): Promise<ResolveCoverResult> {
  const cached = await lookupExistingMangaBakaCover(slug);
  if (cached?.coverUrl) return cached;
  return resolveMangaBakaCover({
    title: ext.title,
    year: ext.year ?? null,
    type: ext.type ?? null,
    fallbackCover: ext.coverUrl ?? null,
  });
}

async function importTitle(
  adapter: MangaBallAdapter,
  mapping: ImportMappingService,
  slug: string,
  lang: string,
  prefix = '[mangaball-import]',
): Promise<TitleStats> {
  const start = Date.now();

  const ext = await adapter.fetchManga(slug);

  // Swap MangaBall cover for MangaBaka's stable imgproxy URL when possible.
  const resolved = await resolveCoverForImport(slug, ext);
  ext.coverUrl = resolved.coverUrl ?? undefined;
  if (resolved.links?.length) {
    ext.links = mergeLinks(ext.links, resolved.links);
  }

  const m = await mapping.upsertManga(ext, ImportSource.MANGABALL);

  // Persist the MangaBaka secondary mapping so the next run hits the
  // idempotency fast-path instead of calling the API again.
  if (resolved.source === 'mangabaka' && resolved.mangabakaId != null) {
    await db
      .insert(schema.mangaSources)
      .values({
        mangaId: m.mangaId,
        source: ImportSource.MANGABAKA,
        externalId: String(resolved.mangabakaId),
        lastSyncedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  const chapters = await adapter.fetchChapters(slug, lang, 1);
  const chResults = await mapping.upsertChapters(
    m.mangaId,
    chapters,
    ImportSource.MANGABALL,
  );
  const newCh = chResults.filter((r) => r.isNew);

  let totalImages = 0;
  let imageFailures = 0;
  for (const r of newCh) {
    try {
      const images = await adapter.fetchChapterImages(r.externalId);
      const n = await mapping.insertChapterImages(r.chapterId, images);
      totalImages += n;
    } catch (err) {
      imageFailures++;
      console.warn(
        `${prefix}   ch=${r.externalId} image FAIL: ${(err as Error).message}`,
      );
    }
  }

  if (newCh.length > 0) {
    await bumpMangaOnChapterRelease(db as unknown as DrizzleDB, m.mangaId);
  }

  const elapsedMs = Date.now() - start;
  const coverSource: TitleStats['coverSource'] =
    resolved.source === 'mangabaka' ? 'mb' : resolved.source;
  return {
    slug,
    mangaId: m.mangaId,
    created: m.created,
    chaptersNew: newCh.length,
    images: totalImages,
    imageFailures,
    elapsedMs,
    coverSource,
  };
}

async function runSingle(slug: string, lang: string): Promise<void> {
  const adapter = new MangaBallAdapter(makeConfig(), stubImportService);
  const mapping = new ImportMappingService(db as unknown as DrizzleDB);

  console.log(`[mangaball-import] mode=single slug=${slug} lang=${lang}`);
  const stats = await importTitle(adapter, mapping, slug, lang);
  console.log(
    `[mangaball-import] DONE in ${(stats.elapsedMs / 1000).toFixed(1)}s — ` +
      `${stats.created ? 'CREATED' : 'EXISTS'} mangaId=${stats.mangaId} ` +
      `chapters_new=${stats.chaptersNew} images=${stats.images} ` +
      `image_failures=${stats.imageFailures} cover=${stats.coverSource}`,
  );
}

type BulkMode = 'advanced-search' | 'recently-updated-chapter';

async function runBulk(
  fromPage: number,
  toPage: number,
  lang: string,
  mode: BulkMode,
  sort: number,
): Promise<void> {
  const adapter = new MangaBallAdapter(makeConfig(), stubImportService);
  const mapping = new ImportMappingService(db as unknown as DrizzleDB);

  const lister =
    mode === 'recently-updated-chapter'
      ? (page: number) => adapter.listRecentlyUpdatedChapter(page)
      : (page: number) => adapter.listPage(page, sort);
  const modeLabel =
    mode === 'recently-updated-chapter'
      ? 'recent-chapter'
      : `bulk sort=${sort}`;

  console.log(
    `[mangaball-import] mode=${modeLabel} pages=${fromPage}-${toPage} lang=${lang}`,
  );

  const totals = {
    pages: 0,
    titles: 0,
    created: 0,
    existed: 0,
    chapters: 0,
    images: 0,
    titleFailures: 0,
    imageFailures: 0,
  };
  const overallStart = Date.now();

  for (let page = fromPage; page <= toPage; page++) {
    console.log(`\n[mangaball-import] --- page ${page}/${toPage} ---`);
    let items: Awaited<ReturnType<typeof lister>>;
    try {
      items = await lister(page);
    } catch (err) {
      console.warn(
        `[mangaball-import] page ${page} listing FAILED: ${(err as Error).message}`,
      );
      continue;
    }
    totals.pages++;
    console.log(`[mangaball-import] page ${page}: ${items.length} titles`);
    if (items.length === 0) {
      console.log(`[mangaball-import] no more titles; stopping early`);
      break;
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const tag = `p${page}/${i + 1}:${item.slug.slice(-24)}`;
      try {
        const stats = await importTitle(
          adapter,
          mapping,
          item.slug,
          lang,
          `[mangaball-import] ${tag}`,
        );
        totals.titles++;
        if (stats.created) totals.created++;
        else totals.existed++;
        totals.chapters += stats.chaptersNew;
        totals.images += stats.images;
        totals.imageFailures += stats.imageFailures;
        console.log(
          `[mangaball-import] ${tag} ${stats.created ? 'NEW ' : 'EXST'} ` +
            `id=${stats.mangaId} ch+=${stats.chaptersNew} img=${stats.images} ` +
            `imgFail=${stats.imageFailures} cover=${stats.coverSource} ` +
            `t=${(stats.elapsedMs / 1000).toFixed(1)}s`,
        );
      } catch (err) {
        totals.titleFailures++;
        console.warn(
          `[mangaball-import] ${tag} TITLE FAIL: ${(err as Error).message}`,
        );
      }
    }
  }

  const elapsedMin = ((Date.now() - overallStart) / 60000).toFixed(1);
  console.log(
    `\n[mangaball-import] BULK DONE in ${elapsedMin}m — pages=${totals.pages} ` +
      `titles=${totals.titles} (created=${totals.created} existed=${totals.existed}) ` +
      `chapters=${totals.chapters} images=${totals.images} ` +
      `title_failures=${totals.titleFailures} image_failures=${totals.imageFailures}`,
  );
}

async function runSlugsFromFile(path: string, lang: string): Promise<void> {
  const slugs = readFileSync(path, 'utf8')
    .split('\n')
    .map((s) => parseSlug(s.trim()))
    .filter((s) => s.length > 0 && !s.startsWith('#'));

  const adapter = new MangaBallAdapter(makeConfig(), stubImportService);
  const mapping = new ImportMappingService(db as unknown as DrizzleDB);

  console.log(
    `[mangaball-import] mode=slugs-file file=${path} slugs=${slugs.length} lang=${lang}`,
  );

  const totals = {
    titles: 0,
    created: 0,
    existed: 0,
    chapters: 0,
    images: 0,
    titleFailures: 0,
    imageFailures: 0,
  };
  const start = Date.now();

  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i];
    const tag = `${i + 1}/${slugs.length}:${slug.slice(-24)}`;
    try {
      const stats = await importTitle(
        adapter,
        mapping,
        slug,
        lang,
        `[mangaball-import] ${tag}`,
      );
      totals.titles++;
      if (stats.created) totals.created++;
      else totals.existed++;
      totals.chapters += stats.chaptersNew;
      totals.images += stats.images;
      totals.imageFailures += stats.imageFailures;
      console.log(
        `[mangaball-import] ${tag} ${stats.created ? 'NEW ' : 'EXST'} ` +
          `id=${stats.mangaId} ch+=${stats.chaptersNew} img=${stats.images} ` +
          `imgFail=${stats.imageFailures} cover=${stats.coverSource} ` +
          `t=${(stats.elapsedMs / 1000).toFixed(1)}s`,
      );
    } catch (err) {
      totals.titleFailures++;
      console.warn(
        `[mangaball-import] ${tag} TITLE FAIL: ${(err as Error).message}`,
      );
    }
  }

  const elapsedMin = ((Date.now() - start) / 60000).toFixed(1);
  console.log(
    `\n[mangaball-import] SLUGS-FILE DONE in ${elapsedMin}m — ` +
      `titles=${totals.titles} (created=${totals.created} existed=${totals.existed}) ` +
      `chapters=${totals.chapters} images=${totals.images} ` +
      `title_failures=${totals.titleFailures} image_failures=${totals.imageFailures}`,
  );
}

async function main(): Promise<void> {
  if (hasFlag('slugs-file')) {
    const path = flag('slugs-file', '');
    const lang = flag('lang', 'en');
    if (!path) {
      console.error('--slugs-file requires a path');
      process.exit(1);
    }
    await runSlugsFromFile(path, lang);
    return;
  }

  const isBulk = hasFlag('from') || hasFlag('to') || hasFlag('recent');

  if (isBulk) {
    const fromPage = parseInt(flag('from', '1'), 10);
    const toPage = parseInt(flag('to', String(fromPage)), 10);
    const lang = flag('lang', 'en');
    const sort = parseInt(flag('sort', '6'), 10); // 6 = popular
    const mode: BulkMode = hasFlag('recent')
      ? 'recently-updated-chapter'
      : 'advanced-search';
    if (
      !Number.isFinite(fromPage) ||
      !Number.isFinite(toPage) ||
      fromPage < 1 ||
      toPage < fromPage
    ) {
      console.error(
        'invalid --from/--to (need positive integers with from <= to)',
      );
      process.exit(1);
    }
    await runBulk(fromPage, toPage, lang, mode, sort);
    return;
  }

  const raw = process.argv[2];
  if (!raw || raw.startsWith('--')) {
    console.error(
      'usage:\n' +
        '  single: tsx src/scripts/mangaball-import.ts <url-or-slug> [lang=en]\n' +
        '  bulk:   tsx src/scripts/mangaball-import.ts --from N --to M [--lang en] [--sort 6]\n' +
        '  recent: tsx src/scripts/mangaball-import.ts --recent --from 1 --to 5 [--lang en]',
    );
    process.exit(1);
  }
  const slug = parseSlug(raw);
  const lang =
    process.argv[3] && !process.argv[3].startsWith('--')
      ? process.argv[3]
      : 'en';
  await runSingle(slug, lang);
}

main()
  .then(async () => {
    await sqlClient.end({ timeout: 5 });
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('[mangaball-import] FAILED:', err);
    await sqlClient.end({ timeout: 5 }).catch(() => {});
    process.exit(1);
  });
