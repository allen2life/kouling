import { MAX_GIF_FRAMES } from './config';

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageValidationError';
  }
}

export interface SniffedImage {
  mime: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  ext: 'jpg' | 'png' | 'gif' | 'webp';
  w: number;
  h: number;
}

function matchesBytes(bytes: Uint8Array, offset: number, expected: number[]): boolean {
  if (bytes.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function isValidPng(bytes: Uint8Array): boolean {
  if (bytes.length < 33) return false;
  return (
    matchesBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) &&
    matchesBytes(bytes, 12, [0x49, 0x48, 0x44, 0x52])
  );
}

function isValidJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isValidWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  if (
    !matchesBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) ||
    !matchesBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])
  ) {
    return false;
  }
  return (
    matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x20]) ||
    matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x4c]) ||
    matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x58])
  );
}

function skipGifSubBlocks(bytes: Uint8Array, offset: number): number {
  let pos = offset;
  while (pos < bytes.length) {
    const blockSize = bytes[pos++];
    if (blockSize === 0) return pos;
    pos += blockSize;
    if (pos > bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
  }
  throw new ImageValidationError('无效或损坏的图片文件');
}

export function validateGifAndCountFrames(
  bytes: Uint8Array,
  maxGifFrames: number = MAX_GIF_FRAMES,
): number {
  if (bytes.length < 13) throw new ImageValidationError('无效或损坏的图片文件');
  if (
    !matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) &&
    !matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    throw new ImageValidationError('无效或损坏的图片文件');
  }

  const lsdPacked = bytes[10];
  let pos = 13;
  if ((lsdPacked & 0x80) !== 0) {
    pos += 3 * (1 << ((lsdPacked & 0x07) + 1));
    if (pos > bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
  }

  let frameCount = 0;
  let reachedTrailer = false;

  while (pos < bytes.length) {
    const introducer = bytes[pos++];
    if (introducer === 0x3b) {
      reachedTrailer = true;
      break;
    }
    if (introducer === 0x2c) {
      if (pos + 9 > bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
      frameCount += 1;
      if (frameCount > maxGifFrames) {
        throw new ImageValidationError(`GIF 帧数超过限制(${maxGifFrames}帧)`);
      }
      const imgPacked = bytes[pos + 8];
      pos += 9;
      if ((imgPacked & 0x80) !== 0) {
        pos += 3 * (1 << ((imgPacked & 0x07) + 1));
        if (pos > bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
      }
      if (pos >= bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
      pos += 1;
      pos = skipGifSubBlocks(bytes, pos);
    } else if (introducer === 0x21) {
      if (pos >= bytes.length) throw new ImageValidationError('无效或损坏的图片文件');
      pos += 1;
      pos = skipGifSubBlocks(bytes, pos);
    } else if (introducer === 0x00) {
      continue;
    } else {
      throw new ImageValidationError('无效或损坏的图片文件');
    }
  }

  if (frameCount < 1 || !reachedTrailer) {
    throw new ImageValidationError('无效或损坏的图片文件');
  }
  return frameCount;
}

function readU16BE(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

function readU16LE(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8);
}

function readU24LE(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
}

function readU32BE(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function parseJpegDimensions(bytes: Uint8Array): { w: number; h: number } {
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (pos + 2 > bytes.length) break;
    const segLen = readU16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const h = readU16BE(bytes, pos + 3);
      const w = readU16BE(bytes, pos + 5);
      return { w, h };
    }
    if (marker === 0xda) break; // SOS
    pos += segLen;
  }
  return { w: 0, h: 0 };
}

function parseWebpDimensions(bytes: Uint8Array): { w: number; h: number } {
  if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x58]) && bytes.length >= 30) {
    // VP8X: canvas width - 1 at offset 24 (24-bit LE), height - 1 at offset 27
    return { w: readU24LE(bytes, 24) + 1, h: readU24LE(bytes, 27) + 1 };
  }
  if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x4c]) && bytes.length >= 25) {
    // VP8L: signature 0x2f at 20, then 14-bit (w-1), 14-bit (h-1)
    if (bytes[20] === 0x2f) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const w = 1 + (((b1 & 0x3f) << 8) | b0);
      const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { w, h };
    }
  }
  if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x20]) && bytes.length >= 30) {
    // VP8 lossy keyframe start code 9D 01 2A at offset 23
    if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return {
        w: readU16LE(bytes, 26) & 0x3fff,
        h: readU16LE(bytes, 28) & 0x3fff,
      };
    }
  }
  return { w: 0, h: 0 };
}

export function sniffAndValidateImage(
  bytes: Uint8Array,
  maxGifFrames: number = MAX_GIF_FRAMES,
): SniffedImage {
  if (bytes.byteLength === 0) {
    throw new ImageValidationError('无效或损坏的图片文件');
  }
  if (isValidPng(bytes)) {
    return {
      mime: 'image/png',
      ext: 'png',
      w: readU32BE(bytes, 16),
      h: readU32BE(bytes, 20),
    };
  }
  if (isValidJpeg(bytes)) {
    const dim = parseJpegDimensions(bytes);
    return { mime: 'image/jpeg', ext: 'jpg', w: dim.w, h: dim.h };
  }
  if (
    matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    validateGifAndCountFrames(bytes, maxGifFrames);
    return {
      mime: 'image/gif',
      ext: 'gif',
      w: readU16LE(bytes, 6),
      h: readU16LE(bytes, 8),
    };
  }
  if (isValidWebp(bytes)) {
    const dim = parseWebpDimensions(bytes);
    return { mime: 'image/webp', ext: 'webp', w: dim.w, h: dim.h };
  }
  throw new ImageValidationError(
    '仅支持上传图片（JPEG/PNG/GIF/WebP），普通文件请使用浏览器点对点直传',
  );
}
