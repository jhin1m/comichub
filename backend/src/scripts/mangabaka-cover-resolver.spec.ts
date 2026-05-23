import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveMangaBakaCover,
  normalizeTitle,
  pickCoverUrl,
} from './mangabaka-cover-resolver.js';
import type { MangaBakaSeries } from '@/modules/import/types/mangabaka-api.types.js';

// Each test stubs global fetch with its own response. The resolver's
// `throttledFetch` will call `sleep` between tests (~1s pacing window) —
// vitest's default per-test timeout (5s) is enough.

function mockOnce(payload: unknown, ok = true, status = 200): void {
  (fetch as any).mockResolvedValueOnce({
    ok,
    status,
    json: () => Promise.resolve(payload),
  });
}

function series(overrides: Partial<MangaBakaSeries>): MangaBakaSeries {
  return {
    id: 1,
    title: 'Default Title',
    type: 'manga',
    ...overrides,
  } as MangaBakaSeries;
}

describe('mangabaka-cover-resolver', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('normalizeTitle', () => {
    it('lowercases, strips diacritics & punctuation, collapses whitespace', () => {
      expect(normalizeTitle('  Café — Mañana!  ')).toBe('cafe manana');
      expect(normalizeTitle('One Piece: Vol. 1')).toBe('one piece vol 1');
    });
  });

  describe('pickCoverUrl tier priority', () => {
    it('prefers x350 → x250 → x150 → raw', () => {
      expect(
        pickCoverUrl(
          series({
            cover: {
              x350: { x1: 'X350' },
              x250: { x1: 'X250' },
              x150: { x1: 'X150' },
              raw: { url: 'RAW' },
            },
          }),
        ),
      ).toBe('X350');
      expect(
        pickCoverUrl(
          series({
            cover: { x250: { x1: 'X250' }, raw: { url: 'RAW' } },
          }),
        ),
      ).toBe('X250');
      expect(pickCoverUrl(series({ cover: { raw: { url: 'RAW' } } }))).toBe(
        'RAW',
      );
      expect(pickCoverUrl(series({ cover: {} }))).toBeNull();
    });
  });

  describe('resolveMangaBakaCover', () => {
    it('T1: picks first result matching title + type + year(±1)', async () => {
      mockOnce({
        data: [
          // wrong year — would otherwise match
          series({
            id: 100,
            title: 'Test Title',
            type: 'manga',
            year: 1990,
            cover: { x350: { x1: 'WRONG' } },
          }),
          series({
            id: 101,
            title: 'Test Title',
            type: 'manga',
            year: 2021,
            cover: { x350: { x1: 'CORRECT' } },
            source: { my_anime_list: { id: 999 } },
          }),
        ],
      });

      const out = await resolveMangaBakaCover({
        title: 'Test Title',
        year: 2020,
        type: 'manga',
        fallbackCover: 'MB_FALLBACK',
      });

      expect(out.source).toBe('mangabaka');
      expect(out.coverUrl).toBe('CORRECT');
      expect(out.mangabakaId).toBe(101);
      expect(out.links).toEqual([{ type: 'mal', externalId: '999' }]);
    });

    it('T2: single title+type match → auto-pick when year missing', async () => {
      mockOnce({
        data: [
          series({
            id: 200,
            title: 'Solo Title',
            type: 'manhwa',
            cover: { x250: { x1: 'X250_URL' } },
          }),
        ],
      });

      const out = await resolveMangaBakaCover({
        title: 'Solo Title',
        type: 'manhwa',
        fallbackCover: 'MB',
      });

      expect(out.source).toBe('mangabaka');
      expect(out.coverUrl).toBe('X250_URL');
      expect(out.mangabakaId).toBe(200);
    });

    it('T2: multiple title+type matches → safe fallback to MangaBall', async () => {
      mockOnce({
        data: [
          series({ id: 1, title: 'Same Name', type: 'manga' }),
          series({ id: 2, title: 'Same Name', type: 'manga' }),
        ],
      });

      const out = await resolveMangaBakaCover({
        title: 'Same Name',
        type: 'manga',
        fallbackCover: 'MB_FALLBACK',
      });

      expect(out.source).toBe('mangaball');
      expect(out.coverUrl).toBe('MB_FALLBACK');
      expect(out.mangabakaId).toBeUndefined();
    });

    it('No match (different title) → fallback to MangaBall', async () => {
      mockOnce({
        data: [series({ id: 1, title: 'Other Title', type: 'manga' })],
      });

      const out = await resolveMangaBakaCover({
        title: 'My Title',
        type: 'manga',
        fallbackCover: 'MB',
      });

      expect(out.source).toBe('mangaball');
      expect(out.coverUrl).toBe('MB');
    });

    it('Empty results → fallback', async () => {
      mockOnce({ data: [] });
      const out = await resolveMangaBakaCover({
        title: 'Nothing',
        type: 'manga',
        fallbackCover: 'MB',
      });
      expect(out.source).toBe('mangaball');
      expect(out.coverUrl).toBe('MB');
    });

    it('API failure → fallback + warn (does not throw)', async () => {
      (fetch as any).mockRejectedValueOnce(new Error('network down'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const out = await resolveMangaBakaCover({
        title: 'Anything',
        type: 'manga',
        fallbackCover: 'MB',
      });

      expect(out.source).toBe('mangaball');
      expect(out.coverUrl).toBe('MB');
      expect(warn).toHaveBeenCalled();
    });

    it('Type mismatch disqualifies otherwise-matching title', async () => {
      mockOnce({
        data: [
          series({
            id: 1,
            title: 'Cross Type',
            type: 'manhwa', // wrong
            cover: { x350: { x1: 'WRONG' } },
          }),
        ],
      });

      const out = await resolveMangaBakaCover({
        title: 'Cross Type',
        type: 'manga',
        fallbackCover: 'MB',
      });

      expect(out.source).toBe('mangaball');
      expect(out.coverUrl).toBe('MB');
    });

    it('Matches via secondary_titles (English alt)', async () => {
      mockOnce({
        data: [
          series({
            id: 300,
            title: 'Native Title',
            type: 'manga',
            secondary_titles: {
              en: [{ type: 'official', title: 'English Alt' }],
            },
            cover: { x350: { x1: 'ALT_HIT' } },
          }),
        ],
      });

      const out = await resolveMangaBakaCover({
        title: 'English Alt',
        type: 'manga',
        fallbackCover: 'MB',
      });

      expect(out.source).toBe('mangabaka');
      expect(out.coverUrl).toBe('ALT_HIT');
      expect(out.mangabakaId).toBe(300);
    });

    it('No fallback + no match → source=none, coverUrl=null', async () => {
      mockOnce({ data: [] });
      const out = await resolveMangaBakaCover({
        title: 'Vanish',
        type: 'manga',
        fallbackCover: null,
      });
      expect(out.source).toBe('none');
      expect(out.coverUrl).toBeNull();
    });
  });
});
