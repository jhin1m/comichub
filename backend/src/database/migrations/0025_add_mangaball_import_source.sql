-- Add 'mangaball' to import_source enum for MangaBall imports (replaces comix.to)
ALTER TYPE "import_source" ADD VALUE IF NOT EXISTS 'mangaball';
