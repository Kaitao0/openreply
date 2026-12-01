/**
 * Instagram's published limits for reels, shared by the publish page and the
 * API routes so the two cannot drift apart.
 */

export const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
export const MAX_COVER_BYTES = 8 * 1024 * 1024;
export const MIN_VIDEO_SECONDS = 3;
export const MAX_VIDEO_SECONDS = 15 * 60;
export const MAX_CAPTION_LENGTH = 2200;
export const MAX_HASHTAGS = 30;

export function countHashtags(caption: string): number {
  return caption.match(/#[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0;
}

export function getCaptionError(caption: string): string | null {
  if (caption.length > MAX_CAPTION_LENGTH) {
    return `Caption is longer than ${MAX_CAPTION_LENGTH} characters`;
  }
  if (countHashtags(caption) > MAX_HASHTAGS) {
    return `Instagram allows at most ${MAX_HASHTAGS} hashtags`;
  }
  return null;
}
