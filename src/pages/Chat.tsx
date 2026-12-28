import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import AceEditor from 'react-ace';
import 'ace-builds/webpack-resolver';
// 按需导入模式和主题
import 'ace-builds/src-noconflict/mode-c_cpp';
import 'ace-builds/src-noconflict/theme-monokai';
import 'ace-builds/src-noconflict/ext-language_tools';
// 添加 vim 模式支持
import 'ace-builds/src-noconflict/keybinding-vim';

import { Hole, Message, SortType } from '../types';
import { getMessages, sendMessage, updateMessageExpiration, uploadImage, uploadFile, getHoleInfo } from '../services/api';
import MessageItem from '../components/MessageItem';
import { CodeBracketIcon, PhotoIcon, ArrowDownIcon, PaperClipIcon, ArrowPathIcon, QrCodeIcon, ChevronUpIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import clsx from 'clsx';
import { QRCodeSVG } from 'qrcode.react';
import { fmtNumber, copyTextToClipboard, prepareImageForUpload } from '../utils';

const DEFAULT_INPUT_HEIGHT = 138;
const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;
const POLL_INTERVAL_MS = 5000;

const compareMessages = (a: Message, b: Message, sortType: SortType): number => {
    const idCmp = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    switch (sortType) {
        case 'created_asc':
        case 'created_desc':
            // 聊天流保持旧消息在上、新消息在下
            return a.created_at - b.created_at || idCmp;
        case 'expire_asc':
            return a.expire_at - b.expire_at || idCmp;
        case 'expire_desc':
            return b.expire_at - a.expire_at || -idCmp;
        default:
            return idCmp;
    }
};

const mergeMessages = (existing: Message[], incoming: Message[], sortType: SortType): Message[] => {
    const map = new Map<string, Message>();
    for (const msg of existing) {
        map.set(msg.id, msg);
    }
    for (const msg of incoming) {
        map.set(msg.id, msg);
    }
    return Array.from(map.values()).sort((a, b) => compareMessages(a, b, sortType));
};

const getErrorMessage = (err: any, fallback: string): string => {
    if (err?.response?.data?.error) {
        return err.response.data.error;
    }
    if (err?.message) {
        return err.message;
    }
    return fallback;
};

const Chat: React.FC = () => {
    const { holeId } = useParams<{ holeId: string }>();
    const [hole, setHole] = useState<Hole | null>(null);
    const [holeError, setHoleError] = useState('');
    const [messages, setMessages] = useState<Message[]>([]);
    const [content, setContent] = useState('');
    const [isCode, setIsCode] = useState(false);
    const [sortType] = useState<SortType>('created_desc');
    const [loading, setLoading] = useState(false);
    const [showNewMessageButton, setShowNewMessageButton] = useState(false);
    const [messageAreaHeight, setMessageAreaHeight] = useState(400);
    const [inputAreaHeight, setInputAreaHeight] = useState(DEFAULT_INPUT_HEIGHT);
    const [showQRCode, setShowQRCode] = useState(false);
    const [linkCopied, setLinkCopied] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState(true);

    const [currentSelectExpirationMessageId, setCurrentSelectExpirationMessageId] = useState('');
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [isExpanded, setIsExpanded] = useState(false);
    const [isMobile, setIsMobile] = useState(false);

    const messagesRef = useRef<Message[]>(messages);
    const hasMoreRef = useRef(hasMore);
    const isLoadingMoreRef = useRef(isLoadingMore);
    const holeIdRef = useRef(holeId);
    const sortTypeRef = useRef(sortType);
    const userInputHeightRef = useRef(DEFAULT_INPUT_HEIGHT);
    const shouldScrollToBottomRef = useRef(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeRequestHoleRef = useRef<string | undefined>(holeId);

    useEffect(() => { messagesRef.current = messages; }, [messages]);
    useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
    useEffect(() => { isLoadingMoreRef.current = isLoadingMore; }, [isLoadingMore]);
    useEffect(() => { holeIdRef.current = holeId; activeRequestHoleRef.current = holeId; }, [holeId]);
    useEffect(() => { sortTypeRef.current = sortType; }, [sortType]);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) {
                clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    // 滚动到底部
    const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
        if (messagesEndRef.current) {
            messagesEndRef.current.scrollIntoView({ behavior });
            setShowNewMessageButton(false);
        }
    }, []);

    // DOM 渲染后再执行首次/发送后滚动到底部
    useEffect(() => {
        if (shouldScrollToBottomRef.current) {
            shouldScrollToBottomRef.current = false;
            scrollToBottom('auto');
        }
    }, [messages, scrollToBottom]);

    // 加载更多历史消息
    const loadMoreMessages = useCallback(async () => {
        const currentHoleId = holeIdRef.current;
        const currentMessages = messagesRef.current;
        if (!currentHoleId || !currentMessages.length || isLoadingMoreRef.current || !hasMoreRef.current) {
            return;
        }
        try {
            isLoadingMoreRef.current = true;
            setIsLoadingMore(true);
            const oldestMessage = currentMessages[0];
            const response = await getMessages(currentHoleId, sortTypeRef.current, {
                beforeId: oldestMessage.id,
                limit: 20,
            });
            if (activeRequestHoleRef.current !== currentHoleId) return;
            setHasMore(Boolean(response.has_more));
            if (response.messages.length > 0) {
                setMessages(prev => mergeMessages(prev, response.messages, sortTypeRef.current));
            }
        } catch (err) {
            console.error('加载更多消息失败:', err);
        } finally {
            isLoadingMoreRef.current = false;
            setIsLoadingMore(false);
        }
    }, []);

    // 检查是否显示“有新消息”按钮
    const checkNewMessages = useCallback((incoming: Message[]) => {
        if (!incoming.length || !containerRef.current) return;
        const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
        setShowNewMessageButton(scrollTop + clientHeight < scrollHeight - 20);
    }, []);

    // 获取最新一屏消息
    const fetchMessages = useCallback(async (isInitial = false) => {
        const currentHoleId = holeIdRef.current;
        if (!currentHoleId) return;
        try {
            const response = await getMessages(currentHoleId, sortTypeRef.current, { limit: 30 });
            if (activeRequestHoleRef.current !== currentHoleId) return;
            setHasMore(Boolean(response.has_more));
            setMessages(mergeMessages([], response.messages, sortTypeRef.current));
            if (isInitial) {
                shouldScrollToBottomRef.current = true;
            } else {
                checkNewMessages(response.messages);
            }
        } catch (err) {
            console.error('获取消息失败:', err);
        }
    }, [checkNewMessages]);

    // 获取新消息（轮询，使用 created_asc + lastId 避免漏消息）
    const fetchNewMessages = useCallback(async () => {
        const currentHoleId = holeIdRef.current;
        if (!currentHoleId) return;
        if (!messagesRef.current.length) {
            await fetchMessages(false);
            return;
        }
        try {
            const latestMessage = messagesRef.current[messagesRef.current.length - 1];
            const response = await getMessages(currentHoleId, 'created_asc', {
                lastId: latestMessage.id,
                limit: 30,
            });
            if (activeRequestHoleRef.current !== currentHoleId) return;
            if (response.messages.length > 0) {
                setMessages(prev => mergeMessages(prev, response.messages, sortTypeRef.current));
                checkNewMessages(response.messages);
            }
        } catch (err) {
            console.error('获取新消息失败:', err);
        }
    }, [fetchMessages, checkNewMessages]);

    // 获取树洞信息
    const fetchHoleInfo = useCallback(async (targetHoleId?: string) => {
        const currentHoleId = targetHoleId ?? holeIdRef.current;
        if (!currentHoleId) return false;
        try {
            const data = await getHoleInfo(currentHoleId);
            if (activeRequestHoleRef.current !== currentHoleId) return false;
            setHole(data);
            setHoleError('');
            return true;
        } catch (error: any) {
            if (activeRequestHoleRef.current !== currentHoleId) return false;
            if (error?.response?.status === 404) {
                setHole(null);
                setHoleError('该树洞不存在或已被移除');
            } else {
                setHoleError('获取树洞信息失败，请稍后重试');
            }
            return false;
        }
    }, []);

    // 随 holeId 变化初始化树洞信息、消息与轮询（顶层同步返回清理函数）
    useEffect(() => {
        if (!holeId) return;
        let cancelled = false;
        let holeReady = false;
        let pollingInFlight = false;
        let timerId: ReturnType<typeof setTimeout> | null = null;

        setHole(null);
        setHoleError('');
        setMessages([]);
        setHasMore(true);
        setShowNewMessageButton(false);

        const pollOnce = async () => {
            if (cancelled || !holeReady || document.hidden || pollingInFlight) return;
            pollingInFlight = true;
            try {
                await fetchNewMessages();
            } finally {
                pollingInFlight = false;
            }
        };

        const scheduleNext = () => {
            if (cancelled) return;
            if (timerId) {
                clearTimeout(timerId);
            }
            timerId = setTimeout(async () => {
                await pollOnce();
                scheduleNext();
            }, POLL_INTERVAL_MS);
        };

        const runLoop = async () => {
            const ok = await fetchHoleInfo(holeId);
            if (cancelled || !ok) return;
            await fetchMessages(true);
            if (cancelled) return;
            holeReady = true;
            scheduleNext();
        };

        const handleVisibilityChange = () => {
            if (!cancelled && holeReady && !document.hidden) {
                pollOnce().then(scheduleNext);
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);

        runLoop();

        return () => {
            cancelled = true;
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            if (timerId) {
                clearTimeout(timerId);
            }
        };
    }, [holeId, fetchHoleInfo, fetchMessages, fetchNewMessages]);

    // 处理新消息提示点击
    const handleNewMessageClick = () => {
        scrollToBottom('smooth');
        setShowNewMessageButton(false);
    };

    // 稳定化滚动监听，仅绑定一次
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        const handleScroll = () => {
            const { scrollTop, scrollHeight, clientHeight } = container;
            if (scrollTop + clientHeight >= scrollHeight - 20) {
                setShowNewMessageButton(false);
            }
            if (scrollTop === 0) {
                loadMoreMessages();
            }
        };

        container.addEventListener('scroll', handleScroll);
        return () => {
            container.removeEventListener('scroll', handleScroll);
        };
    }, [loadMoreMessages, holeError]);

    // 仅在挂载和窗口尺寸变化时计算高度
    useEffect(() => {
        const updateHeights = () => {
            const available = Math.max(300, window.innerHeight - 64);
            const nextInput = Math.min(userInputHeightRef.current, Math.max(100, available - 200));
            userInputHeightRef.current = nextInput;
            setInputAreaHeight(nextInput);
            setMessageAreaHeight(Math.max(200, available - nextInput));
        };

        updateHeights();
        window.addEventListener('resize', updateHeights);
        return () => window.removeEventListener('resize', updateHeights);
    }, []);

    // 发送/上传完成后仅在全屏展开态收起，不重置用户拖好的分栏高度
    const collapseIfExpanded = () => {
        if (isExpanded) {
            setIsExpanded(false);
            setInputAreaHeight(userInputHeightRef.current);
        }
    };

    // 发送消息
    const handleSend = async () => {
        if (!content.trim() || !holeId || loading) return;
        try {
            setLoading(true);
            await sendMessage(holeId, content, isCode ? 'code' : 'text', 1);
            setContent('');
            setIsCode(false);
            shouldScrollToBottomRef.current = true;
            collapseIfExpanded();
            await fetchNewMessages();
            await fetchHoleInfo(holeId);
        } catch (err: any) {
            console.error('发送消息失败:', err);
            alert('发送消息失败: ' + getErrorMessage(err, '未知错误'));
        } finally {
            setLoading(false);
        }
    };

    // 处理键盘事件
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            handleSend();
        }
    };

    // 处理图片上传
    const handleImageUpload = async (file: File) => {
        if (!holeId || loading) return;

        try {
            setLoading(true);
            const processedFile = await prepareImageForUpload(file);
            await uploadImage(holeId, processedFile);
            shouldScrollToBottomRef.current = true;
            collapseIfExpanded();
            await fetchNewMessages();
            await fetchHoleInfo(holeId);
        } catch (err: any) {
            console.error('上传图片失败:', err);
            if (err?.response?.status === 413) {
                alert('图片大小超过限制（5MB）');
            } else {
                alert('上传图片失败: ' + getErrorMessage(err, '未知错误'));
            }
        } finally {
            setLoading(false);
        }
    };

    // 处理文件上传
    const handleFileUpload = async (file: File) => {
        if (!holeId || loading) return;

        if (file.size > MAX_UPLOAD_SIZE) {
            alert('文件大小不能超过5MB');
            return;
        }

        try {
            setLoading(true);
            await uploadFile(holeId, file);
            shouldScrollToBottomRef.current = true;
            collapseIfExpanded();
            await fetchNewMessages();
            await fetchHoleInfo(holeId);
        } catch (err: any) {
            if (err?.response?.status === 413) {
                alert('文件大小超过限制（5MB）');
            } else {
                console.error('上传文件失败:', err);
                alert('上传文件失败: ' + getErrorMessage(err, '未知错误'));
            }
        } finally {
            setLoading(false);
        }
    };

    // 处理文件选择
    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            handleFileUpload(file);
        }
        e.target.value = '';
    };

    // 处理图片选择
    const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            handleImageUpload(file);
        }
        e.target.value = '';
    };

    // 处理粘贴事件
    const handlePaste = async (e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;

        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
                e.preventDefault();
                const file = items[i].getAsFile();
                if (file) {
                    await handleImageUpload(file);
                }
                break;
            }
        }
    };

    // 处理拖放事件
    const handleDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        const files = e.dataTransfer.files;

        for (let i = 0; i < files.length; i++) {
            if (files[i].type.indexOf('image') !== -1) {
                await handleImageUpload(files[i]);
                break;
            }
        }
    };

    // 处理拖动分割线
    const handleMouseDown = (e: React.MouseEvent) => {
        e.preventDefault();
        const windowHeight = window.innerHeight - 64;
        const initialMessageHeight = messageAreaHeight;
        const initialY = e.clientY;

        const onMouseMove = (moveEvent: MouseEvent) => {
            const deltaY = initialY - moveEvent.clientY;
            const newMessageHeight = Math.max(200, initialMessageHeight - deltaY);
            const newInputHeight = Math.max(100, windowHeight - newMessageHeight);

            if (newMessageHeight + newInputHeight <= windowHeight) {
                setMessageAreaHeight(newMessageHeight);
                setInputAreaHeight(newInputHeight);
                userInputHeightRef.current = newInputHeight;
            }
        };

        const onMouseUp = () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    };

    // 更新单条消息过期时间（不可变更新）
    const handleUpdateExpiration = async (messageId: string, expireIn: number) => {
        if (!holeId) return;
        const res = await updateMessageExpiration(holeId, messageId, expireIn);
        if (typeof res?.expire_at === 'number') {
            setMessages(prev =>
                prev.map(msg =>
                    msg.id === messageId ? { ...msg, expire_at: res.expire_at } : msg
                )
            );
        }
    };

    // 处理输入变化
    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        setContent(e.target.value);
    };

    // 处理展开/收缩
    const toggleExpand = () => {
        const nextExpanded = !isExpanded;
        setIsExpanded(nextExpanded);
        if (nextExpanded) {
            setInputAreaHeight(window.innerHeight - 64);
        } else {
            setInputAreaHeight(userInputHeightRef.current);
        }
    };

    // 检测设备类型
    useEffect(() => {
        const checkDevice = () => {
            setIsMobile(window.innerWidth < 640);
        };

        checkDevice();
        window.addEventListener('resize', checkDevice);
        return () => window.removeEventListener('resize', checkDevice);
    }, []);

    // 复制树洞链接
    const copyContent = async () => {
        const ok = await copyTextToClipboard(window.location.href);
        if (!ok) return;
        if (copyTimerRef.current) {
            clearTimeout(copyTimerRef.current);
        }
        setLinkCopied(true);
        copyTimerRef.current = setTimeout(() => {
            setLinkCopied(false);
            copyTimerRef.current = null;
        }, 3000);
    };

    // 工具栏渲染
    const renderToolbar = () => {
        const commonButtons = (
            <>
                <button
                    onClick={() => setIsCode(!isCode)}
                    className={clsx(
                        "p-1.5 rounded-lg transition-colors",
                        isCode ? "bg-primary text-white" : "text-gray-500 hover:bg-gray-100"
                    )}
                >
                    <CodeBracketIcon className="w-5 h-5" />
                </button>

                {(!isMobile || !content) && (
                    <>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".txt,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.rar,.7z,.py,.js,.jsx,.ts,.tsx,.java,.c,.cpp,.h,.hpp,.cs,.php,.html,.css"
                            onChange={handleFileSelect}
                            className="hidden"
                        />
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            className="p-1.5 text-gray-500 hover:bg-gray-100 rounded-lg transition-colors"
                        >
                            <PaperClipIcon className="w-5 h-5" />
                        </button>

                        <input
                            ref={imageInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleImageSelect}
                            className="hidden"
                        />
                        <button
                            onClick={() => imageInputRef.current?.click()}
                            className="p-1.5 text-gray-500 hover:bg-gray-100 rounded-lg transition-colors"
                        >
                            <PhotoIcon className="w-5 h-5" />
                        </button>
                    </>
                )}

                <button
                    onClick={handleSend}
                    disabled={loading || !content.trim()}
                    className={clsx(
                        isMobile
                            ? "py-1.5 px-3 text-xs"
                            : "py-2 px-4 text-base",
                        "rounded-lg text-white font-medium transition-colors",
                        loading || !content.trim()
                            ? "bg-gray-300 cursor-not-allowed"
                            : "bg-primary hover:bg-opacity-90",
                        isMobile && !content && "hidden"
                    )}
                >
                    {loading ? "发送中..." : "发送"}
                </button>
            </>
        );

        return (
            <div className={clsx(
                "absolute bottom-3 right-3 flex items-center space-x-2",
                isExpanded ? "bottom-4" : ""
            )}>
                {commonButtons}
            </div>
        );
    };

    if (holeError) {
        return (
            <div className="h-screen flex flex-col items-center justify-center bg-gray-50 px-4">
                <div className="bg-white rounded-lg shadow p-8 text-center max-w-sm w-full space-y-4">
                    <p className="text-red-500 font-medium">{holeError}</p>
                    <Link
                        to="/"
                        className="inline-block px-4 py-2 bg-primary text-white rounded-lg hover:bg-opacity-90"
                    >
                        返回首页
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <div className="h-screen flex flex-col bg-gray-50">
            {/* 顶部工具栏 */}
            <header className="w-full bg-white/80 backdrop-blur-sm border-b mb-3">
                <div className="max-w-7xl mx-auto px-4 py-4 flex justify-between items-center">
                    <div className="flex items-center space-x-2">
                        <Link to="/" className="flex items-center space-x-2">
                            <img src="/favicon.svg" alt="口令树洞" className="h-8 w-8" />
                        </Link>

                        <div>
                            <span className="text-gray-700">{hole?.name}</span>
                            <button
                                onClick={() => setShowQRCode(true)}
                                className="p-1 text-gray-500 hover:text-gray-700"
                            >
                                <QrCodeIcon className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                    <div className="text-center">
                        <div className="flex items-center space-x-4">
                            <div className="flex items-center space-x-6 text-xs text-gray-500">
                                <div>
                                    <span title="有效消息">{hole ? fmtNumber(hole.valid_messages) : ''}</span>
                                    <span className="mx-1">/</span>
                                    <span title="总消息">{hole ? fmtNumber(hole.total_messages) : ''}</span>
                                    <span>,</span>
                                    <span title="有效字节">{hole ? fmtNumber(hole.valid_bytes) : ''}</span>
                                    <span className="mx-1">/</span>
                                    <span title="总字节">{hole ? fmtNumber(hole.total_bytes) : ''}</span>
                                </div>
                            </div>

                            <button
                                onClick={() => {
                                    fetchMessages(false);
                                    fetchHoleInfo();
                                }}
                                className="p-1.5 text-gray-500 hover:bg-gray-100 rounded-lg"
                                title="刷新"
                            >
                                <ArrowPathIcon className="w-5 h-5" />
                            </button>
                        </div>
                    </div>
                </div>
            </header>

            {/* 二维码弹窗 */}
            {showQRCode && (
                <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
                    <div className="bg-white p-6 rounded-lg">
                        <div className="mb-4 cursor-pointer" onClick={copyContent} title="点击复制链接">
                            <QRCodeSVG
                                value={window.location.href}
                                size={200}
                                level="H"
                                includeMargin={true}
                            />
                            <div className='text-center'>口令：{hole?.pwd}</div>
                            <div className={clsx('text-center text-sm', linkCopied ? 'text-green-600' : '')}>
                                {linkCopied ? '链接已复制' : '截屏分享或扫码进入树洞'}
                            </div>
                        </div>
                        <button
                            onClick={() => setShowQRCode(false)}
                            className="w-full py-2 bg-primary text-white rounded-lg"
                        >
                            关闭
                        </button>
                    </div>
                </div>
            )}

            {/* 消息列表区 */}
            <div className="overflow-hidden">
                <div
                    ref={containerRef}
                    className="overflow-y-auto px-4"
                    style={{ height: `${messageAreaHeight}px` }}
                >
                    {isLoadingMore && (
                        <div className="text-center py-2 text-gray-500">
                            加载中...
                        </div>
                    )}
                    <div className="max-w-4xl mx-auto space-y-4">
                        {messages.map((message) => (
                            <MessageItem
                                currentSelectExpirationMessageId={currentSelectExpirationMessageId}
                                key={message.id}
                                message={message}
                                onUpdateExpiration={handleUpdateExpiration}
                                onClickExpiration={(messageId) =>
                                    setCurrentSelectExpirationMessageId(messageId)
                                }
                            />
                        ))}
                        <div ref={messagesEndRef} />
                        {isMobile && <div className="h-20" />}
                    </div>
                </div>

                {/* 分割线 */}
                <div
                    onMouseDown={handleMouseDown}
                    className="cursor-n-resize h-1 bg-gray-300"
                    style={{ height: "3px" }}
                />
            </div>

            {/* 输入区 */}
            <div
                className={clsx(
                    "border-t bg-white p-4 flex flex-col transition-all duration-300",
                    isExpanded ? "fixed inset-0 z-50" : ""
                )}
                style={{ height: isExpanded ? '100%' : `${inputAreaHeight}px` }}
            >
                <div className="max-w-4xl mx-auto relative flex flex-col flex-1 w-full">
                    {/* 新消息提示 */}
                    {showNewMessageButton && (
                        <button
                            onClick={handleNewMessageClick}
                            className="absolute right-10 bg-primary text-xxs text-white px-2 py-1 rounded-full shadow-lg
                        flex items-center space-x-2 hover:bg-opacity-90 transition-colors z-50"
                            style={{ top: '-1.5rem' }}
                        >
                            <ArrowDownIcon className="w-3 h-3" />
                            <span style={{ marginLeft: '3px' }}>有新消息</span>
                        </button>
                    )}
                    {/* 输入框 */}
                    <div className="relative flex-1">
                        {isCode ? (
                            <AceEditor
                                mode="c_cpp"
                                theme="monokai"
                                value={content}
                                onChange={(value) => setContent(value)}
                                className="border rounded-lg flex-1 w-full"
                                style={{ height: isExpanded ? '100%' : `${inputAreaHeight - 32}px` }}
                                width="100%"
                                height="600px"
                                fontSize={14}
                                showPrintMargin={false}
                                showGutter={true}
                                highlightActiveLine={true}
                                setOptions={{
                                    enableBasicAutocompletion: true,
                                    enableLiveAutocompletion: true,
                                    showLineNumbers: true,
                                    tabSize: 2,
                                }}
                            />
                        ) : (
                            <textarea
                                ref={textareaRef}
                                value={content}
                                onChange={handleInputChange}
                                onKeyDown={handleKeyDown}
                                onPaste={handlePaste}
                                onDrop={handleDrop}
                                onDragOver={(e) => e.preventDefault()}
                                className={clsx(
                                    "w-full p-3 border rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-primary",
                                    isExpanded ? "h-full" : ""
                                )}
                                style={{
                                    height: isExpanded ? '100%' : `${inputAreaHeight - 32}px`,
                                    paddingRight: content ? '6rem' : '3rem'
                                }}
                                placeholder="输入消息...(Ctrl + Enter 发送)"
                            />
                        )}

                        <button
                            onClick={toggleExpand}
                            className={clsx(
                                "absolute top-1 right-1 p-1",
                                isCode ? "bg-primary text-white" : "text-gray-500 hover:bg-gray-700"
                            )}
                        >
                            {isExpanded ? (
                                <ChevronDownIcon className="w-4 h-4" />
                            ) : (
                                <ChevronUpIcon className="w-4 h-4" />
                            )}
                        </button>
                    </div>
                    {/* 工具栏 */}
                    {renderToolbar()}
                </div>
            </div>
        </div>
    );
};

export default Chat;