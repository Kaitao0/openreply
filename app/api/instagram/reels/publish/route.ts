import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import {
  getMediaContainerStatus,
  getMediaPermalink,
  publishMediaContainer,
} from "@/lib/meta/client";
import { fail, metaFailure, requirePublisher } from "@/lib/reels/api";
import { loadPublishTarget } from "@/lib/reels/campaign";
import { deleteReelUploads, isWorkspaceReelUrl } from "@/lib/reels/storage";

const schema = z.object({
  instagramAccountId: z.string().min(1),
  automationId: z.string().min(1),
  // Digits only: the id is placed in the Graph API path.
  containerId: z.string().regex(/^\d+$/),
  videoUrl: z.string().url(),
  coverUrl: z.string().url(),
});

/**
 * Publish the trial reel and tie the chosen campaign to it. The campaign's
 * on/off state is left alone: turning it on is a separate, confirmed action.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;
  const { workspaceId } = guard.context;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Invalid input", 400);
  const { instagramAccountId, automationId, containerId, videoUrl, coverUrl } =
    parsed.data;

  const target = await loadPublishTarget(
    workspaceId,
    instagramAccountId,
    automationId
  );
  if (target.error !== undefined) return fail(target.error, 400);
  const { account, accessToken } = target;

  let mediaId: string;
  try {
    const { status_code: status } = await getMediaContainerStatus(
      accessToken,
      containerId
    );
    if (status === "PUBLISHED") {
      return fail(
        "This reel is already published. Check your Instagram profile before trying again.",
        409
      );
    }
    if (status !== "FINISHED") {
      return fail(`Instagram is not ready to publish this reel (${status})`, 409);
    }
    mediaId = (
      await publishMediaContainer(accessToken, account.instagramId, containerId)
    ).id;
  } catch (err) {
    return metaFailure("publish", err);
  }

  // The reel is live from here on: nothing below may report the publish as
  // failed, or the owner could post it twice.
  const postUrl = await getMediaPermalink(accessToken, mediaId).catch((err) => {
    console.warn("[Reels] permalink lookup failed:", err);
    return null;
  });

  let linked = false;
  let isActive = target.automation.isActive;
  try {
    const updated = await prisma.automation.update({
      where: { id: automationId },
      data: { postId: mediaId, postUrl, pendingNextReel: false },
    });
    linked = true;
    isActive = updated.isActive;
  } catch (err) {
    console.error("[Reels] linking the campaign failed:", err);
  }

  await prisma.operationalEvent
    .create({
      data: {
        workspaceId,
        source: "SYSTEM",
        level: linked ? "INFO" : "ERROR",
        message: linked
          ? `Trial reel published and linked to "${target.automation.name}"`
          : `Trial reel published but not linked to "${target.automation.name}"`,
        payload: { mediaId, postUrl, automationId },
      },
    })
    .catch(() => {});

  await deleteReelUploads(
    [videoUrl, coverUrl].filter((url) => isWorkspaceReelUrl(url, workspaceId))
  );

  return NextResponse.json({
    success: true,
    data: { mediaId, postUrl, linked, isActive },
  });
}
