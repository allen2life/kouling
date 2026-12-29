import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  loadBurnSkinPref,
  loadBurnSoundPref,
  saveBurnSkinPref,
  saveBurnSoundPref,
  type BurnSkin,
} from '../burn/burnAudio';
import BurnRevealOverlay from '../burn/BurnRevealOverlay';
import { encodeInkStrokes } from '../burn/inkCodec';
import InkDissolveCanvas from '../burn/InkDissolveCanvas';
import InkPadCanvas, { type InkPadHandle } from '../burn/InkPadCanvas';
import Modal from '../components/Modal';
import { NicknameModal, OnlinePeersModal, PencilMiniIcon } from '../components/PresenceModals';
import { useHoleSession } from '../context/HoleSessionContext';
import { formatShortHash } from '../pwd';
import type { Message } from '../types';

const AUTO_SEND_MS = 2800;

export default function BurnSanctuary() {
  const {
    holeId,
    tag,
    isCustomTag,
    updateTag,
    resetTagToRandom,
    myPeerId,
    config,
    messages,
    onlineCount,
    onlinePeers,
    wsConnected,
    sendBurnMessage,
    openBurnMessage,
    lastBurnNotice,
    clearLastBurnNotice,
    showError,
    notice,
    setNotice,
  } = useHoleSession();

  const [skin, setSkin] = useState<BurnSkin>(() => loadBurnSkinPref());
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => loadBurnSoundPref());
  const [inputMode, setInputMode] = useState<'text' | 'ink'>('ink');
  const [autoSend, setAutoSend] = useState(false);
  const [draft, setDraft] = useState('');
  const [strokeCount, setStrokeCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [dissolveState, setDissolveState] = useState<{
    text: string | null;
    snapshot: HTMLCanvasElement | null;
    runId: number;
  } | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);
  const [peersModalOpen, setPeersModalOpen] = useState(false);
  const [confirmSelfOpen, setConfirmSelfOpen] = useState<Message | null>(null);
  const [revealed, setRevealed] = useState<{
    text: string;
    format: 'text' | 'ink';
    senderTag: string;
  } | null>(null);
  const [vpHeight, setVpHeight] = useState<number | null>(null);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inkPadRef = useRef<InkPadHandle | null>(null);
  const isComposingRef = useRef(false);
  const autoTimerRef = useRef<number | null>(null);
  const dissolveRunSeqRef = useRef(0);

  const unreadBurns = messages.filter((m) => m.kind === 'burn' && !m.burned);

  const toggleSkin = () => {
    const next: BurnSkin = skin === 'parchment' ? 'midnight' : 'parchment';
    setSkin(next);
    saveBurnSkinPref(next);
  };

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    saveBurnSoundPref(next);
  };

  // 移动端 visualViewport 避让软键盘
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => setVpHeight(Math.round(vv.height));
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, []);

  const clearAutoTimer = useCallback(() => {
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearAutoTimer(), [clearAutoTimer]);

  const handleSendText = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || dissolveState) return;
    clearAutoTimer();
    const byteLen = new TextEncoder().encode(text).byteLength;
    if (byteLen > config.maxBurnBytes) {
      showError(`密信内容超过 ${Math.floor(config.maxBurnBytes / 1024)}KB 上限，请精简后再试`);
      return;
    }

    setSending(true);
    try {
      await sendBurnMessage(text, 'never');
      setDraft('');
      dissolveRunSeqRef.current += 1;
      setDissolveState({ text, snapshot: null, runId: dissolveRunSeqRef.current });
    } catch (err) {
      showError((err as Error)?.message || '密信发送失败');
    } finally {
      setSending(false);
    }
  }, [draft, sending, dissolveState, clearAutoTimer, config.maxBurnBytes, sendBurnMessage, showError]);

  const handleSendInk = useCallback(async () => {
    const pad = inkPadRef.current;
    if (!pad || sending || dissolveState) return;
    const strokes = pad.getStrokes();
    if (strokes.length === 0) return;
    clearAutoTimer();

    const encoded = encodeInkStrokes(strokes, {
      maxBytes: config.maxBurnInkBytes,
      maxStrokes: config.maxBurnInkStrokes,
      maxPoints: config.maxBurnInkPoints,
    });
    if (!encoded.ok) {
      showError(encoded.error);
      return;
    }

    const snapshot = pad.snapshotCanvas();
    setSending(true);
    try {
      await sendBurnMessage(encoded.data.json, 'never', { format: 'ink' });
      pad.clear();
      dissolveRunSeqRef.current += 1;
      setDissolveState({ text: null, snapshot, runId: dissolveRunSeqRef.current });
    } catch (err) {
      showError((err as Error)?.message || '手写密信发送失败');
    } finally {
      setSending(false);
    }
  }, [
    sending,
    dissolveState,
    clearAutoTimer,
    config.maxBurnInkBytes,
    config.maxBurnInkStrokes,
    config.maxBurnInkPoints,
    sendBurnMessage,
    showError,
  ]);

  const handleSend = useCallback(() => {
    if (inputMode === 'ink') {
      void handleSendInk();
    } else {
      void handleSendText();
    }
  }, [inputMode, handleSendInk, handleSendText]);

  const scheduleAutoSend = useCallback(() => {
    clearAutoTimer();
    if (!autoSend || isComposingRef.current) return;
    autoTimerRef.current = window.setTimeout(() => {
      handleSend();
    }, AUTO_SEND_MS);
  }, [autoSend, clearAutoTimer, handleSend]);

  useEffect(() => {
    if (!autoSend) {
      clearAutoTimer();
      return;
    }
    if (revealed || dissolveState) return;
    if (inputMode === 'text' && draft.trim() && !isComposingRef.current) {
      scheduleAutoSend();
    }
  }, [autoSend, inputMode, draft, revealed, dissolveState, clearAutoTimer, scheduleAutoSend]);

  // 桌面端直接打字即切回文字并聚焦输入框（若画板上已有手写笔画则不打断）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (revealed || queueOpen || confirmSelfOpen || dissolveState) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' || e.key === 'Tab') return;
      if (!(e.key.length === 1 || e.key === 'Process' || e.key === 'Backspace')) return;

      if (inputMode === 'ink') {
        if (strokeCount > 0) return;
        setInputMode('text');
        window.setTimeout(() => inputRef.current?.focus(), 0);
        return;
      }

      const el = inputRef.current;
      if (!el || document.activeElement === el) return;
      el.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [revealed, queueOpen, confirmSelfOpen, dissolveState, inputMode, strokeCount]);

  const switchMode = (next: 'text' | 'ink') => {
    if (next === inputMode) return;
    clearAutoTimer();
    setInputMode(next);
    if (next === 'text') {
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const doOpenBurn = useCallback(
    async (msg: Message) => {
      setConfirmSelfOpen(null);
      setQueueOpen(false);
      clearLastBurnNotice();
      try {
        const res = await openBurnMessage(msg.id);
        const format = res.meta?.format === 'ink' || msg.meta?.format === 'ink' ? 'ink' : 'text';
        setRevealed({ text: res.content, format, senderTag: res.senderTag });
      } catch (err) {
        showError((err as Error)?.message || '拆封失败，可能已被焚毁');
      }
    },
    [openBurnMessage, clearLastBurnNotice, showError],
  );

  const requestOpenBurn = (msg: Message) => {
    if (msg.peerId && msg.peerId === myPeerId) {
      setConfirmSelfOpen(msg);
      return;
    }
    void doOpenBurn(msg);
  };

  const isParchment = skin === 'parchment';
  const inkColor = isParchment ? '#241f19' : '#f1e7d0';
  const hasContent = inputMode === 'ink' ? strokeCount > 0 : Boolean(draft.trim());

  return (
    <div
      className={`fixed inset-0 flex flex-col overflow-hidden transition-colors duration-500 ${
        isParchment
          ? 'bg-gradient-to-br from-[#f8f1e1] via-[#f2e6cb] to-[#e7d6b0] text-[#241f19]'
          : 'bg-gradient-to-br from-[#0c1020] via-[#13172b] to-[#1a1528] text-[#f1e7d0]'
      }`}
      style={vpHeight ? { height: `${vpHeight}px` } : undefined}
    >
      {/* 羊皮纸纤维微粒质感（纯 CSS SVG 噪声，零外部图片） */}
      {isParchment && <div className="wh-parchment-grain" aria-hidden="true" />}

      {/* 极简低调顶部工具栏 */}
      <header className="relative z-20 shrink-0 px-3 sm:px-6 py-3 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <Link
            to={`/hole/${encodeURIComponent(holeId)}`}
            className={`px-2.5 sm:px-3 py-1.5 rounded-full border transition-colors shrink-0 whitespace-nowrap ${
              isParchment
                ? 'border-amber-900/20 bg-white/40 hover:bg-white/70 text-amber-950'
                : 'border-amber-100/15 bg-white/5 hover:bg-white/10 text-amber-50'
            }`}
          >
            ← <span className="hidden sm:inline">返回树洞</span>
            <span className="sm:hidden">返回</span>
          </Link>
          <span className="font-mono opacity-65 truncate hidden sm:inline">
            {formatShortHash(holeId)}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setNicknameModalOpen(true)}
            title={`当前昵称：${tag}（点击修改）`}
            aria-label={`修改昵称，当前为 ${tag}`}
            className={`inline-flex items-center gap-1 min-w-0 max-w-[92px] sm:max-w-[144px] px-2 sm:px-2.5 py-1.5 rounded-full border transition-colors ${
              isParchment
                ? 'border-amber-900/20 bg-white/40 hover:bg-white/70 text-amber-950'
                : 'border-white/15 bg-white/5 hover:bg-white/10 text-amber-50'
            }`}
          >
            <span className="truncate">{tag}</span>
            <PencilMiniIcon />
          </button>

          <button
            type="button"
            onClick={() => setPeersModalOpen(true)}
            title={wsConnected ? '查看在线成员（实时连接正常）' : '查看在线成员（正在重新连接）'}
            aria-label={`查看在线成员，当前 ${onlineCount} 人在线`}
            className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-full border transition-colors ${
              isParchment
                ? 'border-amber-900/20 bg-amber-900/10 hover:bg-amber-900/15 text-amber-900'
                : 'border-white/15 bg-white/5 hover:bg-white/10 text-amber-100/85'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                wsConnected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
              }`}
            />
            <span>
              {onlineCount}
              <span className="hidden sm:inline"> 人在线</span>
              <span className="sm:hidden"> 人</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setQueueOpen(true)}
            className={`shrink-0 whitespace-nowrap px-2 sm:px-2.5 py-1.5 rounded-full border transition-colors ${
              unreadBurns.length > 0
                ? isParchment
                  ? 'border-rose-700/40 bg-rose-700 text-amber-50'
                  : 'border-rose-400/50 bg-rose-600/80 text-white'
                : isParchment
                  ? 'border-amber-900/20 bg-white/40 text-amber-900'
                  : 'border-white/15 bg-white/5 text-amber-100/80'
            }`}
            title="未拆封密信队列"
          >
            🔥 {unreadBurns.length}
          </button>

          <button
            type="button"
            onClick={toggleSkin}
            className={`shrink-0 whitespace-nowrap px-2 sm:px-2.5 py-1.5 rounded-full border transition-colors ${
              isParchment
                ? 'border-amber-900/20 bg-white/40 hover:bg-white/70'
                : 'border-white/15 bg-white/5 hover:bg-white/10'
            }`}
            title="切换皮肤"
          >
            <span className="hidden sm:inline">{isParchment ? '🌙 星夜' : '📜 羊皮'}</span>
            <span className="sm:hidden">{isParchment ? '🌙' : '📜'}</span>
          </button>

          <button
            type="button"
            onClick={toggleSound}
            className={`shrink-0 px-2 sm:px-2.5 py-1.5 rounded-full border transition-colors ${
              isParchment
                ? 'border-amber-900/20 bg-white/40 hover:bg-white/70'
                : 'border-white/15 bg-white/5 hover:bg-white/10'
            }`}
            title={soundEnabled ? '关闭音效' : '开启音效'}
          >
            {soundEnabled ? '🔊' : '🔇'}
          </button>
        </div>
      </header>

      {/* 错误/提示条 */}
      {notice && (
        <div className="relative z-30 mx-auto max-w-md px-4 pt-1">
          <div
            className={`rounded-full px-4 py-1.5 text-xs flex items-center gap-2 shadow-sm ${
              notice.tone === 'error'
                ? 'bg-rose-600 text-white'
                : 'bg-amber-500/20 border border-amber-300/30'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
              ×
            </button>
          </div>
        </div>
      )}

      {/* 收到新密信微光提示 */}
      {lastBurnNotice && !revealed && (
        <div className="relative z-20 mx-auto mt-2 px-4">
          <button
            type="button"
            onClick={() => {
              const found = unreadBurns.find((m) => m.id === lastBurnNotice.id);
              if (found) requestOpenBurn(found);
              else setQueueOpen(true);
            }}
            className={`px-4 py-2 rounded-full text-xs font-medium shadow-lg border animate-pulse transition-transform hover:scale-105 ${
              isParchment
                ? 'bg-rose-700 text-amber-50 border-rose-900/20'
                : 'bg-amber-500/20 text-amber-100 border-amber-300/40 backdrop-blur-sm'
            }`}
          >
            ✨ 收到一封来自 {lastBurnNotice.senderTag} 的未拆封密信，点击拆封
          </button>
        </div>
      )}

      {/* 中央零干扰书写/手写画布 */}
      <main
        className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center px-4 sm:px-10"
        onClick={() => {
          if (inputMode === 'text' && !revealed && !queueOpen && !confirmSelfOpen) {
            inputRef.current?.focus();
          }
        }}
      >
        {dissolveState ? (
          <InkDissolveCanvas
            text={dissolveState.text}
            sourceCanvas={dissolveState.snapshot}
            runId={dissolveState.runId}
            inkColor={inkColor}
            soundEnabled={soundEnabled}
            className="w-full h-full max-h-[68vh]"
            onComplete={() => setDissolveState(null)}
          />
        ) : !revealed ? (
          inputMode === 'ink' ? (
            <div className="relative w-full h-full min-h-[240px]">
              {strokeCount === 0 && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-35 text-center px-6">
                  <p
                    className="text-xl sm:text-2xl tracking-wide"
                    style={{
                      fontFamily:
                        '"LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif',
                    }}
                  >
                    在此落笔手写…（未读永存，拆封即焚）
                  </p>
                  <p className="text-xs">支持触控笔、手指与鼠标；直接打字可切回文字</p>
                </div>
              )}
              <InkPadCanvas
                ref={inkPadRef}
                inkColor={inkColor}
                disabled={sending || queueOpen || Boolean(confirmSelfOpen)}
                onStrokeStart={clearAutoTimer}
                onStrokesChange={(count) => {
                  setStrokeCount(count);
                  if (count === 0) clearAutoTimer();
                }}
                onStrokeEnd={(count) => {
                  if (autoSend && count > 0) scheduleAutoSend();
                }}
              />
            </div>
          ) : (
            <div className="w-full max-w-3xl flex flex-col items-center gap-4">
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (!e.target.value.trim()) clearAutoTimer();
                }}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                  clearAutoTimer();
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                  if (draft.trim()) scheduleAutoSend();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendText();
                  }
                }}
                rows={4}
                placeholder="在此写下焚语…（未读永存，拆封即焚）"
                aria-label="焚语秘境输入框"
                className={`w-full resize-none bg-transparent border-0 outline-none text-center text-2xl sm:text-3xl leading-relaxed tracking-wide placeholder:opacity-35 ${
                  isParchment ? 'text-[#241f19] caret-amber-900' : 'text-[#f1e7d0] caret-amber-200'
                }`}
                style={{
                  fontFamily:
                    '"LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif',
                }}
              />
            </div>
          )
        ) : null}
      </main>

      {/* 底部极简控制条 */}
      {!revealed && (
        <footer className="relative z-20 shrink-0 px-4 pb-5 pt-2 flex flex-wrap items-center justify-center gap-2.5 text-xs wh-safe-bottom">
          {/* 模式切换 */}
          <div
            className={`inline-flex rounded-full p-0.5 border ${
              isParchment
                ? 'border-amber-900/20 bg-white/40'
                : 'border-white/15 bg-white/5'
            }`}
          >
            <button
              type="button"
              onClick={() => switchMode('ink')}
              className={`px-3 py-1 rounded-full transition-colors ${
                inputMode === 'ink'
                  ? isParchment
                    ? 'bg-amber-900 text-amber-50'
                    : 'bg-amber-200 text-slate-950'
                  : 'opacity-70 hover:opacity-100'
              }`}
            >
              ✍ 手写
            </button>
            <button
              type="button"
              onClick={() => switchMode('text')}
              className={`px-3 py-1 rounded-full transition-colors ${
                inputMode === 'text'
                  ? isParchment
                    ? 'bg-amber-900 text-amber-50'
                    : 'bg-amber-200 text-slate-950'
                  : 'opacity-70 hover:opacity-100'
              }`}
            >
              ⌨ 文字
            </button>
          </div>

          {inputMode === 'ink' && (
            <>
              <button
                type="button"
                disabled={strokeCount === 0 || sending || Boolean(dissolveState)}
                onClick={() => {
                  clearAutoTimer();
                  const next = inkPadRef.current?.undo() ?? 0;
                  if (autoSend && next > 0) scheduleAutoSend();
                }}
                className={`px-3 py-1.5 rounded-full border transition-colors disabled:opacity-35 ${
                  isParchment
                    ? 'border-amber-900/20 bg-white/40 hover:bg-white/70'
                    : 'border-white/15 bg-white/5 hover:bg-white/10'
                }`}
              >
                撤销
              </button>
              <button
                type="button"
                disabled={strokeCount === 0 || sending || Boolean(dissolveState)}
                onClick={() => {
                  clearAutoTimer();
                  inkPadRef.current?.clear();
                }}
                className={`px-3 py-1.5 rounded-full border transition-colors disabled:opacity-35 ${
                  isParchment
                    ? 'border-amber-900/20 bg-white/40 hover:bg-white/70'
                    : 'border-white/15 bg-white/5 hover:bg-white/10'
                }`}
              >
                清空
              </button>
            </>
          )}

          <label className="inline-flex items-center gap-1.5 cursor-pointer opacity-75 hover:opacity-100 select-none">
            <input
              type="checkbox"
              checked={autoSend}
              onChange={(e) => setAutoSend(e.target.checked)}
              className="rounded accent-rose-600"
            />
            <span>停顿 2.8 秒自动发送</span>
          </label>

          <button
            type="button"
            disabled={sending || !hasContent || Boolean(dissolveState)}
            onClick={handleSend}
            className={`px-5 py-2 rounded-full font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
              isParchment
                ? 'bg-amber-900 text-amber-50 hover:bg-amber-950'
                : 'bg-amber-200 text-slate-950 hover:bg-amber-100'
            }`}
          >
            {sending
              ? '封印中…'
              : inputMode === 'ink'
                ? strokeCount > 0
                  ? `🔥 化屑送出（${strokeCount} 笔）`
                  : '🔥 化屑送出'
                : '🔥 化屑送出（Enter）'}
          </button>
        </footer>
      )}

      {/* 逐字/逐笔浮现 + 倒计时 + 墨屑消散阅读浮层 */}
      {revealed && (
        <BurnRevealOverlay
          text={revealed.text}
          format={revealed.format}
          senderTag={revealed.senderTag}
          skin={skin}
          soundEnabled={soundEnabled}
          mode="full"
          onFinished={() => setRevealed(null)}
        />
      )}

      {/* 未读焚语队列弹窗 */}
      {queueOpen && (
        <Modal title={`未拆封密信（${unreadBurns.length}）`} onClose={() => setQueueOpen(false)}>
          {unreadBurns.length === 0 ? (
            <p className="text-sm text-gray-500 py-6 text-center">当前没有未拆封的阅后即焚消息。</p>
          ) : (
            <div className="space-y-2.5 max-h-[55vh] overflow-y-auto">
              {unreadBurns.map((msg) => {
                const isMine = Boolean(msg.peerId && msg.peerId === myPeerId);
                const isInk = msg.meta?.format === 'ink';
                const charCount = Number(msg.meta?.charCount ?? 0);
                const strokeCountMeta = Number(msg.meta?.strokeCount ?? 0);
                return (
                  <div
                    key={msg.id}
                    className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-amber-950 truncate">
                        {msg.senderTag || '匿名信使'}
                        {isMine && <span className="ml-1.5 text-[11px] text-amber-700">（我）</span>}
                      </div>
                      <div className="text-xs text-amber-900/65">
                        {isInk
                          ? strokeCountMeta > 0
                            ? `手写密信（${strokeCountMeta} 笔）`
                            : '手写密信'
                          : charCount > 0
                            ? `约 ${charCount} 字`
                            : '密信'}{' '}
                        · {msg.expireAt === 0 ? '未读永存' : '限时兜底'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => requestOpenBurn(msg)}
                      className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-medium"
                    >
                      拆封
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </Modal>
      )}

      {/* 发件人防误触二次确认 */}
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
