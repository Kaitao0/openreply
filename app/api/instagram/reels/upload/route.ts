import { NextRequest, NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { z } from "zod";
import { fail, requirePublisher } from "@/lib/reels/api";
import { MAX_COVER_BYTES, MAX_VIDEO_BYTES } from "@/lib/reels/limits";
import {
  deleteReelUploads,
  getReelUploadPrefix,
  isReelStorageConfigured,
  isWorkspaceReelUrl,
} from "@/lib/reels/storage";

export const dynamic = "force-dynamic";

/** Where the browser may upload, and whether storage is set up at all. */
export async function GET() {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;

  return NextResponse.json({
    success: true,
    data: {
      configured: isReelStorageConfigured(),
      prefix: getReelUploadPrefix(guard.context.workspaceId),
    },
  });
}

/**
 * Hands the browser a short-lived token for one file. No upload-completed
 * callback is registered, so every request here comes from a signed-in user.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;
  if (!isReelStorageConfigured()) {
    return fail("BLOB_READ_WRITE_TOKEN is not set", 503);
  }

  const prefix = getReelUploadPrefix(guard.context.workspaceId);

  try {
    const result = await handleUpload({
      request,
      body: (await request.json()) as HandleUploadBody,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(prefix)) {
          throw new Error("Upload path is not allowed");
        }
        const isCover = pathname.toLowerCase().endsWith(".jpg");
        return {
          allowedContentTypes: isCover
            ? ["image/jpeg"]
            : ["video/mp4", "video/quicktime"],
          maximumSizeInBytes: isCover ? MAX_COVER_BYTES : MAX_VIDEO_BYTES,
          addRandomSuffix: true,
        };
      },
    });
    return NextResponse.json(result);
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Upload failed", 400);
  }
}

const discardSchema = z.object({ urls: z.array(z.string().url()).max(10) });

/** Discard files for a reel that will not be published. */
export async function DELETE(request: NextRequest) {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;

  const parsed = discardSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Invalid input", 400);

  await deleteReelUploads(
    parsed.data.urls.filter((url) =>
      isWorkspaceReelUrl(url, guard.context.workspaceId)
    )
  );
  return NextResponse.json({ success: true });
}
