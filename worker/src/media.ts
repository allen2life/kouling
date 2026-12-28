import { MAX_GIF_FRAMES } from './config';

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageValidationError';
  }
}

function matchesBytes(bytes: Uint8Array, offset: number, expected: number[]): boolean {
  if (bytes.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

function isValidPng(bytes: Uint8Array): boolean {
  // 8-byte PNG signature + at least IHDR chunk header (4 len + 4 'IHDR' + 13 data + 4 CRC = 25)
  if (bytes.length < 33) {
    return false;
  }
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = [0x49, 0x48, 0x44, 0x52]; // 'IHDR'
  return matchesBytes(bytes, 0, pngSig) && matchesBytes(bytes, 12, ihdr);
}

function isValidJpeg(bytes: Uint8Array): boolean {
  // Minimal JPEG: SOI (FF D8) + next marker (FF xx)
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isValidWebp(bytes: Uint8Array): boolean {
  // RIFF (0..3) + fileSize (4..7) + WEBP (8..11) + VP8 /VP8L/VP8X (12..15)
  if (bytes.length < 16) {
    return false;
  }
  const riff = [0x52, 0x49, 0x46, 0x46]; // 'RIFF'
  const webp = [0x57, 0x45, 0x42, 0x50]; // 'WEBP'
  if (!matchesBytes(bytes, 0, riff) || !matchesBytes(bytes, 8, webp)) {
    return false;
  }
  const vp8 = [0x56, 0x50, 0x38, 0x20]; // 'VP8 '
  const vp8l = [0x56, 0x50, 0x38, 0x4c]; // 'VP8L'
  const vp8x = [0x56, 0x50, 0x38, 0x58]; // 'VP8X'
  return (
    matchesBytes(bytes, 12, vp8) ||
    matchesBytes(bytes, 12, vp8l) ||
    matchesBytes(bytes, 12, vp8x)
  );
}

function skipGifSubBlocks(bytes: Uint8Array, offset: number): number {
  let pos = offset;
  while (pos < bytes.length) {
    const blockSize = bytes[pos++];
    if (blockSize === 0) {
      return pos;
    }
    pos += blockSize;
    if (pos > bytes.length) {
      throw new ImageValidationError('无效或损坏的图片文件');
    }
  }
  throw new ImageValidationError('无效或损坏的图片文件');
}

export function validateGifAndCountFrames(
  bytes: Uint8Array,
  maxGifFrames: number = MAX_GIF_FRAMES
): number {
  // 6-byte header + 7-byte Logical Screen Descriptor
  if (bytes.length < 13) {
    throw new ImageValidationError('无效或损坏的图片文件');
  }
  const gif87a = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]; // 'GIF87a'
  const gif89a = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]; // 'GIF89a'
  if (!matchesBytes(bytes, 0, gif87a) && !matchesBytes(bytes, 0, gif89a)) {
    throw new ImageValidationError('图片实际格式与扩展名不匹配');
  }

  const lsdPacked = bytes[10];
  let pos = 13;
  if ((lsdPacked & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((lsdPacked & 0x07) + 1));
    pos += gctSize;
    if (pos > bytes.length) {
      throw new ImageValidationError('无效或损坏的图片文件');
    }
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
      // Image Descriptor (9 bytes following 0x2C)
      if (pos + 9 > bytes.length) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      frameCount += 1;
      if (frameCount > maxGifFrames) {
        throw new ImageValidationError(`GIF 帧数超过限制(${maxGifFrames}帧)`);
      }
      const imgPacked = bytes[pos + 8];
      pos += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        pos += lctSize;
        if (pos > bytes.length) {
          throw new ImageValidationError('无效或损坏的图片文件');
        }
      }
      // LZW Minimum Code Size (1 byte)
      if (pos >= bytes.length) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      pos += 1;
      pos = skipGifSubBlocks(bytes, pos);
    } else if (introducer === 0x21) {
      // Extension block: 1 byte label + sub-blocks
      if (pos >= bytes.length) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      pos += 1;
      pos = skipGifSubBlocks(bytes, pos);
    } else if (introducer === 0x00) {
      // 容忍部分生成器产生的空字节填充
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

export function validateImageBytes(
  bytes: Uint8Array,
  ext: string,
  maxGifFrames: number = MAX_GIF_FRAMES
): void {
  const normalizedExt = ext.toLowerCase().replace(/^\./, '');
  if (bytes.byteLength === 0) {
    throw new ImageValidationError('无效或损坏的图片文件');
  }

  switch (normalizedExt) {
    case 'png':
      if (!isValidPng(bytes)) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      return;
    case 'jpg':
    case 'jpeg':
      if (!isValidJpeg(bytes)) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      return;
    case 'webp':
      if (!isValidWebp(bytes)) {
        throw new ImageValidationError('无效或损坏的图片文件');
      }
      return;
    case 'gif':
      validateGifAndCountFrames(bytes, maxGifFrames);
      return;
    default:
      throw new ImageValidationError('不支持的图片格式');
  }
}
