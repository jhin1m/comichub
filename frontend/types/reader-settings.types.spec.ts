import { describe, it, expect } from 'vitest';
import {
  DEFAULT_READER_SETTINGS,
  normalizeReaderSettings,
  pickImageSettings,
  pickLayoutSettings,
} from './reader-settings.types';

describe('normalizeReaderSettings', () => {
  it('returns defaults for missing or non-object input', () => {
    expect(normalizeReaderSettings(undefined)).toEqual(DEFAULT_READER_SETTINGS);
    expect(normalizeReaderSettings(null)).toEqual(DEFAULT_READER_SETTINGS);
    expect(normalizeReaderSettings({})).toEqual(DEFAULT_READER_SETTINGS);
  });

  it('keeps valid values', () => {
    const input = { ...DEFAULT_READER_SETTINGS, displayMode: 'single', zoom: 1200, stripMargin: 12 };
    expect(normalizeReaderSettings(input)).toMatchObject({
      displayMode: 'single',
      zoom: 1200,
      stripMargin: 12,
    });
  });

  it('migrates legacy viewport-width zoom to the default', () => {
    expect(normalizeReaderSettings({ zoom: 100 }).zoom).toBe(DEFAULT_READER_SETTINGS.zoom);
    expect(normalizeReaderSettings({ zoom: 399 }).zoom).toBe(DEFAULT_READER_SETTINGS.zoom);
    expect(normalizeReaderSettings({ zoom: 400 }).zoom).toBe(400);
  });

  it('clamps out-of-range numbers instead of trusting them', () => {
    expect(normalizeReaderSettings({ zoom: 99999 }).zoom).toBe(1400);
    expect(normalizeReaderSettings({ stripMargin: -10 }).stripMargin).toBe(0);
    expect(normalizeReaderSettings({ stripMargin: 999 }).stripMargin).toBe(50);
    expect(normalizeReaderSettings({ brightness: 10 }).brightness).toBe(50);
    expect(normalizeReaderSettings({ saturation: 500 }).saturation).toBe(200);
  });

  it('rejects unknown enum values — a hostile cookie must not reach inline styles', () => {
    const hostile = {
      displayMode: 'expression(alert(1))',
      fitMode: '"><script>',
      readingDirection: 'rtl; color: red',
      colorFilter: 'url(evil)',
      zoom: '900px; background: url(evil)',
    };
    expect(normalizeReaderSettings(hostile)).toEqual(DEFAULT_READER_SETTINGS);
  });
});

describe('storage partitioning', () => {
  it('puts only layout fields in the cookie payload', () => {
    expect(Object.keys(pickLayoutSettings(DEFAULT_READER_SETTINGS)).sort()).toEqual(
      ['displayMode', 'fitMode', 'readingDirection', 'stripMargin', 'zoom'],
    );
  });

  it('puts only filter fields in localStorage payload', () => {
    expect(Object.keys(pickImageSettings(DEFAULT_READER_SETTINGS)).sort()).toEqual(
      ['brightness', 'colorFilter', 'contrast', 'saturation'],
    );
  });

  it('keeps the cookie payload well under the 1KB budget', () => {
    const maxed = { ...DEFAULT_READER_SETTINGS, zoom: 1400, stripMargin: 50, displayMode: 'longstrip' as const };
    const cookieValue = encodeURIComponent(JSON.stringify(pickLayoutSettings(maxed)));
    expect(cookieValue.length).toBeLessThan(1024);
  });
});
