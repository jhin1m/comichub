/**
 * The reader cookie is scoped to `path=/manga`, so the test document must
 * live under that path for the browser to expose it.
 *
 * @vitest-environment-options { "url": "http://localhost:3000/manga/demo/1" }
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import {
  DEFAULT_READER_SETTINGS,
  READER_SETTINGS_COOKIE,
  READER_SETTINGS_STORAGE_KEY,
} from '@/types/reader-settings.types';
import type { ReaderSettings } from '@/types/reader-settings.types';
import { useReaderSettings } from './use-reader-settings';

function setCookie(payload: object) {
  document.cookie = `${READER_SETTINGS_COOKIE}=${encodeURIComponent(JSON.stringify(payload))}; path=/`;
}

function readCookie(): Record<string, unknown> | null {
  const entry = document.cookie.split('; ').find((c) => c.startsWith(`${READER_SETTINGS_COOKIE}=`));
  return entry ? JSON.parse(decodeURIComponent(entry.split('=').slice(1).join('='))) : null;
}

function clearCookie() {
  document.cookie = `${READER_SETTINGS_COOKIE}=; path=/; max-age=0`;
  document.cookie = `${READER_SETTINGS_COOKIE}=; path=/manga; max-age=0`;
}

describe('useReaderSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    clearCookie();
  });

  it('starts from the server-provided settings (no default flash)', () => {
    const initial: ReaderSettings = { ...DEFAULT_READER_SETTINGS, displayMode: 'single', zoom: 1200 };
    const { result } = renderHook(() => useReaderSettings(initial));
    // First render — before any effect — must already match SSR output.
    expect(result.current.settings.displayMode).toBe('single');
    expect(result.current.settings.zoom).toBe(1200);
  });

  it('hydrates filter fields from localStorage', async () => {
    localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify({ brightness: 120, colorFilter: 'sepia' }));
    const { result } = renderHook(() => useReaderSettings(DEFAULT_READER_SETTINGS));
    await waitFor(() => expect(result.current.settings.brightness).toBe(120));
    expect(result.current.imageFilterStyle).toContain('sepia(0.3)');
  });

  it('adopts layout fields from a legacy localStorage blob when no cookie exists', async () => {
    localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify({ displayMode: 'double', zoom: 1000 }));
    const { result } = renderHook(() => useReaderSettings(DEFAULT_READER_SETTINGS));
    await waitFor(() => expect(result.current.settings.displayMode).toBe('double'));
    expect(readCookie()).toMatchObject({ displayMode: 'double', zoom: 1000 });
  });

  it('lets the cookie win over a stale legacy blob once the cookie exists', async () => {
    setCookie({ displayMode: 'single' });
    localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify({ displayMode: 'double', brightness: 120 }));
    const fromCookie: ReaderSettings = { ...DEFAULT_READER_SETTINGS, displayMode: 'single' };

    const { result } = renderHook(() => useReaderSettings(fromCookie));

    await waitFor(() => expect(result.current.settings.brightness).toBe(120));
    expect(result.current.settings.displayMode).toBe('single');
  });

  it('splits persistence: layout to cookie, filters to localStorage', async () => {
    const { result } = renderHook(() => useReaderSettings(DEFAULT_READER_SETTINGS));
    act(() => result.current.update('displayMode', 'single'));
    act(() => result.current.update('brightness', 130));

    expect(readCookie()).toMatchObject({ displayMode: 'single' });
    expect(readCookie()).not.toHaveProperty('brightness');

    const stored = JSON.parse(localStorage.getItem(READER_SETTINGS_STORAGE_KEY) ?? '{}');
    expect(stored).toMatchObject({ brightness: 130 });
    expect(stored).not.toHaveProperty('displayMode');
  });
});
