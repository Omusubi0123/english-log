CREATE TABLE days (
  date TEXT PRIMARY KEY NOT NULL CHECK (length(date) = 10),
  word_count INTEGER NOT NULL CHECK (word_count >= 0),
  reviewed_messages INTEGER NOT NULL CHECK (reviewed_messages >= 0),
  corrected_messages INTEGER NOT NULL CHECK (corrected_messages >= 0 AND corrected_messages <= reviewed_messages),
  summary TEXT NOT NULL DEFAULT '',
  coverage TEXT NOT NULL CHECK (coverage IN ('complete', 'partial')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
