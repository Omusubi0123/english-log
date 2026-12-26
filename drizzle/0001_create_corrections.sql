CREATE TABLE corrections (
  day_date TEXT NOT NULL REFERENCES days (date) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  original TEXT NOT NULL,
  corrected TEXT NOT NULL,
  reason TEXT NOT NULL,
  category TEXT NOT NULL,
  PRIMARY KEY (day_date, id)
);
