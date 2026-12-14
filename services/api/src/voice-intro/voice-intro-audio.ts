import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

/**
 * Voice-intro upload processing (no external deps), mirroring
 * dating/profile-photo.ts: base64 in, magic-byte container check,
 * decoded-size cap. Approved containers ONLY:
 *  - M4A/MP4 audio: ftyp box whose major/compatible brand is one of
 *    M4A / M4B / mp42 / mp41 / isom / iso2  -> audio/mp4
 *  - MP3: ID3v2 tag or an MPEG audio frame sync -> audio/mpeg
 *  - AAC: ADTS frame sync -> audio/aac
 *  - OGG: OggS page carrying OpusHead or Vorbis -> audio/ogg
 * WebM (the MediaRecorder default in Chrome/Firefox) is deliberately
 * NOT accepted — clients must record/convert to an approved format;
 * it gets an explicit error so the UI can explain. WAV etc. are
 * rejected generically.
 *
 * Limits (honest): this is container sniffing, not decoding. The
 * client-reported durationSec is range-checked but cannot be verified
 * against the actual audio without a decoder, and embedded metadata
 * (e.g. ID3 tags) is not stripped. Playback is auth-only and served
 * with nosniff + the sniffed content type, never the client's claim.
 */

export const DEFAULT_VOICE_INTRO_MAX_BYTES = 2 * 1024 * 1024;
/** Hard ceiling regardless of the admin setting (8 MB JSON body). */
export const HARD_VOICE_INTRO_MAX_BYTES = 6_000_000;
export const MIN_VOICE_INTRO_DURATION_SEC = 1;
export const MAX_VOICE_INTRO_DURATION_SEC = 30;
/** Below this the upload is accepted but flagged SHORT_DURATION. */
export const RECOMMENDED_MIN_VOICE_INTRO_DURATION_SEC = 15;

export type VoiceIntroContentType = 'audio/mp4' | 'audio/mpeg' | 'audio/aac' | 'audio/ogg';

export interface ProcessedVoiceIntro {
  data: Buffer;
  contentType: VoiceIntroContentType;
  extension: 'm4a' | 'mp3' | 'aac' | 'ogg';
}

/** Auth-only playback path embedded in profile payloads. */
export function voiceIntroPlaybackPath(userId: string): string {
  return `/profile/voice-intro/${userId}/audio`;
}

/** Public voice-intro shape for profile payloads (never bytes/key). */
export function voiceIntroShape(
  userId: string,
  voiceIntro: { durationSec: number } | null | undefined,
) {
  return voiceIntro
    ? { durationSec: voiceIntro.durationSec, playbackPath: voiceIntroPlaybackPath(userId) }
    : null;
}

const invalid = (message: string) => new BadRequestException(message);
export const unsupportedAudio = () =>
  invalid('Voice intro must be an M4A, MP3, AAC or OGG audio file');

function decodeBase64(audioBase64: string, maxBytes: number): Buffer {
  let value = audioBase64.trim();
  const dataUrl = /^data:audio\/(?:mp4|mpeg|aac|ogg|x-m4a|mp3);base64,/i.exec(value);
  if (dataUrl) value = value.slice(dataUrl[0].length);
  value = value.replace(/\s+/g, '');
  if (!value) throw invalid('audioBase64 must not be empty');
  // Reject oversize payloads before allocating the decoded buffer.
  const maxEncodedLength = Math.ceil(maxBytes / 3) * 4;
  if (value.length > maxEncodedLength) {
    throw new PayloadTooLargeException(
      `Voice intro must be at most ${Math.round(maxBytes / 1024)} KB`,
    );
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) {
    throw invalid('audioBase64 is not valid base64');
  }
  const data = Buffer.from(value, 'base64');
  if (!data.length) throw invalid('audioBase64 must not be empty');
  if (data.length > maxBytes) {
    throw new PayloadTooLargeException(
      `Voice intro must be at most ${Math.round(maxBytes / 1024)} KB`,
    );
  }
  // Buffer.from is lenient about stray bits; require canonical form
  // (padding-insensitive) so malformed input cannot slip through.
  if (data.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw invalid('audioBase64 is not valid base64');
  }
  return data;
}

// ---- Container sniffing -----------------------------------------------------

const M4A_BRANDS = new Set(['M4A ', 'M4B ', 'mp42', 'mp41', 'isom', 'iso2']);

function isM4a(data: Buffer): boolean {
  // ISO-BMFF: <boxSize:4> 'ftyp' <majorBrand:4> <minor:4> <compatible...>
  if (data.length < 16 || data.toString('ascii', 4, 8) !== 'ftyp') return false;
  const boxSize = data.readUInt32BE(0);
  if (boxSize < 16 || boxSize > data.length) return false;
  for (let offset = 8; offset + 4 <= boxSize; offset += offset === 8 ? 8 : 4) {
    // offset 8 = major brand, 12 = minor version (skipped), then compatibles.
    if (M4A_BRANDS.has(data.toString('ascii', offset, offset + 4))) return true;
  }
  return false;
}

