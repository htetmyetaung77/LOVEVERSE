import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

/**
 * Profile photo upload processing (no external deps).
 *
 * Accepts base64 (optionally a data: URL), validates the decoded size
 * and the magic bytes (JPEG / PNG / WebP only), and strips metadata
 * that can leak location/device info before storage:
 *  - JPEG: APP1 (EXIF/XMP), APP2 (ICC/FlashPix) and COM segments are
 *    removed; APP0/JFIF and everything from SOS onward is kept as-is.
 *  - PNG: eXIf / tEXt / iTXt / zTXt chunks are removed (chunk CRCs
 *    are verified, so corrupt files are rejected).
 *  - WebP: EXIF and XMP chunks are removed, VP8X feature flags for
 *    them are cleared, and the RIFF size is fixed up.
 */

export const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
export const UPLOADED_PHOTO_PREFIX = '/profile/photos/';
export const MAX_PROFILE_PHOTOS = 6;
export const MAX_UPLOADED_PROFILE_PHOTOS = 6;

/** Storage keys are base64url(randomBytes(24)) — see DatingService. */
const STORAGE_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function uploadedPhotoPath(storageKey: string): string {
  return `${UPLOADED_PHOTO_PREFIX}${storageKey}`;
}

/** Returns the storage key for an uploaded-photo path, else null. */
export function uploadedPhotoKey(value: string): string | null {
  if (!value.startsWith(UPLOADED_PHOTO_PREFIX)) return null;
  const key = value.slice(UPLOADED_PHOTO_PREFIX.length);
  return STORAGE_KEY_RE.test(key) ? key : null;
}

export function isUploadedPhotoPath(value: string): boolean {
  return uploadedPhotoKey(value) !== null;
}

/**
 * Photo entries that may be exposed to web clients: https URLs and
 * our own uploaded-photo paths. tg:<file_id> entries (bot photos)
 * and anything else stay server-side only.
 */
export function isWebPhoto(value: string): boolean {
  return value.startsWith('https://') || isUploadedPhotoPath(value);
}

export interface ProcessedProfilePhoto {
  data: Buffer;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

const invalid = (message: string) => new BadRequestException(message);

function decodeBase64(imageBase64: string): Buffer {
  let value = imageBase64.trim();
  const dataUrl = /^data:image\/(?:jpeg|png|webp);base64,/i.exec(value);
  if (dataUrl) value = value.slice(dataUrl[0].length);
  value = value.replace(/\s+/g, '');
  if (!value) throw invalid('imageBase64 must not be empty');
  // Reject oversize payloads before allocating the decoded buffer.
  const maxEncodedLength = Math.ceil(MAX_PROFILE_PHOTO_BYTES / 3) * 4;
  if (value.length > maxEncodedLength) {
    throw new PayloadTooLargeException('Profile photo must be at most 5 MB');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) {
    throw invalid('imageBase64 is not valid base64');
  }
  const data = Buffer.from(value, 'base64');
  if (!data.length) throw invalid('imageBase64 must not be empty');
  if (data.length > MAX_PROFILE_PHOTO_BYTES) {
    throw new PayloadTooLargeException('Profile photo must be at most 5 MB');
  }
  // Buffer.from is lenient about stray bits; require canonical form
  // (padding-insensitive) so malformed input cannot slip through.
  if (data.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw invalid('imageBase64 is not valid base64');
  }
  return data;
}

// ---- JPEG -------------------------------------------------------------------

function stripJpeg(data: Buffer): Buffer {
  // Caller verified FF D8 FF. Walk marker segments until SOS (FF DA);
  // the entropy-coded scan after SOS is copied verbatim.
  const parts: Buffer[] = [data.subarray(0, 2)];
  let offset = 2;
  for (;;) {
    if (offset + 2 > data.length || data[offset] !== 0xff) {
      throw invalid('Invalid JPEG image');
    }
    // Skip 0xFF fill bytes before the marker code.
    let markerAt = offset + 1;
    while (markerAt < data.length && data[markerAt] === 0xff) markerAt += 1;
    if (markerAt >= data.length) throw invalid('Invalid JPEG image');
    const marker = data[markerAt];
    offset = markerAt + 1;
    if (marker === 0xda) {
      // SOS: segment header + scan data + EOI, kept verbatim.
      if (offset + 2 > data.length) throw invalid('Invalid JPEG image');
      const scan = data.subarray(offset - 2);
      if (scan.length < 4 || scan[scan.length - 2] !== 0xff || scan[scan.length - 1] !== 0xd9) {
        throw invalid('Invalid JPEG image');
      }
      parts.push(scan);
      return Buffer.concat(parts);
    }
    if (marker === 0xd9 || marker === 0x00) throw invalid('Invalid JPEG image');
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      // Standalone markers (TEM / RSTn / SOI) carry no payload.
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (offset + 2 > data.length) throw invalid('Invalid JPEG image');
    const segmentLength = data.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > data.length) {
      throw invalid('Invalid JPEG image');
    }
    // APP1 = EXIF/XMP, APP2 = ICC/FlashPix, COM = free-text comment.
    const isMetadata = marker === 0xe1 || marker === 0xe2 || marker === 0xfe;
    if (!isMetadata) {
      parts.push(Buffer.from([0xff, marker]), data.subarray(offset, offset + segmentLength));
    }
    offset += segmentLength;
  }
}

