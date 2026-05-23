-- Widen manga.cover from varchar(500) to varchar(1000).
-- Reason: MangaBaka imgproxy URLs (https://cdn.mangabaka.dev/imgproxy/plain/x350@1/<base64>)
-- can reach ~580 chars due to base64-encoded upstream URL. ALTER COLUMN TYPE to wider varchar
-- is metadata-only in PG13+ (no table rewrite).
ALTER TABLE "manga" ALTER COLUMN "cover" TYPE varchar(1000);
