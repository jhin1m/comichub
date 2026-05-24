import { describe, it, expect } from 'vitest';
import { cleanChapterTitle } from './mangaball.adapter.js';

describe('cleanChapterTitle', () => {
  describe('drops publisher-brand placeholders', () => {
    it.each([
      'VIZ MEDIA',
      'MANGA PLUS',
      'MANGA UP!',
      'YEN PRESS',
      'JUMP +',
      'KODANSHA COMICS',
      'SEVEN SEAS',
    ])('drops %s', (input) => {
      expect(cleanChapterTitle(input)).toBeUndefined();
    });

    it('trims whitespace before classifying', () => {
      expect(cleanChapterTitle('  VIZ MEDIA  ')).toBeUndefined();
    });
  });

  describe('drops single-word filler tokens', () => {
    it.each(['SCAN', 'SCANS', 'SCANSLATION', 'OFFICIAL', 'RAW', 'TRANSLATION'])(
      'drops %s',
      (input) => {
        expect(cleanChapterTitle(input)).toBeUndefined();
      },
    );

    it('case-insensitive on single-word fillers', () => {
      expect(cleanChapterTitle('scan')).toBeUndefined();
      expect(cleanChapterTitle('Official')).toBeUndefined();
    });
  });

  describe('keeps genuine chapter titles', () => {
    it.each([
      'Creating Sparks',
      'Natsu and Keiki, Like Bugs to a Flame',
      'The Quiet Before the Storm',
      'BOOM!', // single word ALL-CAPS — likely a real title
      "It's Over",
      'Chapter 1: The Beginning',
    ])('keeps %s', (input) => {
      expect(cleanChapterTitle(input)).toBe(input);
    });
  });

  describe('handles edge cases', () => {
    it('returns undefined for empty/missing input', () => {
      expect(cleanChapterTitle(undefined)).toBeUndefined();
      expect(cleanChapterTitle('')).toBeUndefined();
      expect(cleanChapterTitle('   ')).toBeUndefined();
    });

    it('does not drop long all-caps strings (likely real titles)', () => {
      const longTitle = 'THE LONG AND WINDING ROAD OF THE HERO BEYOND';
      // longer than the 30-char cutoff — should pass through
      expect(cleanChapterTitle(longTitle)).toBe(longTitle);
    });
  });
});