// ---- PNG --------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt']);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function stripPng(data: Buffer): Buffer {
  const parts: Buffer[] = [PNG_SIGNATURE];
  let offset = PNG_SIGNATURE.length;
  let seenIhdr = false;
  let seenIdat = false;
  let seenIend = false;
  while (offset < data.length) {
    if (offset + 12 > data.length) throw invalid('Invalid PNG image');
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) throw invalid('Invalid PNG image');
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > data.length) throw invalid('Invalid PNG image');
    const expectedCrc = data.readUInt32BE(offset + 8 + length);
    if (crc32(data.subarray(offset + 4, offset + 8 + length)) !== expectedCrc) {
      throw invalid('Invalid PNG image');
    }
    if (!seenIhdr && type !== 'IHDR') throw invalid('Invalid PNG image');
    if (type === 'IHDR') seenIhdr = true;
    if (type === 'IDAT') seenIdat = true;
    if (!PNG_METADATA_CHUNKS.has(type)) parts.push(data.subarray(offset, chunkEnd));
    offset = chunkEnd;
    if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }
  if (!seenIhdr || !seenIdat || !seenIend || offset !== data.length) {
    throw invalid('Invalid PNG image');
  }
  return Buffer.concat(parts);
}

// ---- WebP -------------------------------------------------------------------

function stripWebp(data: Buffer): Buffer {
  // Caller verified RIFF....WEBP. Chunks: FourCC + LE size + payload
  // (+ 1 pad byte when the payload size is odd).
  const riffSize = data.readUInt32LE(4);
  if (riffSize + 8 !== data.length) throw invalid('Invalid WebP image');
  const parts: Buffer[] = [];
  let offset = 12;
  let seenImageChunk = false;
  while (offset < data.length) {
    if (offset + 8 > data.length) throw invalid('Invalid WebP image');
    const type = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const chunkEnd = offset + 8 + size + (size % 2);
    if (chunkEnd > data.length) throw invalid('Invalid WebP image');
    if (offset === 12 && !['VP8 ', 'VP8L', 'VP8X'].includes(type)) {
      throw invalid('Invalid WebP image');
    }
    if (type === 'VP8 ' || type === 'VP8L' || type === 'ANMF') seenImageChunk = true;
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(data.subarray(offset, chunkEnd));
      if (type === 'VP8X' && size >= 1) {
        // Clear the EXIF (0x08) and XMP (0x04) feature flags so the
        // header matches the chunks that remain.
        chunk[8] &= ~(0x08 | 0x04);
      }
      parts.push(chunk);
    }
    offset = chunkEnd;
  }
  if (!seenImageChunk || offset !== data.length) throw invalid('Invalid WebP image');
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

// ---- Entry point --------------------------------------------------------------

export function processProfilePhoto(imageBase64: string): ProcessedProfilePhoto {
  const data = decodeBase64(imageBase64);
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { data: stripJpeg(data), contentType: 'image/jpeg' };
  }
  if (data.length >= PNG_SIGNATURE.length && data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { data: stripPng(data), contentType: 'image/png' };
  }
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { data: stripWebp(data), contentType: 'image/webp' };
  }
  throw invalid('Profile photo must be a JPEG, PNG or WebP image');
}
