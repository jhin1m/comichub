/**
 * Local validation script — exercises MangaBallAdapter end-to-end without
 * spinning up the NestJS container or touching the DB.
 *
 * Usage:
 *   pnpm tsx src/scripts/mangaball-test-crawl.ts <mangaball-url-or-slug> [maxChapters]
 *
 * Examples:
 *   pnpm tsx src/scripts/mangaball-test-crawl.ts \
 *     https://mangaball.net/title-detail/ninja-royale-the-mightiest-ninja-across-time-6a02bf29cc290f70b8ad50da/ 5
 *
 *   pnpm tsx src/scripts/mangaball-test-crawl.ts ninja-royale-...6a02bf29cc290f70b8ad50da 3
 *
 * Outputs (to stdout):
 *   1. manga metadata (fetchManga)
 *   2. chapter list summary (fetchChapters, English)
 *   3. first N chapters with page-image URLs (fetchChapterImages)
 *
 * Does NOT write to the DB. Safe to run repeatedly.
 */
import 'dotenv/config';
import type { ConfigService } from '@nestjs/config';
import { MangaBallAdapter } from '@/modules/import/adapters/mangaball.adapter.js';
import type { ImportService } from '@/modules/import/services/import.service.js';

function parseArgs(): { slug: string; maxChapters: number } {
  const arg = process.argv[2];
  if (!arg) {
    console.error(
      'usage: tsx src/scripts/mangaball-test-crawl.ts <url-or-slug> [maxChapters]',
    );
    process.exit(1);
  }
  const maxChapters = parseInt(process.argv[3] ?? '5', 10);
  const m = arg.match(/title-detail\/([^/?#]+)/);
  return { slug: m ? m[1] : arg.replace(/\/+$/, ''), maxChapters };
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

// Stub ImportService — onModuleInit only calls registerAdapter; we skip lifecycle.
const stubImportService = {
  registerAdapter: () => {},
} as unknown as ImportService;

function header(label: string): void {
  console.log(`\n${'━'.repeat(60)}\n${label}\n${'━'.repeat(60)}`);
}

async function main(): Promise<void> {
  const { slug, maxChapters } = parseArgs();
  const adapter = new MangaBallAdapter(makeConfig(), stubImportService);

  header(`Test crawl — slug: ${slug} — maxChapters: ${maxChapters}`);

  // 1. Manga metadata
  header('1. fetchManga(slug)');
  const manga = await adapter.fetchManga(slug);
  console.log(
    JSON.stringify(
      {
        externalId: manga.externalId,
        title: manga.title,
        altTitles: manga.altTitles?.slice(0, 5),
        coverUrl: manga.coverUrl,
        status: manga.status,
        type: manga.type,
        contentRating: manga.contentRating,
        genres: manga.genres,
        authors: manga.authors,
        description:
          manga.description?.slice(0, 200) +
          (manga.description && manga.description.length > 200 ? '…' : ''),
        links: manga.links,
      },
      null,
      2,
    ),
  );

  // 2. Chapter list
  header('2. fetchChapters(slug, "en")');
  const chapters = await adapter.fetchChapters(slug, 'en', 1);
  console.log(`  total en-language chapters: ${chapters.length}`);
  console.log(
    `  first 5: ${chapters
      .slice(0, 5)
      .map((c) => `#${c.number} (${c.externalId})`)
      .join(', ')}`,
  );

  // 3. Page images for first N chapters
  header(`3. fetchChapterImages — first ${maxChapters} chapter(s)`);
  // Pick lowest chapter numbers (ascending) for deterministic test.
  const sorted = [...chapters].sort((a, b) => a.number - b.number);
  const sample = sorted.slice(0, maxChapters);

  let totalImages = 0;
  for (const ch of sample) {
    const images = await adapter.fetchChapterImages(ch.externalId);
    totalImages += images.length;
    console.log(
      `  Ch.${ch.number} [${ch.externalId}] → ${images.length} pages`,
    );
    if (images.length > 0) {
      console.log(`    page 1: ${images[0].url}`);
      console.log(
        `    page ${images.length}: ${images[images.length - 1].url}`,
      );
    }
  }

  header('SUMMARY');
  console.log(
    JSON.stringify(
      {
        slug,
        title: manga.title,
        totalEnglishChapters: chapters.length,
        chaptersSampled: sample.length,
        totalPagesAcrossSample: totalImages,
        contentRating: manga.contentRating,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('\nFAILED:', err);
  process.exit(1);
});
