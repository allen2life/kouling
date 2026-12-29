import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { ApiError, postMessage, uploadFile } from '../api';
import { loadBurnSoundPref } from '../burn/burnAudio';
import BurnRevealOverlay from '../burn/BurnRevealOverlay';
import InkDissolveCanvas from '../burn/InkDissolveCanvas';
import { CODE_LANGS } from '../codeLangs';
import { useHoleSession } from '../context/HoleSessionContext';
import { formatShortHash, uuidV4 } from '../pwd';
import { formatBytes } from '../p2p/protocol';
import { copyTextToClipboard, fmtNumber, isSupportedServerImage } from '../utils';
import type { Message } from '../types';
import MessageItem from '../components/MessageItem';
import Modal from '../components/Modal';
import HandwritingModal from '../components/HandwritingModal';
import LoongDockButton from '../components/LoongDockButton';
import { NicknameModal, OnlinePeersModal, PencilMiniIcon } from '../components/PresenceModals';

const LazyCodeMirrorPane = lazy(() => import('../components/CodeMirrorPane'));

const DEFAULT_INPUT_HEIGHT = 152;
const MIN_INPUT_HEIGHT = 112;
const MIN_MSG_HEIGHT = 180;

interface ImageFallbackState {
  file: File;
  title: string;
  reason: string;
}

