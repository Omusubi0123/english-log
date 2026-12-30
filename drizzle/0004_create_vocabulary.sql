CREATE TABLE vocabulary (
  id TEXT PRIMARY KEY NOT NULL,
  pair_key TEXT NOT NULL UNIQUE,
  english TEXT NOT NULL,
  japanese TEXT NOT NULL,
  posted_date TEXT NOT NULL CHECK (length(posted_date) = 10),
  posted_at TEXT NOT NULL,
  channel_id TEXT,
  message_id TEXT,
  line_index INTEGER,
  created_at TEXT NOT NULL
);
