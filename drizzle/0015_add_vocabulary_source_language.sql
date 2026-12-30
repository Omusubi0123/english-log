ALTER TABLE vocabulary ADD COLUMN source_language TEXT NOT NULL DEFAULT 'unknown' CHECK (source_language IN ('en','ja','both','unknown'));
