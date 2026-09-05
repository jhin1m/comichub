'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  DEFAULT_READER_SETTINGS,
  READER_SETTINGS_COOKIE,
  READER_SETTINGS_COOKIE_PATH,
  READER_SETTINGS_STORAGE_KEY,
  normalizeReaderSettings,
  pickImageSettings,
  pickLayoutSettings,
} from '@/types/reader-settings.types';
import type { ReaderSettings } from '@/types/reader-settings.types';

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

function hasCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie.split('; ').some((c) => c.startsWith(`${READER_SETTINGS_COOKIE}=`));
}

/** Persist layout fields where the server can read them on the next request. */
function writeCookie(settings: ReaderSettings) {
  if (typeof document === 'undefined') return;
  const value = encodeURIComponent(JSON.stringify(pickLayoutSettings(settings)));
  document.cookie = `${READER_SETTINGS_COOKIE}=${value}; path=${READER_SETTINGS_COOKIE_PATH}; max-age=${COOKIE_MAX_AGE}; SameSite=Lax`;
}

/** Persist filter fields; they never affect layout so the client owns them. */
function writeLocalStorage(settings: ReaderSettings) {
  try {
    localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify(pickImageSettings(settings)));
  } catch { /* quota exceeded — ignore */ }
}

function readLocalStorage(): Partial<ReaderSettings> | null {
  try {
    const stored = localStorage.getItem(READER_SETTINGS_STORAGE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/**
 * Manages reader settings, split across two stores:
 * - layout fields come from a cookie so SSR renders the right mode immediately
 * - filter fields come from localStorage, hydrated after mount
 *
 * @param initial layout settings read from the cookie by the RSC page
 */
export function useReaderSettings(initial: ReaderSettings = DEFAULT_READER_SETTINGS) {
  // Server and first client render agree because `initial` came from the cookie.
  const [settings, setSettings] = useState<ReaderSettings>(initial);
  const hydratedRef = useRef(false);

  useEffect(() => {
    const stored = readLocalStorage();
    hydratedRef.current = true;
    if (!stored) return;

    setSettings((prev) => {
      const fromStorage = normalizeReaderSettings({ ...prev, ...stored });
      // The cookie owns layout, localStorage owns filters. Blobs written by the
      // old all-in-localStorage version still carry layout fields — adopt them
      // once, only while no cookie exists yet.
      const layout = hasCookie() ? pickLayoutSettings(prev) : pickLayoutSettings(fromStorage);
      const next = { ...layout, ...pickImageSettings(fromStorage) };
      writeCookie(next);
      writeLocalStorage(next); // also trims a legacy blob down to filter fields
      return next;
    });
  }, []);

  const update = useCallback(<K extends keyof ReaderSettings>(key: K, value: ReaderSettings[K]) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      // Skip persistence until hydration ran, so we never overwrite stored
      // values with the SSR defaults.
      if (hydratedRef.current) {
        writeCookie(next);
        writeLocalStorage(next);
      }
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setSettings(DEFAULT_READER_SETTINGS);
    writeCookie(DEFAULT_READER_SETTINGS);
    writeLocalStorage(DEFAULT_READER_SETTINGS);
  }, []);

  /** CSS filter string derived from image settings. */
  const imageFilterStyle = buildFilterStyle(settings);

  return { settings, update, reset, imageFilterStyle };
}

function buildFilterStyle(s: ReaderSettings): string {
  const parts: string[] = [];

  // Color filter presets
  switch (s.colorFilter) {
    case 'sepia':
      parts.push('sepia(0.3)');
      break;
    case 'warm':
      parts.push('sepia(0.15)', 'saturate(1.1)');
      break;
    case 'cool':
      parts.push('saturate(0.9)', 'hue-rotate(10deg)');
      break;
  }

  if (s.brightness !== 100) parts.push(`brightness(${s.brightness}%)`);
  if (s.contrast !== 100) parts.push(`contrast(${s.contrast}%)`);
  if (s.saturation !== 100) parts.push(`saturate(${s.saturation}%)`);

  return parts.length > 0 ? parts.join(' ') : 'none';
}
