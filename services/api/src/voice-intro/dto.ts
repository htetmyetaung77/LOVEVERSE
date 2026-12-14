import { IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { MAX_VOICE_INTRO_DURATION_SEC, MIN_VOICE_INTRO_DURATION_SEC } from './voice-intro-audio';

/**
 * POST /profile/voice-intro body. audioBase64 is an M4A/MP3/AAC/OGG
 * file (optionally a data:audio/...;base64 URL); the decoded size cap
 * is BetaSettings.voiceIntroMaxBytes (default 2 MiB, hard ceiling
 * 6 MB) and the container is magic-byte checked in voice-intro-audio.ts.
 * durationSec is client-measured (no server decoder); 1-30s accepted,
 * under 15s returns a SHORT_DURATION warning.
 */
export class UploadVoiceIntroDto {
  @IsString() @Length(1, 8_000_000) audioBase64!: string;
  @IsNumber()
  @Min(MIN_VOICE_INTRO_DURATION_SEC)
  @Max(MAX_VOICE_INTRO_DURATION_SEC)
  durationSec!: number;
}

export class ReportVoiceIntroDto {
  @IsString() @Length(1, 100) reason!: string;
  @IsOptional() @IsString() @MaxLength(2000) details?: string;
}
