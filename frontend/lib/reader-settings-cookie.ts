import { cookies } from 'next/headers';
import {
  DEFAULT_READER_SETTINGS,
  READER_SETTINGS_COOKIE,
  normalizeReaderSettings,
} from '@/types/reader-settings.types';
import type { ReaderSettings } from '@/types/reader-settings.types';

/**
 * Read layout-affecting reader settings from the cookie (for RSC pages).
 * Image-filter fields stay at their defaults here — the client hook fills
 * them in from localStorage after mount, since they cause no layout shift.
 */
export async function getReaderSettingsFromCookies(): Promise<ReaderSettings> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(READER_SETTINGS_COOKIE)?.value;
  if (!raw) return DEFAULT_READER_SETTINGS;
  try {
    return normalizeReaderSettings(JSON.parse(decodeURIComponent(raw)));
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}
