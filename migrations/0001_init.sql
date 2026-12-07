CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL, data TEXT NOT NULL);
INSERT OR IGNORE INTO app_state VALUES (1, 0, '{"drivers":[],"holidays":[],"overrides":{},"absences":{},"audit":[]}');
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, bucket INTEGER NOT NULL);
