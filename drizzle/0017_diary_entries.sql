CREATE TABLE diary_entries (
  date TEXT PRIMARY KEY NOT NULL,
  generated_at TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  coverage TEXT,
  markdown TEXT NOT NULL,
  digest TEXT,
  firsts TEXT NOT NULL DEFAULT '[]',
  items TEXT NOT NULL DEFAULT '[]',
  mode_minutes TEXT NOT NULL DEFAULT '{}'
);
