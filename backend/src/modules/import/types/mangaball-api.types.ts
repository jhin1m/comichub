/**
 * Wire-format DTOs for MangaBall (https://mangaball.net) endpoints.
 *
 * Shapes derived from:
 *   - keiyoushi/extensions-source Mihon extension (Kotlin Dto.kt)
 *   - direct probes (2026-05-22): smart-search, advanced-search, chapter-listing-by-title-id, chapter-detail
 *
 * The MangaBall page itself is rendered server-side; manga & page metadata
 * comes from inline <script> globals (chapterImages) plus DOM scraping.
 */

export interface MangaBallSmartSearchResponse {
  data: {
    manga: Array<{
      title: string;
      img: string; // cover URL
      url: string; // path like "/title-detail/{slug}/"
    }>;
  };
}

export interface MangaBallAdvancedSearchResponse {
  data: Array<{
    url: string;
    name: string;
    cover: string;
  }>;
  pagination: {
    current_page: number;
    last_page: number;
  };
}

export interface MangaBallChapterListResponse {
  code: number;
  message: string;
  TOTAL_CHAPTERS: number;
  ALL_CHAPTERS: MangaBallChapterContainer[];
}

export interface MangaBallChapterContainer {
  number: string; // "Ch. 13"
  number_float: number; // 13
  title: string;
  translations: MangaBallTranslation[];
}

export interface MangaBallTranslation {
  id: string; // hex ObjectId — used as chapter externalId
  name: string;
  language: string; // "en", "id", etc.
  languageName: string;
  group: { _id: string; name: string; icon?: string };
  date: string; // "2026-05-17 18:42:26"
  views: number;
  likes: number;
  comments: number;
  description: string;
  tags: string[];
  pages: number;
  size: string;
  url: string;
  volume: number;
  dropdownAction: string;
}
