/**
 * MangaBall single-title import CLI — runs the same code path as the
 * runtime /api/v1/import/* endpoints but standalone (no auth needed).
 *
 * Usage (inside backend container, via deploy/run-import.sh):
 *   ./deploy/run-import.sh mangaball <url-or-slug> [lang]
 *
 * Local dev:
 *   pnpm tsx src/scripts/mangaball-import.ts <url-or-slug> [lang]
 *
 * Examples:
 *   mangaball "https://mangaball.net/title-detail/ninja-royale-the-mightiest-ninja-across-time-6a02bf29cc290f70b8ad50da/"
 *   mangaball ninja-royale-the-mightiest-ninja-across-time-6a02bf29cc290f70b8ad50da
 *   mangaball <slug> en
 *
 * Writes: manga row + mangaSources + taxonomy + chapter rows + chapterImages.
 * Idempotent: re-runs upsert; existing manga is detected via mangaSources lookup.
 */
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '@/app.module.js';
import { ImportService } from '@/modules/import/services/import.service.js';
import { ImportSource } from '@/modules/import/types/import-source.enum.js';

function parseSlug(raw: string): string {
  const m = raw.match(/title-detail\/([^/?#]+)/);
  return m ? m[1] : raw.replace(/\/+$/, '');
}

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

  const start = Date.now();
  console.log(`[mangaball-import] booting Nest context...`);
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const svc = app.get(ImportService);
    console.log(`[mangaball-import] target slug=${slug} lang=${lang}`);

    const m = await svc.importManga(ImportSource.MANGABALL, slug);
    console.log(
      `[mangaball-import] manga ${m.created ? 'CREATED' : 'EXISTS'} mangaId=${m.mangaId} slug=${m.slug}`,
    );

    const ch = await svc.importChapters(m.mangaId, lang);
    console.log(
      `[mangaball-import] chapters=${ch.chaptersImported} images=${ch.imagesImported}`,
    );

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[mangaball-import] DONE in ${elapsed}s`);
  } finally {
    await app.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[mangaball-import] FAILED:', err);
    process.exit(1);
  });
