/** Which campaigns can be tied to a new reel, and what to warn about. */

export interface PublishableCampaign {
  id: string;
  name: string;
  postId: string | null;
  postUrl: string | null;
  pendingNextReel: boolean;
  matchAnyPost: boolean;
  isActive: boolean;
}

/**
 * "Any post" campaigns cannot belong to one reel. The ones still waiting for a
 * reel come first, since they are the usual choice.
 */
export function getPublishableCampaigns<T extends PublishableCampaign>(
  campaigns: T[]
): T[] {
  return campaigns
    .filter((c) => !c.matchAnyPost)
    .sort((a, b) => Number(b.pendingNextReel) - Number(a.pendingNextReel));
}

export function describeCampaign(campaign: PublishableCampaign): string {
  const target = campaign.pendingNextReel
    ? "waiting for a reel"
    : campaign.postId
      ? "linked to a reel"
      : "no reel";
  return `${campaign.name} (${target}, ${campaign.isActive ? "active" : "paused"})`;
}

/** Consequences of picking this campaign that the owner should see first. */
export function getCampaignWarnings(campaign: PublishableCampaign): string[] {
  const warnings: string[] = [];
  if (campaign.postId) {
    warnings.push(
      "This campaign is linked to another reel. Publishing moves it to the new one."
    );
  }
  if (campaign.isActive) {
    warnings.push(
      "This campaign is already active: it starts replying on the new reel as soon as it is published."
    );
  }
  return warnings;
}
