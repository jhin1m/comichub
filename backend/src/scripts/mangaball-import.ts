/**
 * MangaBall single-title import CLI.
 *
 * Bypasses NestFactory.createApplicationContext (which fails to wire
 * deps like JwtService outside HTTP boot) — instantiates the adapter
 * and ImportMappingService directly against the same Drizzle client.
 *
 * Usage (inside backend container, via deploy/run-import.sh):
 *   ./deploy/run-import.sh mangaball <url-or-slug> [lang]
 *
 * Local dev:
 *   pnpm tsx src/scripts/mangaball-import.ts <url-or-slug> [lang]
 *
 * Writes: manga row + mangaSources + taxonomy + chapters + chapterImages.
 * Idempotent: re-runs upsert; existing rows detected via mangaSources/chapterSources.
 */
import 'dotenv/config';
import type { ConfigService } from '@nestjs/config';
import { db, sqlClient } from './import-utils.js';
import { MangaBallAdapter } from '@/modules/import/adapters/mangaball.adapter.js';
import { ImportMappingService } from '@/modules/import/services/import-mapping.service.js';
import { ImportSource } from '@/modules/import/types/import-source.enum.js';
import type { ImportService } from '@/modules/import/services/import.service.js';
import type { DrizzleDB } from '@/database/drizzle.provider.js';
import { bumpMangaOnChapterRelease } from '@/modules/manga/utils/manga-chapter-release.util.js';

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

async function main(): Promise<void> {
  const raw = process.argv[2];
  if (!raw) {
    console.error(
      'usage: tsx src/scripts/mangaball-import.ts <url-or-slug> [lang=en]',
    );
    process.exit(1);
  }
  const slug = parseSlug(raw);
  const lang = process.argv[3] ?? 'en';

  const adapter = new MangaBallAdapter(makeConfig(), stubImportService);
  const mapping = new ImportMappingService(db as unknown as DrizzleDB);

  const start = Date.now();
  console.log(`[mangaball-import] slug=${slug} lang=${lang}`);

  console.log(`[mangaball-import] fetch manga metadata...`);
  const ext = await adapter.fetchManga(slug);
  console.log(
    `[mangaball-import]   title="${ext.title}" status=${ext.status} type=${ext.type} genres=${ext.genres?.length ?? 0} alt=${ext.altTitles?.length ?? 0}`,
  );

  console.log(`[mangaball-import] upsert manga row...`);
  const m = await mapping.upsertManga(ext, ImportSource.MANGABALL);
  console.log(
    `[mangaball-import]   mangaId=${m.mangaId} slug=${m.slug} ${m.created ? 'CREATED' : 'EXISTS'}`,
  );

  console.log(`[mangaball-import] fetch chapter list...`);
  const chapters = await adapter.fetchChapters(slug, lang, 1);
  console.log(`[mangaball-import]   ${chapters.length} chapters (lang=${lang})`);

  console.log(`[mangaball-import] upsert chapters...`);
  const chResults = await mapping.upsertChapters(
    m.mangaId,
    chapters,
    ImportSource.MANGABALL,
  );
  const newCh = chResults.filter((r) => r.isNew);
  console.log(
    `[mangaball-import]   new=${newCh.length} existing=${chResults.length - newCh.length}`,
  );

  let totalImages = 0;
  let imageFailures = 0;
  for (const r of newCh) {
    try {
      const images = await adapter.fetchChapterImages(r.externalId);
      const n = await mapping.insertChapterImages(r.chapterId, images);
      totalImages += n;
      console.log(
        `[mangaball-import]   chapter ${r.externalId} → ${n} images`,
      );
    } catch (err) {
      imageFailures++;
      console.warn(
        `[mangaball-import]   chapter ${r.externalId} FAILED: ${(err as Error).message}`,
      );
    }
  }

  if (newCh.length > 0) {
    await bumpMangaOnChapterRelease(db as unknown as DrizzleDB, m.mangaId);
    console.log(`[mangaball-import] bumped chaptersCount/lastChapterId/chapterUpdatedAt`);
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(
    `[mangaball-import] DONE in ${elapsed}s — manga=${m.created ? 'CREATED' : 'EXISTS'} mangaId=${m.mangaId} chapters_new=${newCh.length} images=${totalImages} image_failures=${imageFailures}`,
  );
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
