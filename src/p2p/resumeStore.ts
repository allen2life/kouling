export interface FileSystemWritableFileStreamLike {
  seek(position: number): Promise<void>;
  write(data: BufferSource | Blob): Promise<void>;
  truncate(size: number): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

export interface FileSystemFileHandleLike {
  createWritable(options?: { keepExistingData?: boolean }): Promise<FileSystemWritableFileStreamLike>;
  getFile?: () => Promise<File>;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface PersistedTaskMeta {
  fileId: string;
  holeId: string;
  name: string;
  size: number;
  mime: string;
  peerId: string;
  mode: 'idb' | 'disk';
  bytesReceived: number;
  nextSeq: number;
  updatedAt: number;
  handle?: FileSystemFileHandleLike;
}

interface StoredChunk {
  fileId: string;
  seq: number;
  data: Uint8Array;
}

const DB_NAME = 'wormhole_p2p_resume_v1';
const DB_VERSION = 1;
const STORE_TASKS = 'tasks';
const STORE_CHUNKS = 'chunks';

export const PERSIST_RESUME_TTL_MS = 24 * 60 * 60 * 1000; // 24 小时

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_TASKS)) {
          const ts = db.createObjectStore(STORE_TASKS, { keyPath: 'fileId' });
          ts.createIndex('by_holeId', 'holeId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
          const cs = db.createObjectStore(STORE_CHUNKS, { keyPath: ['fileId', 'seq'] });
          cs.createIndex('by_fileId', 'fileId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export async function isResumeStoreAvailable(): Promise<boolean> {
  return (await openDB()) !== null;
}

export async function listTasksForHole(holeId: string): Promise<PersistedTaskMeta[]> {
  const db = await openDB();
  if (!db) return [];
  const now = Date.now();
  try {
    const tx = db.transaction(STORE_TASKS, 'readonly');
    const idx = tx.objectStore(STORE_TASKS).index('by_holeId');
    const all = await new Promise<PersistedTaskMeta[]>((resolve, reject) => {
      const req = idx.getAll(IDBKeyRange.only(holeId));
      req.onsuccess = () => resolve((req.result as PersistedTaskMeta[]) || []);
      req.onerror = () => reject(req.error);
    });
    const valid: PersistedTaskMeta[] = [];
    for (const item of all) {
      if (now - item.updatedAt > PERSIST_RESUME_TTL_MS || item.bytesReceived >= item.size) {
        void deleteTask(item.fileId);
      } else if (item.bytesReceived > 0 || (item.mode === 'disk' && item.handle)) {
        valid.push(item);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

function openReadWriteTx(db: IDBDatabase, stores: string | string[]): IDBTransaction {
  try {
    return (db.transaction as unknown as (s: string | string[], m: IDBTransactionMode, o?: { durability?: string }) => IDBTransaction)(
      stores,
      'readwrite',
      { durability: 'relaxed' },
    );
  } catch {
    return db.transaction(stores, 'readwrite');
  }
}

export async function saveTaskMeta(meta: PersistedTaskMeta): Promise<boolean> {
  const db = await openDB();
  if (!db) return false;
  try {
    const tx = openReadWriteTx(db, STORE_TASKS);
    tx.objectStore(STORE_TASKS).put(meta);
    await txDone(tx);
    return true;
  } catch {
    return false;
  }
}

/** 原子写入一个数据块并同步推进任务已接收字节数，确保强刷后进度与块数据严格一致 */
export async function appendChunkAtomic(
  meta: PersistedTaskMeta,
  seq: number,
  data: Uint8Array,
): Promise<boolean> {
  const db = await openDB();
  if (!db) return false;
  try {
    const tx = openReadWriteTx(db, [STORE_CHUNKS, STORE_TASKS]);
    const record: StoredChunk = { fileId: meta.fileId, seq, data };
    tx.objectStore(STORE_CHUNKS).put(record);
    tx.objectStore(STORE_TASKS).put(meta);
    await txDone(tx);
    return true;
  } catch {
    return false;
  }
}

export async function readAllChunks(fileId: string): Promise<Uint8Array[]> {
  const db = await openDB();
  if (!db) return [];
  const tx = db.transaction(STORE_CHUNKS, 'readonly');
  const store = tx.objectStore(STORE_CHUNKS);
  const range = IDBKeyRange.bound([fileId, 0], [fileId, Number.MAX_SAFE_INTEGER]);
  return new Promise((resolve, reject) => {
    const out: Uint8Array[] = [];
    const req = store.openCursor(range, 'next');
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const val = cursor.value as StoredChunk;
        out.push(val.data instanceof Uint8Array ? val.data : new Uint8Array(val.data));
        cursor.continue();
      } else {
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteTask(fileId: string): Promise<void> {
  const db = await openDB();
  if (!db) return;
  try {
    const tx = openReadWriteTx(db, [STORE_TASKS, STORE_CHUNKS]);
    tx.objectStore(STORE_TASKS).delete(fileId);
    const range = IDBKeyRange.bound([fileId, 0], [fileId, Number.MAX_SAFE_INTEGER]);
    tx.objectStore(STORE_CHUNKS).delete(range);
    await txDone(tx);
  } catch {
    // ignore cleanup error
  }
}

export async function cleanupExpiredTasks(ttlMs = PERSIST_RESUME_TTL_MS): Promise<void> {
  const db = await openDB();
  if (!db) return;
  const now = Date.now();
  try {
    const tx = db.transaction(STORE_TASKS, 'readonly');
    const all = await new Promise<PersistedTaskMeta[]>((resolve, reject) => {
      const req = tx.objectStore(STORE_TASKS).getAll();
      req.onsuccess = () => resolve((req.result as PersistedTaskMeta[]) || []);
      req.onerror = () => reject(req.error);
    });
    for (const item of all) {
      if (now - item.updatedAt > ttlMs) {
        await deleteTask(item.fileId);
      }
    }
  } catch {
    // ignore
  }
}
