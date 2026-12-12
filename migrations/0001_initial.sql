CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  calendar_encrypted TEXT NOT NULL,
  reminders_enabled INTEGER NOT NULL DEFAULT 0,
  reminder_before INTEGER NOT NULL DEFAULT 15,
  reminder_after INTEGER NOT NULL DEFAULT 0,
  reminder_repeat INTEGER NOT NULL DEFAULT 10,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS employers (
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  clock_url_encrypted TEXT NOT NULL,
  reminders_enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, name),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  subscription_json TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reminders (
  user_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  action TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  snoozed_until INTEGER,
  last_sent INTEGER,
  PRIMARY KEY (user_id, shift_id, action),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS reminders_due
ON reminders(due_at, acknowledged, skipped);
