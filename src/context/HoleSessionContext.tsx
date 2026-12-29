import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, Outlet, useParams } from 'react-router-dom';
import {
  ApiError,
  burnOpenMessage,
  enterHole,
  extendMessage,
  getConfig,
  getMessages,
  p2pBind,
  postMessage,
} from '../api';
import { DEFAULT_CONFIG } from '../config';
import {
  MY_PEER_ID,
  addSentFileId,
  cacheToken,
  getCachedToken,
  getOrCreateTag,
  getPwdForHole,
  getSentFileIds,
  savePwdForHole,
} from '../identity';
import { isValidPwd } from '../pwd';
import { P2PManager } from '../p2p/P2PManager';
import { ChatSocket } from '../ws';
import type {
  BurnOpenResponse,
  Config,
  HoleStats,
  Message,
  MessageKind,
  PeerInfo,
} from '../types';
import PasswordBoxes from '../components/PasswordBoxes';
import Footer from '../components/Footer';

export function sortUniqueMessages(list: Message[]): Message[] {
  const map = new Map<number, Message>();
  for (const m of list) {
    const prev = map.get(m.id);
    if (prev?.burned) {
      map.set(m.id, { ...m, burned: true, burnedBy: prev.burnedBy, burnedAt: prev.burnedAt });
    } else {
      map.set(m.id, m);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.id - b.id);
}

export interface HoleSessionValue {
  holeId: string;
  pwdKnown: string;
  tag: string;
  myPeerId: string;
  config: Config;
  messages: Message[];
  holeStats: HoleStats | null;
  hasMore: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  wsConnected: boolean;
  onlineCount: number;
  onlinePeers: PeerInfo[];
  sentFileIds: Set<string>;
  nowSec: number;
  p2p: P2PManager | null;
  notice: { text: string; tone: 'info' | 'error' } | null;
  setNotice: (n: { text: string; tone: 'info' | 'error' } | null) => void;
  showNotice: (text: string, tone?: 'info' | 'error') => void;
  showError: (msg: string) => void;
  mergeMessages: (incoming: Message[]) => void;
  syncLatest: () => Promise<void>;
  loadEarlier: () => Promise<void>;
  handleManualRefresh: () => Promise<void>;
  extendHandler: (id: number, expireKey: string, kind: MessageKind) => Promise<void>;
  bindPeerHandler: (msgId: number, peerId: string) => Promise<void>;
  markSentFile: (fileId: string) => void;
  openBurnMessage: (msgId: number) => Promise<BurnOpenResponse>;
  sendBurnMessage: (
    content: string,
    expireKey: string,
    meta?: Record<string, unknown>,
  ) => Promise<Message>;
  lastBurnNotice: { id: number; senderTag: string; createdAt: number } | null;
  clearLastBurnNotice: () => void;
  scrollRef: React.MutableRefObject<HTMLDivElement | null>;
  nearBottomRef: React.MutableRefObject<boolean>;
  prependAdjust: React.MutableRefObject<{ height: number; top: number } | null>;
  unreadCount: number;
  setUnreadCount: React.Dispatch<React.SetStateAction<number>>;
  initialScrollDone: React.MutableRefObject<boolean>;
  lastMaxMsgIdRef: React.MutableRefObject<number>;
}

const HoleSessionContext = createContext<HoleSessionValue | null>(null);

export function useHoleSession(): HoleSessionValue {
  const ctx = useContext(HoleSessionContext);
  if (!ctx) throw new Error('useHoleSession must be used inside HoleSessionLayout');
  return ctx;
}

export function HoleSessionLayout({ children }: { children?: ReactNode }) {
  const { holeId = '' } = useParams<{ holeId: string }>();

  const [authState, setAuthState] = useState<'loading' | 'need-pwd' | 'ready'>('loading');
  const [pwdKnown, setPwdKnown] = useState<string>(getPwdForHole(holeId) || '');
  const [pwdInput, setPwdInput] = useState<[string, string, string]>(['', '', '']);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [tag] = useState(() => getOrCreateTag());
  const [config, setConfig] = useState<Config>(DEFAULT_CONFIG);
  const [messages, setMessages] = useState<Message[]>([]);
  const [holeStats, setHoleStats] = useState<HoleStats | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [onlineCount, setOnlineCount] = useState(1);
  const [onlinePeers, setOnlinePeers] = useState<PeerInfo[]>([]);
  const [sentFileIds, setSentFileIds] = useState<Set<string>>(() => getSentFileIds());
  const [, setP2pTick] = useState(0);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [lastBurnNotice, setLastBurnNotice] = useState<{
    id: number;
    senderTag: string;
    createdAt: number;
  } | null>(null);

  const noticeTimerRef = useRef<number | null>(null);
  const wsRef = useRef<ChatSocket | null>(null);
  const p2pRef = useRef<P2PManager | null>(null);
  const messagesRef = useRef<Message[]>(messages);
  messagesRef.current = messages;
  const onlinePeersRef = useRef<PeerInfo[]>(onlinePeers);
  onlinePeersRef.current = onlinePeers;
  const configRef = useRef(config);
  configRef.current = config;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prependAdjust = useRef<{ height: number; top: number } | null>(null);
  const nearBottomRef = useRef(true);
  const lastMaxMsgIdRef = useRef(0);
  const initialScrollDone = useRef(false);

  const showNotice = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setNotice({ text, tone });
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(
      () => {
        setNotice(null);
        noticeTimerRef.current = null;
      },
      tone === 'error' ? 8000 : 5000,
    );
  }, []);

  const showError = useCallback((msg: string) => showNotice(msg, 'error'), [showNotice]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const mergeMessages = useCallback((incoming: Message[]) => {
    setMessages((prev) => sortUniqueMessages([...prev, ...incoming]));
  }, []);

  const tryAuthWithPwd = useCallback(
    async (pwd: string): Promise<boolean> => {
      const res = await enterHole(pwd);
      if (res.holeId !== holeId) {
        setAuthError('口令不匹配该空间，请返回首页重输');
        return false;
      }
      savePwdForHole(holeId, pwd);
      cacheToken(res.holeId, res.token, res.expiresIn);
      setPwdKnown(pwd);
      return true;
    },
    [holeId],
  );

  // 初始化鉴权
  useEffect(() => {
    let cancelled = false;
    setAuthState('loading');
    setPwdKnown(getPwdForHole(holeId) || '');
    setMessages([]);
    setHoleStats(null);
    setHasMore(false);
    setUnreadCount(0);
    setLastBurnNotice(null);
    initialScrollDone.current = false;
    lastMaxMsgIdRef.current = 0;

    (async () => {
      try {
        const c = await getConfig();
        if (!cancelled) setConfig({ ...DEFAULT_CONFIG, ...c });
      } catch {
        // 使用默认配置
      }
      if (getCachedToken(holeId)) {
        try {
          await getMessages(holeId, undefined, 1);
          if (!cancelled) setAuthState('ready');
          return;
        } catch {
          // token 失效
        }
      }
      const savedPwd = getPwdForHole(holeId);
      if (savedPwd) {
        try {
          if (await tryAuthWithPwd(savedPwd)) {
            if (!cancelled) setAuthState('ready');
            return;
          }
        } catch {
          // 手输口令
        }
      }
      if (!cancelled) setAuthState('need-pwd');
    })();

    return () => {
      cancelled = true;
    };
  }, [holeId, tryAuthWithPwd]);

  const syncLatest = useCallback(async () => {
    try {
      const res = await getMessages(holeId, undefined, 50);
      setMessages((prev) => {
        const activeIds = new Set(res.messages.map((m) => m.id));
        // 保留已在本地标记 burned 的卡片状态，且保留刚超过窗口的旧消息
        const merged = sortUniqueMessages([...prev, ...res.messages]);
        return merged.map((m) =>
          m.kind === 'burn' && !m.burned && !activeIds.has(m.id) && res.messages.length < 50
            ? { ...m, burned: true }
            : m,
        );
      });
      if (res.stats) setHoleStats(res.stats);
    } catch {
      // 静默重试
    }
  }, [holeId]);

  // 共享 WebSocket + P2P 生命周期（在 /hole/:holeId 与 /hole/:holeId/burn 切换不断线）
  useEffect(() => {
    if (authState !== 'ready') return;
    let disposed = false;
    let pollTimer: number | null = null;

    const loadInitial = async () => {
      try {
        const res = await getMessages(holeId, undefined, 30);
        if (disposed) return;
        mergeMessages(res.messages);
        setHasMore(res.hasMore);
        if (res.stats) setHoleStats(res.stats);
        setTimeout(() => {
          const el = scrollRef.current;
          if (el) {
            el.scrollTop = el.scrollHeight;
            initialScrollDone.current = true;
          }
        }, 30);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          const p = getPwdForHole(holeId);
          if (p) {
            try {
              await tryAuthWithPwd(p);
              const res = await getMessages(holeId, undefined, 30);
              if (!disposed) {
                mergeMessages(res.messages);
                setHasMore(res.hasMore);
                if (res.stats) setHoleStats(res.stats);
              }
              return;
            } catch (e2) {
              showError((e2 as Error)?.message || '登录过期且重新进入失败');
              setAuthState('need-pwd');
              return;
            }
          }
        }
        if (!disposed) showError((err as Error)?.message || '消息加载失败');
      }
    };
    void loadInitial();

    const p2p = new P2PManager({
      holeId,
      myPeerId: MY_PEER_ID,
      sendSignal: (to, data) => wsRef.current?.sendSignal(to, data) ?? false,
      getStunConfig: () => ({
        stunUrls: configRef.current.stunUrls,
        stunEnabled: configRef.current.stunEnabled,
        stunPort: configRef.current.stunPort,
      }),
    });
    p2pRef.current = p2p;
    const unsubP2p = p2p.subscribe(() => setP2pTick((t) => t + 1));

    const ws = new ChatSocket(holeId, MY_PEER_ID, tag, {
      onStatus: (connected) => {
        if (disposed) return;
        setWsConnected(connected);
        if (connected) {
          void syncLatest();
          if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
          }
        } else if (pollTimer === null) {
          pollTimer = window.setInterval(() => {
            if (!ws.connected) void syncLatest();
          }, 8000);
        }
      },
      onReconnectSync: () => void syncLatest(),
      onEvent: (ev) => {
        if (disposed) return;
        if (ev.type === 'hello') {
          setOnlineCount(ev.onlineCount);
          setOnlinePeers(ev.peers || []);
          onlinePeersRef.current = ev.peers || [];
        } else if (ev.type === 'peer-joined') {
          setOnlineCount(ev.onlineCount);
          setOnlinePeers((prev) => {
            const next = prev.some((p) => p.peerId === ev.peer.peerId) ? prev : [...prev, ev.peer];
            onlinePeersRef.current = next;
            return next;
          });
        } else if (ev.type === 'peer-left') {
          setOnlineCount(ev.onlineCount);
          setOnlinePeers((prev) => {
            const next = prev.filter((p) => p.peerId !== ev.peerId);
            onlinePeersRef.current = next;
            return next;
          });
          p2p.peerLeft(ev.peerId);
        } else if (ev.type === 'msg.new') {
          const m = ev.message;
          const el = scrollRef.current;
          const nearBottom = el ? el.scrollHeight - el.scrollTop - el.clientHeight < 150 : true;
          const isOwn = m.peerId === MY_PEER_ID;
          const isNew = !messagesRef.current.some((x) => x.id === m.id);
          mergeMessages([m]);
          if (isNew) {
            const addedBytes =
              m.kind === 'file'
                ? Number(m.meta?.size || 0)
                : m.kind === 'burn'
                  ? 0
                  : new TextEncoder().encode(m.content || '').length;
            setHoleStats((prev) =>
              prev
                ? {
                    validMessages: prev.validMessages + 1,
                    validBytes: prev.validBytes + addedBytes,
                  }
                : prev,
            );
            if (m.kind === 'burn' && !isOwn) {
              setLastBurnNotice({ id: m.id, senderTag: m.senderTag, createdAt: m.createdAt });
            }
          }
          if (nearBottom || isOwn) {
            nearBottomRef.current = true;
          } else {
            setUnreadCount((n) => n + 1);
          }
        } else if (ev.type === 'msg.update') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === ev.id
                ? {
                    ...m,
                    expireAt: ev.expireAt !== undefined ? ev.expireAt : m.expireAt,
                    peerId: ev.peerId !== undefined ? ev.peerId : m.peerId,
                  }
                : m,
            ),
          );
        } else if (ev.type === 'msg.burned') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === ev.id
                ? { ...m, burned: true, burnedBy: ev.burnedBy, burnedAt: ev.burnedAt }
                : m,
            ),
          );
          setLastBurnNotice((prev) => (prev && prev.id === ev.id ? null : prev));
        } else if (ev.type === 'signal') {
          void p2p.handleSignal(ev.from, ev.data);
        }
      },
    });
    wsRef.current = ws;
    ws.start();

    const wsPollStart = window.setTimeout(() => {
      if (!disposed && !ws.connected && pollTimer === null) {
        pollTimer = window.setInterval(() => {
          if (!ws.connected) void syncLatest();
        }, 8000);
      }
    }, 6000);

    const w = window as unknown as Record<string, unknown>;
    w.__whDebug = {
      p2p,
      myPeerId: MY_PEER_ID,
      getMyPeerId: () => MY_PEER_ID,
      getHoleId: () => holeId,
      getOnlinePeers: () => onlinePeersRef.current,
      getMessages: () => messagesRef.current,
      ws: () => ws,
    };

    const expireTimer = window.setInterval(() => {
      const now = Math.floor(Date.now() / 1000);
      setNowSec(now);
      setMessages((prev) =>
        prev.some((m) => m.expireAt > 0 && m.expireAt <= now)
          ? prev.filter((m) => m.expireAt === 0 || m.expireAt > now)
          : prev,
      );
    }, 30_000);

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (p2p.hasActiveTransfer()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = () => ws.close();
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      disposed = true;
      window.clearTimeout(wsPollStart);
      window.clearInterval(expireTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      unsubP2p();
      ws.close();
      p2p.close();
      if (wsRef.current === ws) wsRef.current = null;
      if (p2pRef.current === p2p) p2pRef.current = null;
      const curDebug = w.__whDebug as { p2p?: P2PManager } | undefined;
      if (curDebug?.p2p === p2p) delete w.__whDebug;
    };
  }, [authState, holeId, tag, mergeMessages, showError, syncLatest, tryAuthWithPwd]);

  const loadEarlier = useCallback(async () => {
    if (loadingMore || !messagesRef.current.length) return;
    const oldestId = messagesRef.current[0].id;
    const el = scrollRef.current;
    setLoadingMore(true);
    try {
      const res = await getMessages(holeId, oldestId, 30);
      if (el) prependAdjust.current = { height: el.scrollHeight, top: el.scrollTop };
      setMessages((prev) => sortUniqueMessages([...res.messages, ...prev]));
      setHasMore(res.hasMore);
      if (res.stats) setHoleStats(res.stats);
    } catch (err) {
      showError((err as Error)?.message || '历史消息加载失败');
    } finally {
      setLoadingMore(false);
    }
  }, [holeId, loadingMore, showError]);

  const handleManualRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await syncLatest();
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, syncLatest]);

  const extendHandler = useCallback(
    async (id: number, expireKey: string, _kind: MessageKind) => {
      const r = await extendMessage(holeId, id, expireKey);
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, expireAt: r.expireAt } : m)));
    },
    [holeId],
  );

  const bindPeerHandler = useCallback(
    async (msgId: number, peerId: string) => {
      const r = await p2pBind(holeId, msgId, peerId, tag);
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, peerId: r.peerId } : m)));
    },
    [holeId, tag],
  );

  const markSentFile = useCallback((fileId: string) => {
    addSentFileId(fileId);
    setSentFileIds(getSentFileIds());
  }, []);

  const sendBurnMessage = useCallback(
    async (content: string, expireKey: string, meta?: Record<string, unknown>) => {
      const msg = await postMessage(holeId, {
        kind: 'burn',
        content,
        meta: meta ?? {},
        expireKey: expireKey || 'never',
        peerId: MY_PEER_ID,
        senderTag: tag,
      });
      mergeMessages([msg]);
      nearBottomRef.current = true;
      return msg;
    },
    [holeId, tag, mergeMessages],
  );

  const openBurnMessage = useCallback(
    async (msgId: number) => {
      try {
        const res = await burnOpenMessage(holeId, msgId, tag);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? { ...m, burned: true, burnedBy: tag, burnedAt: Math.floor(Date.now() / 1000) }
              : m,
          ),
        );
        setLastBurnNotice((prev) => (prev && prev.id === msgId ? null : prev));
        return res;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setMessages((prev) =>
            prev.map((m) => (m.id === msgId ? { ...m, burned: true } : m)),
          );
        }
        throw err;
      }
    },
    [holeId, tag],
  );

  const clearLastBurnNotice = useCallback(() => setLastBurnNotice(null), []);

  if (authState === 'loading' || authState === 'need-pwd') {
    const submitManualPwd = async () => {
      const p = pwdInput.join('.');
      if (p === '..') return;
      if (!isValidPwd(p)) {
        setAuthError('口令格式不正确');
        return;
      }
      setAuthBusy(true);
      setAuthError('');
      try {
        const ok = await tryAuthWithPwd(p);
        if (ok) setAuthState('ready');
      } catch (err) {
        setAuthError((err as Error)?.message || '口令验证失败');
      } finally {
        setAuthBusy(false);
      }
    };

    const previewPwd = pwdInput.join('.');
    const hasPart = Boolean(pwdInput[0] || pwdInput[1] || pwdInput[2]);

    return (
      <div className="min-h-screen bg-gray-100 flex flex-col">
        <header className="w-full bg-white/90 backdrop-blur-sm border-b border-gray-200">
          <div className="max-w-7xl mx-auto px-4 py-3.5 flex justify-between items-center">
            <Link to="/" className="flex items-center space-x-2.5">
              <img src="/logo.png" alt="口令树洞" className="h-8 w-8" />
              <span className="text-base font-bold text-primary leading-tight">
                {import.meta.env.VITE_SITE_NAME || '口令树洞'}
              </span>
            </Link>
            <Link to="/" className="text-sm text-gray-600 hover:text-primary">
              返回首页
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 bg-white/90">
          <div
            className="relative bg-cover bg-center rounded-lg shadow-xl w-full max-w-[900px] min-h-[480px] flex items-center justify-center p-4 overflow-hidden"
            style={{ backgroundImage: 'url(/background.jpg)' }}
          >
            <div className="bg-white/92 backdrop-blur-sm p-6 rounded-lg shadow-lg w-full max-w-[360px]">
              <h1 className="text-base font-bold text-gray-800 mb-1">
                进入树洞 <span className="font-mono text-primary text-sm">{holeId.slice(0, 8)}…</span>
              </h1>
              {authState === 'loading' ? (
                <p className="mt-4 text-sm text-gray-500">正在验证树洞凭证…</p>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitManualPwd();
                  }}
                  className="mt-3 space-y-4"
                >
                  <p className="text-xs text-gray-600 leading-relaxed">
                    为保护树洞隐私，凭链接直接访问需验证对应的三段口令：
                  </p>
                  <PasswordBoxes
                    variant="classic"
                    values={pwdInput}
                    onChange={(v) => {
                      setPwdInput(v);
                      setAuthError('');
                    }}
                    onSubmit={() => void submitManualPwd()}
                    autoFocus
                  />
                  <p className="text-center text-xxs text-gray-500">
                    X,Y,Z分别由0~6个英文、数字、下划线或中文字符组成
                  </p>
                  {authError && (
                    <p className="text-red-500 text-xs text-center" role="alert">
                      {authError}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full py-2 px-4 bg-primary text-white rounded hover:bg-opacity-90 disabled:opacity-60 text-sm font-medium transition-colors"
                  >
                    {authBusy ? '验证中…' : '验证并进入'}
                    {hasPart && <span className="ml-2 text-xs text-gray-100 font-mono">{previewPwd}</span>}
                  </button>
                </form>
              )}
            </div>
          </div>
        </main>

        <Footer />
      </div>
    );
  }

  return (
    <HoleSessionContext.Provider
      value={{
        holeId,
        pwdKnown,
        tag,
        myPeerId: MY_PEER_ID,
        config,
        messages,
        holeStats,
        hasMore,
        loadingMore,
        refreshing,
        wsConnected,
        onlineCount,
        onlinePeers,
        sentFileIds,
        nowSec,
        p2p: p2pRef.current,
        notice,
        setNotice,
        showNotice,
        showError,
        mergeMessages,
        syncLatest,
        loadEarlier,
        handleManualRefresh,
        extendHandler,
        bindPeerHandler,
        markSentFile,
        openBurnMessage,
        sendBurnMessage,
        lastBurnNotice,
        clearLastBurnNotice,
        scrollRef,
        nearBottomRef,
        prependAdjust,
        unreadCount,
        setUnreadCount,
        initialScrollDone,
        lastMaxMsgIdRef,
      }}
    >
      {children ?? <Outlet />}
    </HoleSessionContext.Provider>
  );
}
