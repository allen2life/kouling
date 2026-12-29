import { useEffect, useRef, useState } from 'react';
import { MAX_TAG_LEN } from '../config';
import { generateRandomTag } from '../identity';
import type { PeerInfo } from '../types';
import Modal from './Modal';

function truncateTagInput(raw: string): string {
  const stripped = raw.replace(/[\r\n\0]/g, '');
  return Array.from(stripped).slice(0, MAX_TAG_LEN).join('');
}

interface NicknameModalProps {
  currentTag: string;
  isCustomTag: boolean;
  onSave: (raw: string) => void;
  onReset: () => void;
  onClose: () => void;
}

export function NicknameModal({
  currentTag,
  isCustomTag,
  onSave,
  onReset,
  onClose,
}: NicknameModalProps) {
  const [value, setValue] = useState(currentTag);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const charCount = Array.from(value).length;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(value);
    onClose();
  };

  const handleRandomize = () => {
    setValue(truncateTagInput(generateRandomTag()));
    inputRef.current?.focus();
  };

  const handleReset = () => {
    onReset();
    onClose();
  };

  return (
    <Modal title="修改昵称" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="wh-nickname-input" className="text-xs font-medium text-gray-700">
              当前昵称
            </label>
            <span className="text-xs font-mono text-gray-400">
              {charCount}/{MAX_TAG_LEN}
            </span>
          </div>
          <input
            id="wh-nickname-input"
            ref={inputRef}
            type="text"
            value={value}
            onChange={(e) => setValue(truncateTagInput(e.target.value))}
            placeholder="留空则回退为随机昵称"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:border-primary focus:ring-2 focus:ring-indigo-100"
          />
          <p className="mt-2 text-xs text-gray-500 leading-relaxed">
            保存在当前浏览器，改名实时同步，不影响已发消息与文件传输。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRandomize}
            className="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium transition-colors"
          >
            🎲 随机换一个
          </button>
          {isCustomTag && (
            <button
              type="button"
              onClick={handleReset}
              className="px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium transition-colors"
            >
              恢复默认随机
            </button>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-gray-100 text-gray-700 text-sm hover:bg-gray-200 transition-colors"
          >
            取消
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-primary hover:bg-opacity-90 text-white text-sm font-medium transition-colors"
          >
            保存
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface OnlinePeersModalProps {
  peers: PeerInfo[];
  myPeerId: string;
  myTag: string;
  wsConnected: boolean;
  onEditNickname: () => void;
  onClose: () => void;
}

export function OnlinePeersModal({
  peers,
  myPeerId,
  myTag,
  wsConnected,
  onEditNickname,
  onClose,
}: OnlinePeersModalProps) {
  const hasSelf = peers.some((p) => p.peerId === myPeerId);
  const displayPeers: PeerInfo[] =
    peers.length === 0
      ? [{ peerId: myPeerId, tag: myTag }]
      : hasSelf
        ? peers.map((p) => (p.peerId === myPeerId ? { ...p, tag: myTag } : p))
        : [{ peerId: myPeerId, tag: myTag }, ...peers];

  return (
    <Modal title={`在线成员（${displayPeers.length}）`} onClose={onClose}>
      <div className="space-y-2 max-h-[55vh] overflow-y-auto">
        {displayPeers.map((peer) => {
          const isMe = peer.peerId === myPeerId;
          return (
            <div
              key={peer.peerId}
              className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 border ${
                isMe
                  ? 'bg-indigo-50/70 border-indigo-200/80'
                  : 'bg-gray-50/80 border-gray-200/70'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isMe && !wsConnected ? 'bg-amber-400 animate-pulse' : 'bg-emerald-500'
                  }`}
                />
                <span className="text-sm font-medium text-gray-800 truncate">
                  {peer.tag || '同学'}
                </span>
                {isMe && (
                  <span className="shrink-0 text-[11px] leading-4 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                    我
                  </span>
                )}
              </div>

              {isMe && (
                <button
                  type="button"
                  onClick={onEditNickname}
                  className="shrink-0 px-2.5 py-1 rounded-md bg-white border border-gray-200 hover:border-indigo-300 hover:text-primary text-xs text-gray-600 font-medium transition-colors"
                >
                  修改昵称
                </button>
              )}
            </div>
          );
        })}
      </div>

      {!wsConnected && (
        <p className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          当前实时连接正在重连，名单暂仅显示本地信息。
        </p>
      )}
    </Modal>
  );
}

export function PencilMiniIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-3.5 h-3.5 shrink-0 opacity-70"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}
