CREATE TABLE phrases (
  id TEXT PRIMARY KEY NOT NULL,
  normalized TEXT NOT NULL UNIQUE,
  english TEXT NOT NULL,
  japanese TEXT NOT NULL,
  category TEXT NOT NULL,
  example TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'learned', 'later')),
  date_added TEXT NOT NULL,
  status_updated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
