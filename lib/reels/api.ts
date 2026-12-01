import { NextResponse } from "next/server";
import { MetaApiError, TokenExpiredError } from "@/lib/meta/client";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

export function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

/** Publishing is limited to owners and admins, like editing campaigns. */
export async function requirePublisher() {
  const context = await getCurrentWorkspaceContext();
  if (!context) return { response: fail("Unauthorized", 401) } as const;
  if (!canManageWorkspace(context.role)) {
    return {
      response: fail("Only owners and admins can publish reels", 403),
    } as const;
  }
  return { context } as const;
}

/**
 * Turn a Meta failure into something the owner can act on. An account connected
 * before the publishing scope existed has to authorize again.
 */
export function metaFailure(action: string, err: unknown) {
  console.error(`[Reels] ${action} failed:`, err);
  const message = err instanceof Error ? err.message : "Unknown error";
  const needsReconnect =
    err instanceof TokenExpiredError ||
    (err instanceof MetaApiError &&
      (err.code === 10 || err.code === 200 || /permission/i.test(message)));

  return fail(
    needsReconnect
      ? `Instagram refused the request. Reconnect the account from Settings to grant publishing, then try again. (${message})`
      : message,
    502
  );
}
