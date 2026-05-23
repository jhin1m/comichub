export interface MangaBakaCoverSize {
  url: string;
  width?: number;
  height?: number;
  blurhash?: string;
}

/**
 * MangaBaka imgproxy variants — each size has @1x/@2x/@3x density URLs
 * served from `cdn.mangabaka.dev/imgproxy/...`. Source of truth is the
 * stable proxy URL, not the raw upstream image.
 */
export interface MangaBakaCoverProxy {
  x1?: string;
  x2?: string;
  x3?: string;
}

export interface MangaBakaSeries {
  id: number;
  title: string;
  native_title?: string;
  romanized_title?: string;
  secondary_titles?: Record<string, { type: string; title: string }[]>;
  cover?: {
    raw?: MangaBakaCoverSize;
    x150?: MangaBakaCoverProxy;
    x250?: MangaBakaCoverProxy;
    x350?: MangaBakaCoverProxy;
    /**
     * @deprecated MangaBaka v1 no longer returns x300; legacy callers may
     * still reference `.url`. Kept loose to preserve back-compat without
     * affecting the new tier resolution.
     */
    x300?: { url?: string };
  };
  authors?: string[];
  artists?: string[];
  description?: string;
  year?: number;
  status?: string;
  content_rating?: string;
  type?: string;
  rating?: number;
  genres?: string[];
  tags?: string[];
  genres_v2?: { id: number; name: string; group: string }[];
  tags_v2?: { id: number; name: string; group: string }[];
  links?: { url: string }[];
  source?: Record<string, { id: number; rating?: number }>;
}

export interface MangaBakaSearchResult {
  results: MangaBakaSeries[];
  total: number;
}
