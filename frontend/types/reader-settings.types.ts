export type DisplayMode = 'single' | 'double' | 'longstrip';
export type FitMode = 'width' | 'height' | 'original';
export type ReadingDirection = 'ltr' | 'rtl';
export type ColorFilter = 'normal' | 'sepia' | 'warm' | 'cool';

/** Fields that change how the page is laid out — must be known at SSR time. */
export interface ReaderLayoutSettings {
  zoom: number;
  displayMode: DisplayMode;
  stripMargin: number;
  fitMode: FitMode;
  readingDirection: ReadingDirection;
}

/** Fields applied as CSS filters — repaint only, safe to hydrate after mount. */
export interface ReaderImageSettings {
  colorFilter: ColorFilter;
  brightness: number;
  contrast: number;
  saturation: number;
}

export type ReaderSettings = ReaderLayoutSettings & ReaderImageSettings;

export const READER_SETTINGS_COOKIE = 'reader-settings';
/** Scoped to the reader routes so the cookie is not sent with image/asset requests. */
export const READER_SETTINGS_COOKIE_PATH = '/manga';
export const READER_SETTINGS_STORAGE_KEY = 'comichub:reader-settings';

export const ZOOM_MIN = 400;
export const ZOOM_MAX = 1400;

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  zoom: 900,
  displayMode: 'longstrip',
  stripMargin: 0,
  fitMode: 'width',
  readingDirection: 'ltr',
  colorFilter: 'normal',
  brightness: 100,
  contrast: 100,
  saturation: 100,
};

const DISPLAY_MODES: DisplayMode[] = ['single', 'double', 'longstrip'];
const FIT_MODES: FitMode[] = ['width', 'height', 'original'];
const READING_DIRECTIONS: ReadingDirection[] = ['ltr', 'rtl'];
const COLOR_FILTERS: ColorFilter[] = ['normal', 'sepia', 'warm', 'cool'];

function pickEnum<T extends string>(allowed: T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Coerce untrusted input (cookie or localStorage) into valid settings.
 * Cookies are user-editable and their values end up in inline styles,
 * so every field is whitelisted or clamped — never trusted as-is.
 */
export function normalizeReaderSettings(raw: unknown): ReaderSettings {
  const input = (raw ?? {}) as Partial<Record<keyof ReaderSettings, unknown>>;

  // Legacy zoom was viewport-width based (30-200). Anything below ZOOM_MIN
  // is from that old scale, so snap it to the default instead of clamping.
  const rawZoom = Number(input.zoom);
  const zoom = Number.isFinite(rawZoom) && rawZoom >= ZOOM_MIN
    ? Math.min(ZOOM_MAX, rawZoom)
    : DEFAULT_READER_SETTINGS.zoom;

  return {
    zoom,
    displayMode: pickEnum(DISPLAY_MODES, input.displayMode, DEFAULT_READER_SETTINGS.displayMode),
    stripMargin: clampNumber(input.stripMargin, 0, 50, DEFAULT_READER_SETTINGS.stripMargin),
    fitMode: pickEnum(FIT_MODES, input.fitMode, DEFAULT_READER_SETTINGS.fitMode),
    readingDirection: pickEnum(READING_DIRECTIONS, input.readingDirection, DEFAULT_READER_SETTINGS.readingDirection),
    colorFilter: pickEnum(COLOR_FILTERS, input.colorFilter, DEFAULT_READER_SETTINGS.colorFilter),
    brightness: clampNumber(input.brightness, 50, 150, DEFAULT_READER_SETTINGS.brightness),
    contrast: clampNumber(input.contrast, 50, 150, DEFAULT_READER_SETTINGS.contrast),
    saturation: clampNumber(input.saturation, 0, 200, DEFAULT_READER_SETTINGS.saturation),
  };
}

/** Layout-affecting subset — the only part stored in the cookie. */
export function pickLayoutSettings(s: ReaderSettings): ReaderLayoutSettings {
  return {
    zoom: s.zoom,
    displayMode: s.displayMode,
    stripMargin: s.stripMargin,
    fitMode: s.fitMode,
    readingDirection: s.readingDirection,
  };
}

/** CSS-filter subset — the only part stored in localStorage. */
export function pickImageSettings(s: ReaderSettings): ReaderImageSettings {
  return {
    colorFilter: s.colorFilter,
    brightness: s.brightness,
    contrast: s.contrast,
    saturation: s.saturation,
  };
}
