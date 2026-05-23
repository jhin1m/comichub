-- Backfill is_reviewed=true for every manga that was created via an import source.
-- Going forward ImportMappingService.upsertManga sets isReviewed=true on insert
-- (imported manga come from a trusted, admin-triggered source). The field
-- default stays false for manually-admin-created manga so a future moderation
-- flow can still gate them.
UPDATE manga SET is_reviewed = true
WHERE id IN (SELECT DISTINCT manga_id FROM manga_sources)
  AND is_reviewed = false;
