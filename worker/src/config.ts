export const MAX_CONTENT_LENGTH = 6 * 1024 * 1024; // 6MB（预留 multipart 头部开销）
export const MAX_MSGTEXT_LENGTH = 6 * 1024; // 6KB
export const MAX_FILE_LENGTH = 5 * 1024 * 1024; // 5MB
export const MAX_IMAGE_LENGTH = 5 * 1024 * 1024; // 5MB
export const MAX_GIF_FRAMES = 300;

export const MAX_MESSAGES_PER_HOLE = 1000;
export const MAX_HOLE_STORAGE = 100 * 1024 * 1024; // 100MB
export const MAX_EXPIRATION_SECONDS = 30 * 24 * 3600; // 单条消息最长保留30天（自创建起）

export const ALLOWED_IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
]);

export const CODE_DISK_TXT_EXTENSIONS = new Set([
  'py',
  'js',
  'jsx',
  'ts',
  'tsx',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'html',
  'css',
]);

export const ALLOWED_FILE_EXTENSIONS = new Set([
  // 图片
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  // 文档
  'txt',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  // 程序（存入 R2 时统一改存为 .txt，防止被解析执行）
  'py',
  'js',
  'jsx',
  'ts',
  'tsx',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'html',
  'css',
  // 压缩包
  'zip',
  'rar',
  '7z',
]);

export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export const R2_DELETE_BATCH_SIZE = 1000;