function isMp3FrameAt(data: Buffer, offset: number): boolean {
  if (offset + 3 > data.length) return false;
  const [b0, b1, b2] = [data[offset], data[offset + 1], data[offset + 2]];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return false; // frame sync
  const version = (b1 >> 3) & 0x03;
  const layer = (b1 >> 1) & 0x03;
  if (version === 0x01 || layer === 0x00) return false; // reserved
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  return bitrateIndex !== 0x00 && bitrateIndex !== 0x0f && sampleRateIndex !== 0x03;
}

function isMp3(data: Buffer): boolean {
  if (isMp3FrameAt(data, 0)) return true;
  // ID3v2: 'ID3' <major:1> <revision:1> <flags:1> <syncsafe size:4>
  if (data.length < 10 || data.toString('ascii', 0, 3) !== 'ID3') return false;
  const major = data[3];
  if (major < 2 || major > 4) return false;
  const sizeBytes = [data[6], data[7], data[8], data[9]];
  if (sizeBytes.some((b) => b & 0x80)) return false; // not syncsafe
  const tagSize =
    ((sizeBytes[0] & 0x7f) << 21) |
    ((sizeBytes[1] & 0x7f) << 14) |
    ((sizeBytes[2] & 0x7f) << 7) |
    (sizeBytes[3] & 0x7f);
  const audioStart = 10 + tagSize + (data[5] & 0x10 ? 10 : 0); // footer flag
  // A tag claiming to run past the file is malformed; a tag-only file
  // (no frames) is not audio. Encoders may pad after the tag, so scan
  // a small window for the first frame sync.
  if (audioStart >= data.length) return false;
  for (let offset = audioStart; offset < Math.min(data.length, audioStart + 1024); offset += 1) {
    if (isMp3FrameAt(data, offset)) return true;
  }
  return false;
}

function isAdtsAac(data: Buffer): boolean {
  // ADTS: 12-bit sync, layer bits must be 00 (distinguishes MP3 sync),
  // then profile / sampling index / channel / 13-bit frame length.
  if (data.length < 7) return false;
  if (data[0] !== 0xff || (data[1] & 0xf6) !== 0xf0) return false;
  const samplingIndex = (data[2] >> 2) & 0x0f;
  if (samplingIndex >= 0x0d) return false; // reserved/forbidden
  const frameLength = ((data[3] & 0x03) << 11) | (data[4] << 3) | ((data[5] >> 5) & 0x07);
  return frameLength >= 7 && frameLength <= data.length;
}

function isOggAudio(data: Buffer): boolean {
  if (data.length < 27 || data.toString('ascii', 0, 4) !== 'OggS' || data[4] !== 0) {
    return false;
  }
  // First page must carry an audio codec id (Opus/Vorbis), so an OGG
  // video (Theora) container is not accepted as a voice intro.
  const head = data.subarray(0, Math.min(data.length, 256));
  return (
    head.includes('OpusHead') || (head.includes(Buffer.from([0x01])) && head.includes('vorbis'))
  );
}

const isWebm = (data: Buffer): boolean =>
  data.length >= 4 && data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3;

/**
 * Decode + validate an upload against the effective size cap.
 * Throws 400 (bad base64 / unsupported container), 413 (oversize).
 */
export function processVoiceIntro(audioBase64: string, maxBytes: number): ProcessedVoiceIntro {
  const cap = Math.min(
    Math.max(1, Math.floor(maxBytes) || DEFAULT_VOICE_INTRO_MAX_BYTES),
    HARD_VOICE_INTRO_MAX_BYTES,
  );
  const data = decodeBase64(audioBase64, cap);
  if (data.length < 16) throw unsupportedAudio();
  if (isWebm(data)) {
    throw invalid(
      'WebM voice recordings are not supported yet. Please upload an M4A, MP3, AAC or OGG file.',
    );
  }
  if (isM4a(data)) return { data, contentType: 'audio/mp4', extension: 'm4a' };
  if (isAdtsAac(data)) return { data, contentType: 'audio/aac', extension: 'aac' };
  if (isMp3(data)) return { data, contentType: 'audio/mpeg', extension: 'mp3' };
  if (isOggAudio(data)) return { data, contentType: 'audio/ogg', extension: 'ogg' };
  throw unsupportedAudio();
}

export function voiceIntroExtension(contentType: string): string {
  switch (contentType) {
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/aac':
      return 'aac';
    case 'audio/ogg':
      return 'ogg';
    default:
      return 'm4a';
  }
}
