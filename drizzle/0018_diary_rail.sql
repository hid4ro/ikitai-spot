ALTER TABLE ridden_line_sections ADD COLUMN diary_date text;
--> statement-breakpoint
ALTER TABLE ridden_line_sections ADD COLUMN diary_dates text;
--> statement-breakpoint
CREATE TABLE diary_station_candidates (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  date text NOT NULL, line text NOT NULL, line_key text NOT NULL,
  station_name text, lng real NOT NULL, lat real NOT NULL,
  source text NOT NULL, category text NOT NULL, reason text NOT NULL,
  resolved integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE diary_pending_sections (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  date text NOT NULL, leg text NOT NULL
);
