CREATE TABLE IF NOT EXISTS holes (
  id TEXT PRIMARY KEY,
  pwd TEXT NOT NULL UNIQUE COLLATE BINARY,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hole_id TEXT NOT NULL REFERENCES holes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('text','code','file','p2p_file','burn')),
  content TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  file_path TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  sender_tag TEXT NOT NULL DEFAULT '',
  peer_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expire_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_hole_id ON messages(hole_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_expire ON messages(expire_at);
CREATE INDEX IF NOT EXISTS idx_messages_hole_kind_expire ON messages(hole_id, kind, expire_at);
