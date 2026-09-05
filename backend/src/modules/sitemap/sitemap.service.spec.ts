import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SitemapService } from './sitemap.service.js';
import { DRIZZLE } from '../../database/drizzle.provider.js';

// The service writes real files on every run — stub the filesystem so the test
// only exercises the string building, not disk I/O.
const writeFile = vi.fn().mockResolvedValue(undefined);
const mkdir = vi.fn().mockResolvedValue(undefined);
vi.mock('fs/promises', () => ({
  writeFile: (...args: unknown[]) => writeFile(...args),
  mkdir: (...args: unknown[]) => mkdir(...args),
}));

/**
 * Minimal Drizzle double: `db.select().from().where().limit()` resolves to rows.
 *
 * The awaitable `then` lives on the *chain*, never on the injected `db` object —
 * Nest awaits provider values, so a thenable `db` would resolve to the rows array
 * and lose its `select` method.
 */
function buildDb(rows: unknown[] = []) {
  const chain: any = {};
  ['from', 'where', 'limit'].forEach((m) => {
    chain[m] = vi.fn().mockReturnValue(chain);
  });
  chain.then = (resolve: any) => resolve(rows);
  return { select: vi.fn().mockReturnValue(chain) };
}

/** Pull the content written for a given filename out of the writeFile mock. */
function writtenFile(name: string): string {
  const call = writeFile.mock.calls.find((c) => String(c[0]).endsWith(name));
  if (!call) throw new Error(`${name} was never written`);
  return call[1] as string;
}

describe('SitemapService', () => {
  let service: SitemapService;

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SitemapService,
        { provide: DRIZZLE, useValue: buildDb([]) },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) =>
              key === 'app.url' ? 'https://zetsu.moe' : (fallback ?? '/tmp'),
          },
        },
      ],
    }).compile();

    service = module.get<SitemapService>(SitemapService);
  });

  describe('robots.txt', () => {
    it('blocks AI training crawlers', async () => {
      await service.generateStaticFiles();
      const robots = writtenFile('robots.txt');

      for (const ua of [
        'GPTBot',
        'CCBot',
        'ClaudeBot',
        'meta-externalagent',
        'Bytespider',
      ]) {
        expect(robots).toContain(`User-agent: ${ua}\nDisallow: /`);
      }
    });

    it('still allows normal search engines and advertises the sitemap', async () => {
      await service.generateStaticFiles();
      const robots = writtenFile('robots.txt');

      expect(robots).toContain('User-agent: *\nAllow: /');
      expect(robots).toContain('Sitemap: https://zetsu.moe/sitemap.xml');
    });
  });
});
