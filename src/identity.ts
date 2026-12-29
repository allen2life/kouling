import { uuidV4 } from './pwd';

const TAGS = ['青色', '慵懒', '勇敢', '安静', '闪光', '温柔', '迷路', '快乐'];
const ANIMALS = ['的猫', '的鹿', '的海豚', '的鲸', '的狐狸', '的兔子', '的熊', '的松鼠'];

// 页面加载时在内存生成一次 peerId，不存 localStorage，保证同机不同标签页互相独立
export const MY_PEER_ID: string = uuidV4();

export function getOrCreateTag(): string {
  const key = 'wh_tag';
  let tag = sessionStorage.getItem(key);
  if (!tag) {
    const t = TAGS[Math.floor(Math.random() * TAGS.length)];
    const a = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    tag = `${t}${a}#${Math.floor(100 + Math.random() * 900)}`;
    sessionStorage.setItem(key, tag);
  }
  return tag;
}

export function getPwdForHole(holeId: string): string | null {
  return sessionStorage.getItem('wh_pwd_' + holeId);
}

export function savePwdForHole(holeId: string, pwd: string): void {
  sessionStorage.setItem('wh_pwd_' + holeId, pwd);
}

interface CachedToken {
  token: string;
  exp: number;
}

const tokenMemory = new Map<string, CachedToken>();

export function getCachedToken(holeId: string): string | null {
  const m = tokenMemory.get(holeId);
  if (m && m.exp > Date.now() + 10_000) return m.token;
  try {
    const raw = sessionStorage.getItem('wh_token_' + holeId);
    if (raw) {
      const parsed = JSON.parse(raw) as CachedToken;
      if (parsed.exp > Date.now() + 10_000) {
        tokenMemory.set(holeId, parsed);
        return parsed.token;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function cacheToken(holeId: string, token: string, expiresIn: number): void {
  const entry = { token, exp: Date.now() + expiresIn * 1000 };
  tokenMemory.set(holeId, entry);
  try {
    sessionStorage.setItem('wh_token_' + holeId, JSON.stringify(entry));
  } catch {
    // ignore
  }
}

export function clearCachedToken(holeId: string): void {
  tokenMemory.delete(holeId);
  sessionStorage.removeItem('wh_token_' + holeId);
}

export function getSentFileIds(): Set<string> {
  try {
    const raw = sessionStorage.getItem('wh_sent_file_ids');
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    // ignore
  }
  return new Set();
}

export function addSentFileId(fileId: string): void {
  const set = getSentFileIds();
  set.add(fileId);
  try {
    sessionStorage.setItem('wh_sent_file_ids', JSON.stringify(Array.from(set).slice(-500)));
  } catch {
    // ignore
  }
}
