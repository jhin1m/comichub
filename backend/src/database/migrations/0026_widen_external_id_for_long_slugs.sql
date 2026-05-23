-- Widen external_id for manga_sources + chapter_sources from varchar(100) to varchar(300).
-- Some sources (MangaBall) use slugs like "<long-japanese-romanized-title>-<24-char-hex>"
-- which exceed 100 chars. ALTER COLUMN to a wider type is metadata-only in PG13+ (no rewrite).
ALTER TABLE "manga_sources" ALTER COLUMN "external_id" TYPE varchar(300);
ALTER TABLE "chapter_sources" ALTER COLUMN "external_id" TYPE varchar(300);
