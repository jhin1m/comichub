-- Remove retired Comix and MangaBall import source values.
DELETE FROM "manga"
WHERE "id" IN (
  SELECT "manga_id"
  FROM "manga_sources"
  WHERE "source"::text IN ('comix', 'mangaball')
);
--> statement-breakpoint
DELETE FROM "chapters"
WHERE "id" IN (
  SELECT "chapter_id"
  FROM "chapter_sources"
  WHERE "source"::text IN ('comix', 'mangaball')
);
--> statement-breakpoint
DELETE FROM "manga_sources" WHERE "source"::text IN ('comix', 'mangaball');
--> statement-breakpoint
DELETE FROM "chapter_sources" WHERE "source"::text IN ('comix', 'mangaball');
--> statement-breakpoint
ALTER TYPE "import_source" RENAME TO "import_source_old";
--> statement-breakpoint
CREATE TYPE "import_source" AS ENUM('mangabaka', 'comick', 'weebdex', 'atsumaru');
--> statement-breakpoint
ALTER TABLE "manga_sources"
  ALTER COLUMN "source" TYPE "import_source"
  USING "source"::text::"import_source";
--> statement-breakpoint
ALTER TABLE "chapter_sources"
  ALTER COLUMN "source" TYPE "import_source"
  USING "source"::text::"import_source";
--> statement-breakpoint
DROP TYPE "import_source_old";
