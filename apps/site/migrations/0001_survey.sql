-- アプリの初回起動のアンケート（worker/index.mjs）。答えはどれも任意なので NULL を許す
CREATE TABLE survey (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT,
  org_size TEXT,
  source TEXT,
  app_version TEXT,
  os TEXT,
  lang TEXT,
  created_at TEXT NOT NULL
);
