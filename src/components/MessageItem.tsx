import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Message } from '../types';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { ClockIcon, ChevronDownIcon, ChevronUpIcon, DocumentIcon, DocumentDuplicateIcon } from '@heroicons/react/24/outline';
import { shortTime, copyTextToClipboard } from '../utils';

interface MessageItemProps {
  message: Message;
  onUpdateExpiration: (messageId: string, expireIn: number) => Promise<void>;
  onClickExpiration: (messageId: string) => void;
  currentSelectExpirationMessageId: string;
}

const EXPIRATION_OPTIONS = [
  { label: '2小时', value: 1 },
  { label: '4小时', value: 2 },
  { label: '1天', value: 3 },
  { label: '3天', value: 4 },
  { label: '7天', value: 5 },
  { label: '30天', value: 6 },
];

const MessageItem: React.FC<MessageItemProps> = ({ currentSelectExpirationMessageId, message, onUpdateExpiration, onClickExpiration }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyContent = async () => {
    const ok = await copyTextToClipboard(message.content);
    if (!ok) return;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    setCopied(true);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 4000);
  };

  const shouldCollapse = message.type === 'text' && message.content.length > 100;
  const displayContent = shouldCollapse && !isExpanded
    ? message.content.slice(0, 100) + '...'
    : message.content;

  const handleDoubleClick = () => {
    if (message.type === 'text' && message.content.length > 100) {
      setIsExpanded(!isExpanded);
    }
  };

  useEffect(() => {
    setIsModalOpen(currentSelectExpirationMessageId === message.id);
  }, [currentSelectExpirationMessageId, message.id]);

  const handleClockClick = () => {
    if (currentSelectExpirationMessageId === message.id) {
      onClickExpiration('');
    } else {
      onClickExpiration(message.id);
    }
  };

  const safeFilePath =
    message.file_path &&
    message.file_path.startsWith('/uploads/') &&
    !message.file_path.includes('..') &&
    !message.file_path.includes('\\')
      ? message.file_path
      : undefined;

  const handleUpdateExpiration = async (expireIn: number) => {
    if (isUpdating) return;
    try {
      setIsUpdating(true);
      await onUpdateExpiration(message.id, expireIn);
    } catch (err: any) {
      console.error('更新有效期失败:', err);
      const errMsg = err?.response?.data?.error || '更新有效期失败，请重试';
      alert(errMsg);
    } finally {
      setIsUpdating(false);
      onClickExpiration('');
    }
  };


  return (
    <div className="bg-white rounded-lg shadow p-4 space-y-2">
      <div className="flex justify-between text-sm text-gray-500">
        <span className="text-xxs">
          @{shortTime(message.created_at)}
          ({shortTime(message.expire_at)}过期)
        </span>
        <div className="flex items-center space-x-2">
          <button
            onClick={handleClockClick}
            className="px-2 py-1 bg-gray-100 rounded hover:bg-gray-200 transition-colors"
            title="延长有效期"
          >
            <ClockIcon className="w-4 h-4" />
          </button>

          {/* 复制图标 */}
          <button
            onClick={copyContent}
            className={clsx(
              'px-2 py-1 rounded transition-colors',
              copied ? 'bg-green-600 text-white' : 'bg-gray-100 hover:bg-gray-200'
            )}
            title={copied ? '已复制' : '复制内容'}
          >
            <DocumentDuplicateIcon className="w-4 h-4" />
          </button>
        </div>
      </div>
      {isModalOpen && (
        <div id="selectBlock" className="bg-gray-100 shadow-lg py-2 w-full rounded-lg relative">
          <div className="absolute transform -translate-x-1/2 -top-2" style={{ right: '2.5rem' }}>
            <div className="w-0 h-0 border-l-8 border-r-8 border-b-8 border-transparent border-b-gray-100"></div>
          </div>
          <div className="flex flex-wrap justify-center">
            {EXPIRATION_OPTIONS.map((option) => (
              <button
                key={option.value}
                disabled={isUpdating}
                className={clsx(
                  'm-1 px-2 py-1 bg-blue-500 text-white rounded transition-colors',
                  isUpdating ? 'opacity-50 cursor-not-allowed' : 'hover:bg-blue-600'
                )}
                onClick={() => handleUpdateExpiration(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2">
        {message.type === 'code' ? (
          <CodeMirror
            value={message.content}
            height="auto"
            extensions={[javascript()]}
            editable={false}
          />
        ) : message.type === 'image' ? (
          safeFilePath ? (
            <img
              src={safeFilePath}
              alt="消息图片"
              className="max-h-[200px] w-auto object-contain rounded cursor-pointer hover:opacity-90 transition-opacity"
              onClick={() => window.open(safeFilePath, '_blank', 'noopener,noreferrer')}
            />
          ) : (
            <span className="text-red-500 text-sm">图片地址无效</span>
          )
        ) : message.type === 'file' ? (
          safeFilePath ? (
            <a
              href={safeFilePath}
              download={message.content}
              rel="noopener noreferrer"
              className="flex items-center space-x-2 p-2 bg-gray-50 rounded hover:bg-gray-100"
            >
              <DocumentIcon className="w-5 h-5 text-gray-500" />
              <span className="text-primary">{message.content}</span>
            </a>
          ) : (
            <span className="text-red-500 text-sm">文件地址无效</span>
          )
        ) : (
          <div onDoubleClick={handleDoubleClick}>
            <p className="whitespace-pre-wrap">{displayContent}</p>
            {shouldCollapse && (
              <button
                onClick={() => setIsExpanded(!isExpanded)}
                className="mt-2 text-primary hover:underline flex items-center"
              >
                {isExpanded ? (
                  <>
                    <ChevronUpIcon className="w-4 h-4 mr-1" />
                    收起
                  </>
                ) : (
                  <>
                    <ChevronDownIcon className="w-4 h-4 mr-1" />
                    展开
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
      {/* {isModalOpen && (
        <ExpirationModal
          onClose={() => setIsModalOpen(false)}
          onSelect={handleUpdateExpiration}
        />
      )} */}
    </div>
  );
};

export default MessageItem; 