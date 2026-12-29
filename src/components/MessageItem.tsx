import { useEffect, useRef, useState } from 'react';
import type { ExpireTier, Message, MessageKind } from '../types';
import type { P2PManager } from '../p2p/P2PManager';
import { copyTextToClipboard, formatRemain, formatTime } from '../utils';
import CodeBlock from './CodeBlock';
import FileCard from './FileCard';
import P2PFileCard from './P2PFileCard';

const URL_SPLIT_RE = /(https?:\/\/[^\s<>"'`]+)/g;
const COLLAPSE_CHARS = 100;
const COLLAPSE_LINES = 6;

function renderLinkedText(text: string) {
  const parts = text.split(URL_SPLIT_RE);
  return parts.map((part, i) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline decoration-indigo-300 hover:text-indigo-800 break-all"
        >
          {part}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

interface Props {
  message: Message;
  holeId: string;
  myPeerId: string;
  nowSec: number;
  onlinePeers: { peerId: string; tag: string }[];
  p2p: P2PManager | null;
  sentFileIds: Set<string>;
  memoryLimit: number;
  textTiers: ExpireTier[];
  fileTiers: ExpireTier[];
  isExtendOpen: boolean;
  onToggleExtend: (msgId: number) => void;
  onExtend: (id: number, key: string, kind: MessageKind) => Promise<void>;
  onBindPeer: (msgId: number, peerId: string) => Promise<void>;
  onOpenBurn: (msg: Message) => void;
  onMarkSent: (fileId: string) => void;
  onError: (msg: string) => void;
}

export default function MessageItem({
  message,
  holeId,
  myPeerId,
  nowSec,
  onlinePeers,
  p2p,
  sentFileIds,
  memoryLimit,
  textTiers,
  fileTiers,
  isExtendOpen,
  onToggleExtend,
  onExtend,
  onBindPeer,
  onOpenBurn,
  onMarkSent,
  onError,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [extending, setExtending] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (message.kind === 'burn') {
    const isInk = message.meta?.format === 'ink';
    const charCount = Number(message.meta?.charCount ?? 0);
    const strokeCount = Number(message.meta?.strokeCount ?? 0);
    const neverExpire = message.expireAt === 0 || Boolean(message.meta?.neverExpire);
    const isMine = Boolean(message.peerId && message.peerId === myPeerId);

    if (message.burned) {
      return (
        <article className="bg-gray-100/80 rounded-lg border border-dashed border-gray-300 px-4 py-3 text-xs text-gray-500 flex items-center justify-between transition-all duration-300 opacity-75">
          <span className="flex items-center gap-2">
            <span aria-hidden="true">💨</span>
            <span>
              该{isInk ? '手写火漆密信' : '火漆密信'}已焚毁
              {message.burnedBy ? `（由 ${message.burnedBy} 拆封）` : ''}
            </span>
          </span>
          <span className="text-xxs text-gray-400">@{formatTime(message.createdAt)}</span>
        </article>
      );
    }

    return (
      <article className="rounded-xl border border-amber-300/70 bg-gradient-to-br from-[#fdf8ec] via-[#faf0da] to-[#f4e4c1] shadow-sm p-4 transition-all hover:shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-rose-700 text-amber-100 flex items-center justify-center shadow-inner shrink-0 text-lg select-none ring-2 ring-rose-900/20">
              {isInk ? '✍' : '🔥'}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-amber-950 text-sm">
                  {message.senderTag || '匿名信使'} 的{isInk ? '手写火漆密封信' : '火漆密封信'}
                </span>
                {isMine && (
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-900/10 text-amber-900">
                    我发出的
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs text-amber-900/70 flex-wrap">
                <span>@{formatTime(message.createdAt)}</span>
                <span>·</span>
                <span>
                  {isInk
                    ? strokeCount > 0
                      ? `手写 ${strokeCount} 笔`
                      : '手写密信'
                    : charCount > 0
                      ? `约 ${charCount} 字`
                      : '阅后即焚'}
                </span>
                <span>·</span>
                <span className="font-medium text-rose-800">
                  {neverExpire ? '未读永存 · 拆封即焚' : formatRemain(message.expireAt, nowSec)}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenBurn(message)}
            className="shrink-0 px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-amber-50 text-xs sm:text-sm font-medium shadow-sm transition-colors"
          >
            拆封阅读
          </button>
        </div>
      </article>
    );
  }

  const canCopy = message.kind === 'text' || message.kind === 'code';
  const tiers = message.kind === 'text' || message.kind === 'code' ? textTiers : fileTiers;

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(message.content);
    if (!ok) {
      onError('复制失败，请手动选中复制');
      return;
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setCopied(true);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 3000);
  };

  const handleSelectTier = async (tierKey: string) => {
    if (extending) return;
    setExtending(true);
    try {
      await onExtend(message.id, tierKey, message.kind);
      onToggleExtend(message.id);
    } catch (err) {
      onError((err as Error)?.message || '延期失败，请重试');
    } finally {
      setExtending(false);
    }
  };

  const renderBody = () => {
    if (message.kind === 'text') {
      const lines = message.content.split('\n');
      const shouldCollapse = message.content.length > COLLAPSE_CHARS || lines.length > COLLAPSE_LINES;
      const preview =
        shouldCollapse && !expanded
          ? (lines.length > COLLAPSE_LINES
              ? lines.slice(0, COLLAPSE_LINES).join('\n').slice(0, COLLAPSE_CHARS)
              : message.content.slice(0, COLLAPSE_CHARS)) + '...'
          : message.content;

      return (
        <div
          onDoubleClick={() => {
            if (shouldCollapse) setExpanded((v) => !v);
          }}
        >
          <p className="wh-pre-wrap text-sm sm:text-[15px] leading-relaxed text-gray-800 m-0">
            {renderLinkedText(preview)}
          </p>
          {shouldCollapse && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline font-medium"
            >
              {expanded ? (
                <>
                  <ChevronUpMini />
                  <span>收起</span>
                </>
              ) : (
                <>
                  <ChevronDownMini />
                  <span>展开（共 {message.content.length} 字）</span>
                </>
              )}
            </button>
          )}
        </div>
      );
    }

    if (message.kind === 'code') {
      return <CodeBlock code={message.content} lang={message.meta.lang} />;
    }

    if (message.kind === 'file') {
      return <FileCard message={message} holeId={holeId} onError={onError} />;
    }

    if (p2p) {
      return (
        <P2PFileCard
          message={message}
          p2p={p2p}
          myPeerId={myPeerId}
          onlinePeers={onlinePeers}
          sentFileIds={sentFileIds}
          memoryLimit={memoryLimit}
          onBindPeer={onBindPeer}
          onMarkSent={onMarkSent}
          onError={onError}
        />
      );
    }

    return null;
  };

  return (
    <article className="bg-white rounded-lg shadow-sm border border-gray-200/80 p-3.5 sm:p-4 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
        <div className="flex items-center gap-1.5 min-w-0 text-xxs sm:text-xs text-gray-500">
          <span className="truncate font-medium text-gray-600">
            {message.senderTag || '匿名信使'}
          </span>
          {message.peerId && message.peerId === myPeerId && (
            <span className="shrink-0 text-[10px] leading-4 px-1 rounded bg-gray-100 text-gray-500">
              我
            </span>
          )}
          <span className="shrink-0 text-gray-300" aria-hidden="true">·</span>
          <span className="shrink-0">
            @{formatTime(message.createdAt)} ({formatRemain(message.expireAt, nowSec)})
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onToggleExtend(message.id)}
            aria-expanded={isExtendOpen}
            aria-label="延长有效期"
            title="延长有效期"
            className={`px-2 py-1 rounded transition-colors ${
              isExtendOpen
                ? 'bg-primary text-white'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            <ClockIcon />
          </button>

          {canCopy && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              aria-label={copied ? '已复制' : '复制内容'}
              title={copied ? '已复制' : '复制内容'}
              className={`px-2 py-1 rounded transition-colors inline-flex items-center gap-1 ${
                copied
                  ? 'bg-green-600 text-white'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
          )}
        </div>
      </div>

      {isExtendOpen && (
        <div className="bg-gray-100 rounded-lg px-3 py-2 flex flex-wrap items-center justify-center gap-1.5">
          <span className="text-xs text-gray-500 mr-1">延长有效期：</span>
          {tiers.map((tier) => (
            <button
              key={tier.key}
              type="button"
              disabled={extending}
              onClick={() => void handleSelectTier(tier.key)}
              className={`px-2.5 py-1 text-xs rounded bg-primary text-white transition-colors ${
                extending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-opacity-90'
              }`}
            >
              +{tier.label}
            </button>
          ))}
        </div>
      )}

      <div className="pt-0.5">{renderBody()}</div>
    </article>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ChevronDownMini() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden="true">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function ChevronUpMini() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden="true">
      <polyline points="18 15 12 9 6 15" />
    </svg>
  );
}
