import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";

/**
 * The account to publish from and the campaign to link, both scoped to the
 * workspace. Returns an error message when the pair cannot be used.
 */
export async function loadPublishTarget(
  workspaceId: string,
  instagramAccountId: string,
  automationId: string
) {
  const [account, automation] = await Promise.all([
    prisma.instagramAccount.findFirst({
      where: { id: instagramAccountId, workspaceId },
    }),
    prisma.automation.findFirst({
      where: { id: automationId, workspaceId, instagramAccountId },
    }),
  ]);

  if (!account) return { error: "Instagram account not found" } as const;
  if (!automation) {
    return { error: "Campaign not found for this account" } as const;
  }
  if (automation.matchAnyPost) {
    return {
      error: "This campaign matches any post, so it cannot be tied to one reel",
    } as const;
  }

  return {
    account,
    automation,
    accessToken: decryptToken(account.accessToken),
  } as const;
}
