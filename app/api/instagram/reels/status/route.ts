import { NextRequest, NextResponse } from "next/server";
import { getWorkspaceInstagramAccount } from "@/lib/instagram-accounts";
import { getMediaContainerStatus } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { fail, metaFailure, requirePublisher } from "@/lib/reels/api";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requirePublisher();
  if (guard.response) return guard.response;

  const containerId = request.nextUrl.searchParams.get("containerId");
  const instagramAccountId =
    request.nextUrl.searchParams.get("instagramAccountId");
  // Digits only: the id is placed in the Graph API path.
  if (!containerId || !/^\d+$/.test(containerId) || !instagramAccountId) {
    return fail("Invalid input", 400);
  }

  const account = await getWorkspaceInstagramAccount(
    guard.context.workspaceId,
    instagramAccountId
  );
  if (!account) return fail("Instagram account not found", 400);

  try {
    const result = await getMediaContainerStatus(
      decryptToken(account.accessToken),
      containerId
    );
    return NextResponse.json({
      success: true,
      data: { status: result.status_code, detail: result.status ?? null },
    });
  } catch (err) {
    return metaFailure("status check", err);
  }
}
