import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createTrialReelContainer } from "@/lib/meta/client";
import { fail, metaFailure, requirePublisher } from "@/lib/reels/api";
import { loadPublishTarget } from "@/lib/reels/campaign";
import { getCaptionError } from "@/lib/reels/limits";
import { isWorkspaceReelUrl } from "@/lib/reels/storage";

const schema = z.object({
  instagramAccountId: z.string().min(1),
  automationId: z.string().min(1),
  videoUrl: z.string().url(),
  coverUrl: z.string().url(),
  caption: z.string(),
});

/**
 * Create the trial reel container. Nothing is visible on Instagram until the
 * publish route is called.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;
  const { workspaceId } = guard.context;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Invalid input", 400);
  const { instagramAccountId, automationId, videoUrl, coverUrl, caption } =
    parsed.data;

  const captionError = getCaptionError(caption);
  if (captionError) return fail(captionError, 400);
  if (
    !isWorkspaceReelUrl(videoUrl, workspaceId) ||
    !isWorkspaceReelUrl(coverUrl, workspaceId)
  ) {
    return fail("Upload the video and cover from this page", 400);
  }

  // Checked now as well as at publish time, so a bad choice fails before the
  // owner waits for Instagram to process the video.
  const target = await loadPublishTarget(
    workspaceId,
    instagramAccountId,
    automationId
  );
  if (target.error !== undefined) return fail(target.error, 400);

  try {
    const container = await createTrialReelContainer(
      target.accessToken,
      target.account.instagramId,
      { videoUrl, coverUrl, caption }
    );
    return NextResponse.json({
      success: true,
      data: { containerId: container.id },
    });
  } catch (err) {
    return metaFailure("container creation", err);
  }
}
