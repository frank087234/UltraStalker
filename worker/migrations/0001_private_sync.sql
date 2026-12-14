CREATE TABLE IF NOT EXISTS sync_state (
  account_id TEXT PRIMARY KEY NOT NULL,
  ciphertext TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  updated_at TEXT NOT NULL
);
