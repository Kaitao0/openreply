/**
 * Temporary storage for reel uploads (Vercel Blob, public store).
 *
 * Vercel Functions cap request bodies at 4.5 MB, so the browser uploads the
 * video straight to Blob and Instagram downloads it from there. The files only
 * need to live until the reel is published.
 */

import { del, list } from "@vercel/blob";

const ROOT_PREFIX = "reels/";
const BLOB_HOST_SUFFIX = ".public.blob.vercel-storage.com";
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export function isReelStorageConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function getReelUploadPrefix(workspaceId: string): string {
  return `${ROOT_PREFIX}${workspaceId}/`;
}

/**
 * True when `value` points at a file this workspace uploaded. Routes hand these
 * URLs to Instagram and delete them afterwards, so anything else is refused.
 */
export function isWorkspaceReelUrl(value: string, workspaceId: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(BLOB_HOST_SUFFIX) &&
      url.pathname.startsWith(`/${getReelUploadPrefix(workspaceId)}`)
    );
  } catch {
    return false;
  }
}

/** Best effort: a leftover file is picked up by the daily cleanup. */
export async function deleteReelUploads(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  try {
    await del(urls);
  } catch (err) {
    console.warn("[Reel Storage] delete failed:", err);
  }
}

/** Remove uploads that were abandoned or whose publish failed. */
export async function deleteStaleReelUploads(now = Date.now()): Promise<number> {
  if (!isReelStorageConfigured()) return 0;

  const stale: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: ROOT_PREFIX, cursor });
    for (const blob of page.blobs) {
      if (now - new Date(blob.uploadedAt).getTime() > STALE_AFTER_MS) {
        stale.push(blob.url);
      }
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  if (stale.length > 0) await del(stale);
  return stale.length;
}