export default function Room() {
  const {
    holeId,
    roomTokenKnown,
    tag,
    isCustomTag,
    updateTag,
    resetTagToRandom,
    myPeerId,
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
    p2p,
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
    scrollRef,
    nearBottomRef,
    prependAdjust,
    unreadCount,
    setUnreadCount,
    initialScrollDone,
    lastMaxMsgIdRef,
  } = useHoleSession();

  const [activeExtendMsgId, setActiveExtendMsgId] = useState<number | null>(null);
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);
  const [peersModalOpen, setPeersModalOpen] = useState(false);

  // 输入区与分栏状态
  const [inputKind, setInputKind] = useState<'text' | 'code'>('text');
  const [codeLang, setCodeLang] = useState('cpp');
  const [codeLineWrap, setCodeLineWrap] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : true,
  );
  const [draft, setDraft] = useState('');
  const [textExpire, setTextExpire] = useState('2h');
  const [fileExpire, setFileExpire] = useState('2h');
  const [sending, setSending] = useState(false);
  const [burnMenuOpen, setBurnMenuOpen] = useState(false);
  const burnLongPressTimerRef = useRef<number | null>(null);
  const burnLongPressFiredRef = useRef(false);
  const burnMenuRef = useRef<HTMLDivElement | null>(null);
  const burnBtnRef = useRef<HTMLButtonElement | null>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [inputAreaHeight, setInputAreaHeight] = useState(DEFAULT_INPUT_HEIGHT);
  const userInputHeightRef = useRef(DEFAULT_INPUT_HEIGHT);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);

  // 阅后即焚：发送墨屑过渡、发件人确认、沉浸阅读浮层
  const [sendDissolveText, setSendDissolveText] = useState<string | null>(null);
  const [sendDissolveRunId, setSendDissolveRunId] = useState(0);
  const [confirmSelfOpen, setConfirmSelfOpen] = useState<Message | null>(null);
  const [revealedBurn, setRevealedBurn] = useState<{
    text: string;
    format: 'text' | 'ink';
    senderTag: string;
  } | null>(null);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // 图片直传进度 & 超限转 P2P 弹窗
  const [imageUploading, setImageUploading] = useState<{ name: string; pct: number } | null>(null);
  const [imageFallback, setImageFallback] = useState<ImageFallbackState | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const dragCounterRef = useRef(0);

  // 二维码弹窗
  const [qrOpen, setQrOpen] = useState(false);
  const [handwritingOpen, setHandwritingOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrCopied, setQrCopied] = useState(false);
  const qrCopyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (qrCopyTimerRef.current !== null) window.clearTimeout(qrCopyTimerRef.current);
      if (burnLongPressTimerRef.current !== null) window.clearTimeout(burnLongPressTimerRef.current);
    };
  }, []);

  // 点击空白处或按 Esc 关闭火漆期限菜单
  useEffect(() => {
    if (!burnMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (burnMenuRef.current?.contains(target) || burnBtnRef.current?.contains(target)) return;
      setBurnMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBurnMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [burnMenuOpen]);

  // 全屏编辑时监听 Esc 与移动端 visualViewport
  useEffect(() => {
    if (!composerExpanded) {
      setViewportHeight(null);
      return;
    }
    if (inputKind !== 'code') composerRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setComposerExpanded(false);
    };
    window.addEventListener('keydown', onKey);

    const vv = window.visualViewport;
    const syncViewport = () => {
      if (vv) setViewportHeight(Math.round(vv.height));
    };
    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    return () => {
      window.removeEventListener('keydown', onKey);
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
    };
  }, [composerExpanded, inputKind]);

  useEffect(() => {
    const onResize = () => {
      const maxInput = Math.max(MIN_INPUT_HEIGHT, window.innerHeight - 64 - MIN_MSG_HEIGHT);
      setInputAreaHeight(Math.min(userInputHeightRef.current, maxInput));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 滚动位置保持与自动滚底
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependAdjust.current) {
      const { height, top } = prependAdjust.current;
      el.scrollTop = el.scrollHeight - height + top;
      prependAdjust.current = null;
      return;
    }
    const maxId = messages.length > 0 ? messages[messages.length - 1].id : 0;
    if (!initialScrollDone.current) {
      if (messages.length > 0) {
        el.scrollTop = el.scrollHeight;
        initialScrollDone.current = true;
        lastMaxMsgIdRef.current = maxId;
      }
      return;
    }
    if (maxId > lastMaxMsgIdRef.current) {
      lastMaxMsgIdRef.current = maxId;
      if (nearBottomRef.current) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      }
    }
  }, [messages, scrollRef, prependAdjust, initialScrollDone, lastMaxMsgIdRef, nearBottomRef]);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    nearBottomRef.current = true;
    setUnreadCount(0);
  };

  // 二维码与分享链接：/hole/<roomHash>#<roomToken>（# 后内容浏览器不会发给服务器，且不含明文口令）
  const inviteLink = roomTokenKnown
    ? `${location.origin}/hole/${encodeURIComponent(holeId)}#${roomTokenKnown}`
    : '';
  const shortHash = formatShortHash(holeId);

  useEffect(() => {
    setQrDataUrl('');
  }, [inviteLink]);

  const openQr = async () => {
    setQrOpen(true);
    setQrCopied(false);
    if (!qrDataUrl && inviteLink) {
      try {
        setQrDataUrl(await QRCode.toDataURL(inviteLink, { width: 220, margin: 2 }));
      } catch {
        showError('二维码生成失败');
      }
    }
  };

  const copyInviteFromQr = async () => {
    if (!inviteLink) return;
    const ok = await copyTextToClipboard(inviteLink);
    if (!ok) {
      showError('复制邀请链接失败');
      return;
    }
    if (qrCopyTimerRef.current !== null) window.clearTimeout(qrCopyTimerRef.current);
    setQrCopied(true);
    qrCopyTimerRef.current = window.setTimeout(() => {
      setQrCopied(false);
      qrCopyTimerRef.current = null;
    }, 3000);
  };

  // 可拖拽水平分割线
  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = userInputHeightRef.current;
    const maxInput = Math.max(MIN_INPUT_HEIGHT, window.innerHeight - 64 - MIN_MSG_HEIGHT);

    const onMove = (ev: PointerEvent) => {
      const deltaY = startY - ev.clientY;
      const nextHeight = Math.min(maxInput, Math.max(MIN_INPUT_HEIGHT, Math.round(startHeight + deltaY)));
      userInputHeightRef.current = nextHeight;
      setInputAreaHeight(nextHeight);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // 发送阅后即焚（默认未读永存，也可通过长按/右键菜单选择兜底期限）
  const sendBurnNow = async (expireKey = 'never') => {
    const content = draft;
    if (!content.trim() || sending || imageUploading || inputKind !== 'text') return;
    setBurnMenuOpen(false);
    const byteLen = new TextEncoder().encode(content).byteLength;
    if (byteLen > config.maxBurnBytes) {
      showError(`阅后即焚消息超过 ${Math.floor(config.maxBurnBytes / 1024)}KB 上限`);
      return;
    }
    setSending(true);
    try {
      await sendBurnMessage(content, expireKey);
      setSendDissolveText(content.trim());
      setSendDissolveRunId((n) => n + 1);
      setDraft('');
      if (composerExpanded) setComposerExpanded(false);
      nearBottomRef.current = true;
    } catch (err) {
      showError((err as Error)?.message || '发送密信失败');
    } finally {
      setSending(false);
    }
  };

  const canSendBurn = inputKind === 'text' && Boolean(draft.trim()) && !sending && !imageUploading;

  const clearBurnLongPress = () => {
    if (burnLongPressTimerRef.current !== null) {
      window.clearTimeout(burnLongPressTimerRef.current);
      burnLongPressTimerRef.current = null;
    }
  };

  // 发送普通文字 / 代码
  const sendText = async () => {
    const content = draft;
    if (!content.trim() || sending) return;
    if (content.length > config.maxTextLen) {
      showError(`内容超长（最多 ${config.maxTextLen} 字）`);
      return;
    }
    setSending(true);
    try {
      const msg = await postMessage(holeId, {
        kind: inputKind,
        content,
        meta: inputKind === 'code' ? { lang: codeLang } : {},
        expireKey: textExpire,
        peerId: myPeerId,
        senderTag: tag,
      });
      mergeMessages([msg]);
      setDraft('');
      if (composerExpanded) setComposerExpanded(false);
      nearBottomRef.current = true;
      void syncLatest();
    } catch (err) {
      showError((err as Error)?.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  // 拆封阅后即焚（含发件人防误触二次确认）
  const doOpenBurn = async (msg: Message) => {
    setConfirmSelfOpen(null);
    try {
      const res = await openBurnMessage(msg.id);
      const format = res.meta?.format === 'ink' || msg.meta?.format === 'ink' ? 'ink' : 'text';
      setRevealedBurn({ text: res.content, format, senderTag: res.senderTag });
    } catch (err) {
      showError((err as Error)?.message || '拆封失败，可能已被焚毁');
    }
  };

  const handleOpenBurnClick = (msg: Message) => {
    if (msg.peerId && msg.peerId === myPeerId) {
      setConfirmSelfOpen(msg);
      return;
    }
    void doOpenBurn(msg);
  };

  // 点对点直传发送
  const sendViaP2P = async (file: File) => {
    if (!p2p) return;
    if (file.size <= 0) {
      showError('空文件（0 字节）不支持点对点直传');
      return;
    }
    const fileId = uuidV4();
    p2p.registerLocalFile(fileId, file);
    try {
      const msg = await postMessage(holeId, {
        kind: 'p2p_file',
        content: file.name,
        meta: { fileId, size: file.size, mime: file.type || 'application/octet-stream' },
        expireKey: fileExpire,
        peerId: myPeerId,
        senderTag: tag,
      });
      markSentFile(fileId);
      mergeMessages([msg]);
      setImageFallback(null);
      if (composerExpanded) setComposerExpanded(false);
      nearBottomRef.current = true;
      showNotice(`已发出点对点直传卡片「${file.name}」，请保持页面打开等待对方接收`, 'info');
      void syncLatest();
    } catch (err) {
      p2p.unregisterLocalFile(fileId);
      showError((err as Error)?.message || '点对点名片发送失败');
    }
  };

  // 图片直传至服务器 R2（≤5MB），超限/配额满弹窗引导转 P2P
  const uploadImageDirect = async (file: File): Promise<boolean> => {
    if (imageUploading) return false;
    if (composerExpanded) setComposerExpanded(false);

    if (file.size > config.fileMaxBytes) {
      setImageFallback({
        file,
        title: '图片超过服务器保存上限',
        reason: `当前图片大小 ${formatBytes(file.size)}，超过了服务器临时保存上限（${formatBytes(config.fileMaxBytes)}）。可以改为浏览器点对点直传，不限大小且不经过服务器。`,
      });
      return false;
    }

    setImageUploading({ name: file.name || '图片', pct: 0 });
    try {
      const msg = await uploadFile(holeId, file, fileExpire, myPeerId, tag, (pct) => {
        setImageUploading((prev) => (prev ? { ...prev, pct } : null));
      });
      mergeMessages([msg]);
      nearBottomRef.current = true;
      void syncLatest();
      return true;
    } catch (err) {
      const status = (err as ApiError)?.status || 0;
      const errText = (err as Error)?.message || '图片上传失败';
      if (status === 413 || status === 400) {
        setImageFallback({
          file,
          title: status === 413 ? '服务器临时空间已达上限' : '该图片格式不支持服务器暂存',
          reason: `${errText}。你可以一键改为浏览器点对点直传发送原文件。`,
        });
      } else {
        showError(errText);
      }
      return false;
    } finally {
      setImageUploading(null);
    }
  };

  const handleIncomingFile = (file: File | null | undefined, forceP2P = false) => {
    if (!file) return;
    if (forceP2P || !isSupportedServerImage(file)) {
      void sendViaP2P(file);
      return;
    }
    void uploadImageDirect(file);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDragOver(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) handleIncomingFile(files[0], false);
  };

  const onPasteFile = (e: React.ClipboardEvent) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      handleIncomingFile(files[0], false);
    }
  };

  const burnUnreadCount = messages.filter((m) => m.kind === 'burn' && !m.burned).length;

  return (
    <div
      className="h-[100dvh] flex flex-col overflow-hidden bg-gray-50"
      onDragEnter={(e) => {
        e.preventDefault();
        dragCounterRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      {/* 精简经典顶栏 */}
      <header className="shrink-0 w-full bg-white/90 backdrop-blur-sm border-b border-gray-200 z-20">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex justify-between items-center gap-2">
          <div className="flex items-center space-x-2 min-w-0">
            <Link to="/" className="flex items-center shrink-0" title="返回首页">
              <img src="/logo.png" alt="口令树洞" className="h-8 w-8" />
            </Link>
            <div className="flex items-center gap-1 min-w-0">
              <span className="font-mono font-semibold text-gray-800 text-sm sm:text-base truncate">
                {shortHash}
              </span>
              <button
                type="button"
                onClick={() => void openQr()}
                disabled={!roomTokenKnown}
                className="p-1.5 text-gray-500 hover:text-primary hover:bg-gray-100 rounded-lg disabled:opacity-40 transition-colors shrink-0"
                title="查看树洞二维码并复制分享链接"
                aria-label="查看二维码"
              >
                <QrCodeIcon />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 text-xs text-gray-500">
            <Link
              to={`/hole/${encodeURIComponent(holeId)}/burn`}
              className="shrink-0 inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-full bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 font-medium transition-colors"
              title="进入全屏沉浸「焚语秘境」（共享当前实时连接）"
            >
              <span aria-hidden="true">🔥</span>
              <span className="hidden sm:inline">焚语秘境</span>
              {burnUnreadCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[10px] leading-4">
                  {burnUnreadCount}
                </span>
              )}
            </Link>

            <button
              type="button"
              onClick={() => setNicknameModalOpen(true)}
              title={`当前昵称：${tag}（点击修改）`}
              aria-label={`修改昵称，当前为 ${tag}`}
              className="inline-flex items-center gap-1 min-w-0 max-w-[92px] sm:max-w-[144px] px-2 sm:px-2.5 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200/80 border border-gray-200 text-gray-700 font-medium transition-colors"
            >
              <span className="truncate">{tag}</span>
              <PencilMiniIcon />
            </button>

            <button
              type="button"
              onClick={() => setPeersModalOpen(true)}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-full hover:bg-gray-100 transition-colors"
              title={wsConnected ? '查看在线成员（实时连接正常）' : '查看在线成员（正在重新连接）'}
              aria-label={`查看在线成员，当前 ${onlineCount} 人在线`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  wsConnected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
                }`}
              />
              <span className="text-gray-700 font-medium">
                {onlineCount}
                <span className="hidden sm:inline"> 人在线</span>
                <span className="sm:hidden"> 人</span>
              </span>
            </button>

            {holeStats && (
              <div
                className="hidden sm:flex shrink-0 items-center gap-1 text-xs text-gray-500"
                title={`本洞有效消息 ${holeStats.validMessages} 条，占用 ${formatBytes(holeStats.validBytes)}`}
              >
                <span>{fmtNumber(holeStats.validMessages)} 条</span>
                <span>·</span>
                <span>{formatBytes(holeStats.validBytes)}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              disabled={refreshing}
              className="shrink-0 p-1.5 text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors"
              title="手动刷新"
              aria-label="刷新消息"
            >
              <RefreshIcon spinning={refreshing} />
            </button>

            <LoongDockButton compact />
          </div>
        </div>
      </header>

      {/* 轻提示 / 错误横幅 */}
      {notice && (
        <div
          className="shrink-0 mx-auto w-full max-w-4xl px-3 sm:px-4 pt-2 z-10"
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <div
            className={`rounded-lg border px-3.5 py-2 text-xs sm:text-sm flex items-center justify-between gap-2 ${
              notice.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-indigo-50 border-indigo-200 text-indigo-800'
            }`}
          >
            <span className="wh-pre-wrap">{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
              className="opacity-60 hover:opacity-100 text-base leading-none px-1 shrink-0"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* 消息流 */}
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          nearBottomRef.current = dist < 150;
          if (nearBottomRef.current) setUnreadCount(0);
          if (el.scrollTop === 0 && hasMore && !loadingMore) void loadEarlier();
        }}
        onPaste={onPasteFile}
        className={`flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-3 relative ${
          dragOver ? 'bg-indigo-50/70' : ''
        }`}
      >
        {dragOver && (
          <div className="sticky top-2 z-20 mx-auto max-w-md rounded-xl bg-primary text-white text-center py-2.5 px-4 text-sm font-medium shadow-lg">
            松开发送（≤{formatBytes(config.fileMaxBytes)} 图片暂存服务器，其余文件走 P2P 直传）
          </div>
        )}

        <div className="max-w-4xl mx-auto space-y-3">
          {hasMore && (
            <div className="text-center py-1">
              <button
                type="button"
                onClick={() => void loadEarlier()}
                disabled={loadingMore}
                className="px-4 py-1.5 rounded-full bg-white border border-gray-200 text-xs text-gray-600 hover:text-primary hover:border-indigo-200 shadow-xs disabled:opacity-50"
              >
                {loadingMore ? '加载中…' : '加载更早消息'}
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <div className="py-20 text-center text-gray-400">
              <p className="text-base font-medium text-gray-500">树洞还很安静</p>
              <p className="text-xs mt-2">
                发文字、代码、阅后即焚密信；≤{formatBytes(config.fileMaxBytes)} 图片暂存，任意文件点对点直传
              </p>
            </div>
          ) : (
            messages.map((m) => (
              <MessageItem
                key={m.id}
                message={m}
                holeId={holeId}
                myPeerId={myPeerId}
                nowSec={nowSec}
                onlinePeers={onlinePeers}
                p2p={p2p}
                sentFileIds={sentFileIds}
                memoryLimit={config.memoryReceiveLimit}
                textTiers={config.textExpireTiers}
                fileTiers={config.fileExpireTiers}
                isExtendOpen={activeExtendMsgId === m.id}
                onToggleExtend={(id) =>
                  setActiveExtendMsgId((prev) => (prev === id ? null : id))
                }
                onExtend={extendHandler}
                onBindPeer={bindPeerHandler}
                onOpenBurn={handleOpenBurnClick}
                onMarkSent={markSentFile}
                onError={showError}
              />
            ))
          )}
        </div>
      </div>

      {/* 新消息悬浮提示 */}
      {unreadCount > 0 && (
        <div className="relative h-0 z-30">
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute right-4 sm:right-8 -top-11 px-3 py-1.5 rounded-full bg-primary text-white text-xs font-medium shadow-lg hover:bg-opacity-90 flex items-center gap-1"
          >
            <ArrowDownIcon />
            <span>有 {unreadCount} 条新消息</span>
          </button>
        </div>
      )}

      {/* 拖拽分割线 */}
      {!composerExpanded && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖拽调节输入框高度"
          onPointerDown={handleDividerPointerDown}
          className="hidden sm:flex shrink-0 h-2 cursor-row-resize bg-gray-200/80 hover:bg-indigo-200 items-center justify-center transition-colors select-none touch-none"
        >
          <span className="w-10 h-1 rounded-full bg-gray-400/70" />
        </div>
      )}

      {/* 底部输入区 */}
      <footer
        className={
          composerExpanded
            ? 'fixed inset-x-0 top-0 z-50 bg-white p-3 sm:p-4 flex flex-col wh-safe-bottom'
            : 'shrink-0 bg-white border-t sm:border-t-0 border-gray-200 px-3 sm:px-4 pt-2.5 pb-2.5 wh-safe-bottom flex flex-col'
        }
        style={
          composerExpanded
            ? { height: viewportHeight ? `${viewportHeight}px` : '100dvh' }
            : { height: `${inputAreaHeight}px` }
        }
      >
        <div className="max-w-4xl mx-auto w-full flex-1 min-h-0 flex flex-col">
          {imageUploading && (
            <div className="mb-1.5 flex items-center gap-2 text-xs text-primary bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-1.5 shrink-0">
              <span className="truncate flex-1">正在发送图片：{imageUploading.name}</span>
              <div className="w-20 h-1.5 bg-white rounded-full overflow-hidden shrink-0">
                <div className="h-full bg-primary transition-all" style={{ width: `${imageUploading.pct}%` }} />
              </div>
              <span className="font-mono shrink-0">{imageUploading.pct}%</span>
            </div>
          )}

          {/* 主编辑容器（外层 relative 承载火漆期限浮层避免被 overflow-hidden 裁剪） */}
          <div className="relative flex-1 min-h-0 flex flex-col">
            <div className="relative flex-1 min-h-0 flex flex-col rounded-lg border border-gray-300 bg-white focus-within:border-primary focus-within:ring-2 focus-within:ring-indigo-100 overflow-hidden">
            {/* 焚语发送瞬间的墨屑消散过渡层 */}
            {sendDissolveText && (
              <InkDissolveCanvas
                text={sendDissolveText}
                runId={sendDissolveRunId}
                inkColor="#7c2d12"
                fontSize={16}
                durationMs={950}
                soundEnabled={loadBurnSoundPref()}
                className="absolute inset-0 z-20 w-full h-full"
                onComplete={() => setSendDissolveText(null)}
              />
            )}

            {inputKind === 'code' ? (
              <div className="flex-1 min-h-0 flex flex-col bg-[#282c34]">
                <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-1 bg-[#21252b] border-b border-white/10 pr-10">
                  <div className="flex items-center gap-2">
                    <select
                      value={codeLang}
                      onChange={(e) => setCodeLang(e.target.value)}
                      aria-label="选择代码语言"
                      className="text-xs rounded bg-[#2c313a] text-gray-200 border border-white/10 px-2 py-0.5 outline-none focus:border-primary"
                    >
                      {CODE_LANGS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setCodeLineWrap((v) => !v)}
                      className="text-[11px] px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-gray-200 transition-colors"
                    >
                      {codeLineWrap ? '换行: 开' : '换行: 关'}
                    </button>
                  </div>
                  <span className="hidden sm:inline text-[11px] text-gray-400">
                    Tab 缩进 · Ctrl+Enter 发送
                  </span>
                </div>

                <div className="flex-1 min-h-0 pb-11">
                  <Suspense
                    fallback={
                      <div className="w-full h-full flex items-center justify-center text-xs text-gray-400 bg-[#282c34]">
                        正在加载代码编辑器…
                      </div>
                    }
                  >
                    <LazyCodeMirrorPane
                      value={draft}
                      lang={codeLang}
                      lineWrapping={codeLineWrap}
                      placeholder="粘贴或编写代码…（Ctrl + Enter 发送）"
                      maxLength={config.maxTextLen}
                      autoFocus
                      onChange={setDraft}
                      onSubmit={() => void sendText()}
                      onEscape={composerExpanded ? () => setComposerExpanded(false) : undefined}
                      onPasteFile={(file) => handleIncomingFile(file, false)}
                    />
                  </Suspense>
                </div>
              </div>
            ) : (
              <textarea
                ref={composerRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value.slice(0, config.maxTextLen))}
                onPaste={onPasteFile}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void sendText();
                  } else if (e.key === 'Escape' && composerExpanded) {
                    setComposerExpanded(false);
                  }
                }}
                placeholder="输入消息…（Ctrl + Enter 发送，支持粘贴截图或拖入文件）"
                className="w-full flex-1 min-h-0 resize-none bg-transparent px-3 pt-2.5 pb-11 pr-9 text-base sm:text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none"
              />
            )}

            {/* 右上角全屏展开按钮 */}
            <button
              type="button"
              onClick={() => setComposerExpanded((v) => !v)}
              title={composerExpanded ? '收起全屏（Esc）' : '全屏展开编辑'}
              aria-label={composerExpanded ? '收起全屏' : '全屏展开'}
              className={`absolute top-1 right-1 p-1.5 rounded transition-colors z-10 ${
                inputKind === 'code'
                  ? 'text-gray-300 hover:text-white hover:bg-white/10'
                  : 'text-gray-400 hover:text-gray-700 hover:bg-gray-100'
              }`}
            >
              {composerExpanded ? <ChevronDownIcon /> : <ChevronUpIcon />}
            </button>

            {/* 右下角工具栏 */}
            <div
              className={`absolute bottom-1.5 right-2 flex items-center gap-1.5 z-10 rounded-lg px-1 py-0.5 ${
                inputKind === 'code'
                  ? 'bg-[#21252b]/95 border border-white/10'
                  : 'bg-white/90'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setBurnMenuOpen(false);
                  setInputKind((k) => (k === 'code' ? 'text' : 'code'));
                }}
                title={inputKind === 'code' ? '切换为普通文本' : '切换为代码模式'}
                aria-label="代码模式"
                className={`p-1.5 rounded-lg transition-colors ${
                  inputKind === 'code'
                    ? 'bg-primary text-white'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-800'
                }`}
              >
                <CodeBracketIcon />
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="发送文件（100% 浏览器点对点直传，不经过服务器）"
                aria-label="点对点发送文件"
                className={`p-1.5 rounded-lg transition-colors ${
                  inputKind === 'code'
                    ? 'text-gray-300 hover:bg-white/10 hover:text-white'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-800'
                }`}
              >
                <PaperClipIcon />
              </button>

              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={Boolean(imageUploading)}
                title={`发送图片（≤${formatBytes(config.fileMaxBytes)} 直接发送，超限自动转点对点）`}
                aria-label="发送图片"
                className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 ${
                  inputKind === 'code'
                    ? 'text-gray-300 hover:bg-white/10 hover:text-white'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-800'
                }`}
              >
                <PhotoIcon />
              </button>

              <button
                type="button"
                onClick={() => setHandwritingOpen(true)}
                disabled={Boolean(imageUploading)}
                title="手写板（发送为图片）"
                aria-label="打开手写板"
                className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 ${
                  inputKind === 'code'
                    ? 'text-gray-300 hover:bg-white/10 hover:text-white'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-800'
                }`}
              >
                <PencilIcon />
              </button>

              {inputKind === 'text' && (
                <button
                  ref={burnBtnRef}
                  type="button"
                  disabled={!canSendBurn}
                  title="点击火漆发送（未读永存 · 拆封即焚）；长按或右键选择兜底期限"
                  aria-label="火漆发送"
                  aria-haspopup="menu"
                  aria-expanded={burnMenuOpen}
                  onPointerDown={() => {
                    if (!canSendBurn) return;
                    burnLongPressFiredRef.current = false;
                    clearBurnLongPress();
                    burnLongPressTimerRef.current = window.setTimeout(() => {
                      burnLongPressFiredRef.current = true;
                      setBurnMenuOpen(true);
                    }, 450);
                  }}
                  onPointerUp={clearBurnLongPress}
                  onPointerLeave={clearBurnLongPress}
                  onPointerCancel={clearBurnLongPress}
                  onContextMenu={(e) => {
                    if (!canSendBurn) return;
                    e.preventDefault();
                    clearBurnLongPress();
                    burnLongPressFiredRef.current = true;
                    setBurnMenuOpen((v) => !v);
                  }}
                  onClick={() => {
                    if (!canSendBurn) return;
                    if (burnLongPressFiredRef.current) {
                      burnLongPressFiredRef.current = false;
                      return;
                    }
                    void sendBurnNow('never');
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors select-none touch-none ${
                    canSendBurn
                      ? 'bg-rose-700 hover:bg-rose-800 text-amber-50'
                      : 'bg-gray-200 text-gray-400 cursor-not-allowed opacity-60'
                  }`}
                >
                  🔥
                </button>
              )}

              <button
                type="button"
                onClick={() => void sendText()}
                disabled={sending || !draft.trim()}
                className="ml-0.5 px-3.5 py-1.5 rounded-lg bg-primary hover:bg-opacity-90 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-medium transition-colors"
              >
                {sending ? '发送中' : '发送'}
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              aria-label="选择点对点文件"
              className="hidden"
              onChange={(e) => {
                handleIncomingFile(e.target.files?.[0], true);
                e.target.value = '';
              }}
            />
            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp,image/*"
              aria-label="选择图片"
              className="hidden"
              onChange={(e) => {
                handleIncomingFile(e.target.files?.[0], false);
                e.target.value = '';
              }}
            />
            </div>

            {/* 长按/右键 🔥 弹出的火漆兜底期限选择菜单 */}
            {burnMenuOpen && (
              <div
                ref={burnMenuRef}
                role="menu"
                aria-label="选择火漆密信保存期限"
                className="absolute bottom-11 right-16 z-30 min-w-[148px] rounded-xl border border-amber-200 bg-[#fdf8ec] shadow-xl p-1.5 text-xs text-amber-950"
              >
                <div className="px-2.5 py-1 text-[11px] text-amber-900/65 font-medium">
                  🔥 火漆发送 · 未读期限
                </div>
                {config.burnExpireTiers.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="menuitem"
                    onClick={() => void sendBurnNow(t.key)}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-rose-700 hover:text-amber-50 transition-colors flex items-center justify-between gap-2"
                  >
                    <span>{t.label}</span>
                    {t.key === 'never' && (
                      <span className="text-[10px] opacity-70">默认</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 底部微调信息条 */}
          <div className="shrink-0 mt-1 flex items-center justify-between gap-2 text-[11px] text-gray-400 px-0.5">
            <div className="flex items-center gap-2">
              <select
                value={textExpire}
                onChange={(e) => setTextExpire(e.target.value)}
                aria-label="消息默认有效期"
                className="text-[11px] text-gray-500 rounded border border-gray-200 px-1.5 py-0.5 bg-gray-50 outline-none"
              >
                {config.textExpireTiers.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}后过期
                  </option>
                ))}
              </select>
              <span className="hidden sm:inline">
                图片 ≤{formatBytes(config.fileMaxBytes)} 暂存 · 点 🔥 火漆发送，长按选期限
              </span>
            </div>
            <span>
              {draft.length}/{config.maxTextLen}
            </span>
          </div>
        </div>
      </footer>

      {/* 二维码弹窗 */}
      {qrOpen && (
        <Modal hideHeader onClose={() => setQrOpen(false)}>
          <div className="flex flex-col items-center">
            <button
              type="button"
              onClick={() => void copyInviteFromQr()}
              title="点击复制邀请链接"
              className="w-full flex flex-col items-center rounded-lg p-2 hover:bg-gray-50 transition-colors cursor-pointer"
            >
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="树洞邀请二维码" className="w-52 h-52 rounded" />
              ) : (
                <div className="w-52 h-52 rounded bg-gray-100 flex items-center justify-center text-xs text-gray-400">
                  生成中…
                </div>
              )}
              <div className="mt-3 text-sm font-medium text-gray-800">
                树洞：<span className="font-mono text-primary">{shortHash}</span>
              </div>
              <div className={`mt-1 text-xs font-medium ${qrCopied ? 'text-green-600' : 'text-gray-500'}`}>
                {qrCopied ? '已复制分享链接 ✓' : '点击二维码复制分享链接，或扫码进入树洞'}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setQrOpen(false)}
              className="mt-4 w-full py-2 bg-primary hover:bg-opacity-90 text-white text-sm font-medium rounded-lg transition-colors"
            >
              关闭
            </button>
          </div>
        </Modal>
      )}

      {/* 大图超限转 P2P 弹窗 */}
      {imageFallback && (
        <Modal title={imageFallback.title} onClose={() => setImageFallback(null)}>
          <p className="text-sm text-gray-700 leading-relaxed">{imageFallback.reason}</p>
          <div className="mt-3 rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
            <div className="font-medium text-gray-800 break-all">{imageFallback.file.name}</div>
            <div className="mt-0.5">{formatBytes(imageFallback.file.size)}</div>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-gray-500">
            <span>名片有效期：</span>
            <select
              value={fileExpire}
              onChange={(e) => setFileExpire(e.target.value)}
              className="border border-gray-200 rounded px-2 py-1 bg-white text-gray-700"
            >
              {config.fileExpireTiers.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImageFallback(null)}
              className="px-4 py-2 rounded-lg bg-gray-100 text-gray-700 text-sm hover:bg-gray-200"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void sendViaP2P(imageFallback.file)}
              className="px-4 py-2 rounded-lg bg-primary hover:bg-opacity-90 text-white text-sm font-medium"
            >
              改用点对点直传
            </button>
          </div>
        </Modal>
      )}

      {/* 发件人防误触二次确认弹窗 */}
      {confirmSelfOpen && (
        <Modal title="确认拆封自己发出的密信？" onClose={() => setConfirmSelfOpen(null)}>
          <p className="text-sm text-gray-700 leading-relaxed">
            这是你自己发出的阅后即焚消息，拆封后对方将无法查看，确定拆封吗？
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmSelfOpen(null)}
              className="px-4 py-2 rounded-lg bg-gray-100 text-gray-700 text-sm hover:bg-gray-200"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void doOpenBurn(confirmSelfOpen)}
              className="px-4 py-2 rounded-lg bg-rose-700 text-white text-sm font-medium hover:bg-rose-800"
            >
              确定拆封
            </button>
          </div>
        </Modal>
      )}

      {/* 居中沉浸式阅后即焚阅读浮层 */}
      {revealedBurn && (
        <BurnRevealOverlay
          text={revealedBurn.text}
          format={revealedBurn.format}
          senderTag={revealedBurn.senderTag}
          skin="midnight"
          soundEnabled={loadBurnSoundPref()}
          mode="modal"
          onFinished={() => setRevealedBurn(null)}
        />
      )}

      {/* 手写画板弹窗 */}
      <HandwritingModal
        isOpen={handwritingOpen}
        sending={Boolean(imageUploading)}
        onClose={() => setHandwritingOpen(false)}
        onSend={uploadImageDirect}
      />

      {nicknameModalOpen && (
        <NicknameModal
          currentTag={tag}
          isCustomTag={isCustomTag}
          onSave={updateTag}
          onReset={resetTagToRandom}
          onClose={() => setNicknameModalOpen(false)}
        />
      )}

      {peersModalOpen && (
        <OnlinePeersModal
          peers={onlinePeers}
          myPeerId={myPeerId}
          myTag={tag}
          wsConnected={wsConnected}
          onEditNickname={() => {
            setPeersModalOpen(false);
            setNicknameModalOpen(true);
          }}
          onClose={() => setPeersModalOpen(false)}
        />
      )}
    </div>
  );
}

function QrCodeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM20 14v3h-1M14 20h3M20 20h1" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={`w-5 h-5 ${spinning ? 'animate-spin' : ''}`} aria-hidden="true">
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

function ArrowDownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </svg>
  );
}

function ChevronUpIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <polyline points="18 15 12 9 6 15" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CodeBracketIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5" aria-hidden="true">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function PaperClipIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5" aria-hidden="true">
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function PhotoIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
