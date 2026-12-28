CREATE TABLE IF NOT EXISTS holes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pwd TEXT NOT NULL UNIQUE,
    total_messages INTEGER DEFAULT 0,
    total_bytes INTEGER DEFAULT 0,
    valid_messages INTEGER DEFAULT 0,
    valid_bytes INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT 0,
    updated_at INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    hole_id TEXT NOT NULL,
    content TEXT NOT NULL,
    type TEXT NOT NULL,
    file_path TEXT,
    file_size INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT 0,
    expire_at INTEGER DEFAULT 1,
    FOREIGN KEY (hole_id) REFERENCES holes (id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hole_pwd ON holes(pwd);
CREATE INDEX IF NOT EXISTS idx_messages_hole_id ON messages(hole_id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_expire_at ON messages(expire_at);
CREATE INDEX IF NOT EXISTS idx_messages_file_path ON messages(file_path);
