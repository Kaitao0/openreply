import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  accountFindFirst: vi.fn(),
  automationFindFirst: vi.fn(),
  automationFindMany: vi.fn(),
  automationUpdate: vi.fn(),
  eventCreate: vi.fn(),
  del: vi.fn(),
  list: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: {
    instagramAccount: { findFirst: mocks.accountFindFirst },
    automation: {
      findFirst: mocks.automationFindFirst,
      findMany: mocks.automationFindMany,
      update: mocks.automationUpdate,
    },
    operationalEvent: { create: mocks.eventCreate },
  },
}));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: mocks.context,
  canManageWorkspace: (role: string) => role !== "MEMBER",
}));
vi.mock("@vercel/blob", () => ({ del: mocks.del, list: mocks.list }));

import { GET as attachCron } from "../app/api/cron/attach-next-reel/route";
import { POST as createReel } from "../app/api/instagram/reels/route";
import { POST as publishReel } from "../app/api/instagram/reels/publish/route";
import { encryptToken, getAuthorizationUrl } from "../lib/meta/oauth";
import {
  getCampaignWarnings,
  getPublishableCampaigns,
} from "../lib/reels/campaign-options";
import { toFastStart } from "../lib/reels/faststart";
import { getCaptionError } from "../lib/reels/limits";
import { isWorkspaceReelUrl } from "../lib/reels/storage";

const VIDEO =
  "https://abc.public.blob.vercel-storage.com/reels/ws_1/video-x.mp4";
const COVER =
  "https://abc.public.blob.vercel-storage.com/reels/ws_1/cover-x.jpg";

let graphCalls: { url: URL; method: string; body: unknown }[];
let containerStatus: string;

function post(body: unknown) {
  return new NextRequest("http://localhost/api", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("INSTAGRAM_APP_ID", "app");
  vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.stubEnv("CRON_SECRET", "cron");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_test");

  graphCalls = [];
  containerStatus = "FINISHED";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      graphCalls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.pathname.endsWith("/media") && method === "POST") {
        return Response.json({ id: "111" });
      }
      if (url.pathname.endsWith("/media_publish")) {
        return Response.json({ id: "222" });
      }
      if (url.searchParams.get("fields") === "permalink") {
        return Response.json({ permalink: "https://instagram.com/reel/abc/" });
      }
      return Response.json({ status_code: containerStatus });
    })
  );

  mocks.context.mockResolvedValue({ workspaceId: "ws_1", role: "OWNER" });
  mocks.accountFindFirst.mockResolvedValue({
    id: "acc_1",
    instagramId: "999",
    accessToken: encryptToken("token"),
  });
  mocks.automationFindFirst.mockResolvedValue({
    id: "camp_1",
    name: "Guide",
    isActive: false,
    matchAnyPost: false,
  });
  mocks.automationUpdate.mockResolvedValue({ isActive: false });
  mocks.eventCreate.mockResolvedValue({});
});

describe("publishing a trial reel", () => {
  const createBody = {
    instagramAccountId: "acc_1",
    automationId: "camp_1",
    videoUrl: VIDEO,
    coverUrl: COVER,
    caption: "ciao #ai",
  };
  const publishBody = {
    instagramAccountId: "acc_1",
    automationId: "camp_1",
    containerId: "111",
    videoUrl: VIDEO,
    coverUrl: COVER,
  };

  it("asks Meta for the publishing permission", () => {
    const scope = new URL(
      getAuthorizationUrl("https://x.test/cb", "state")
    ).searchParams.get("scope");
    expect(scope?.split(",")).toContain("instagram_business_content_publish");
  });

  it("creates a manually graduated trial container without publishing", async () => {
    const res = await createReel(post(createBody));
    expect(await res.json()).toEqual({
      success: true,
      data: { containerId: "111" },
    });
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0].url.host).toBe("graph.instagram.com");
    expect(graphCalls[0].body).toEqual({
      media_type: "REELS",
      video_url: VIDEO,
      cover_url: COVER,
      caption: "ciao #ai",
      trial_params: { graduation_strategy: "MANUAL" },
    });
  });

  it("refuses files that this workspace did not upload", async () => {
    const res = await createReel(
      post({ ...createBody, videoUrl: "https://evil.test/video.mp4" })
    );
    expect(res.status).toBe(400);
    expect(graphCalls).toHaveLength(0);
  });

  it("refuses members", async () => {
    mocks.context.mockResolvedValue({ workspaceId: "ws_1", role: "MEMBER" });
    expect((await publishReel(post(publishBody))).status).toBe(403);
    expect(graphCalls).toHaveLength(0);
  });

  it("publishes, links the campaign without activating it, and cleans up", async () => {
    const res = await publishReel(post(publishBody));
    expect((await res.json()).data).toEqual({
      mediaId: "222",
      postUrl: "https://instagram.com/reel/abc/",
      linked: true,
      isActive: false,
    });
    expect(mocks.automationUpdate).toHaveBeenCalledWith({
      where: { id: "camp_1" },
      data: {
        postId: "222",
        postUrl: "https://instagram.com/reel/abc/",
        pendingNextReel: false,
      },
    });
    expect(mocks.del).toHaveBeenCalledWith([VIDEO, COVER]);
  });

  it.each(["IN_PROGRESS", "PUBLISHED", "ERROR"])(
    "does not publish a container that is %s",
    async (status) => {
      containerStatus = status;
      expect((await publishReel(post(publishBody))).status).toBe(409);
      expect(graphCalls.some((c) => c.method === "POST")).toBe(false);
    }
  );

  it("still reports the reel as published when linking fails", async () => {
    mocks.automationUpdate.mockRejectedValue(new Error("db down"));
    const res = await publishReel(post(publishBody));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({
      mediaId: "222",
      linked: false,
    });
  });
});

describe("attach-next-reel cron", () => {
  it("skips reels that already have a campaign", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [
            {
              id: "taken",
              media_product_type: "REELS",
              timestamp: "2026-12-01T10:00:00Z",
              permalink: "https://instagram.com/reel/taken/",
            },
            {
              id: "free",
              media_product_type: "REELS",
              timestamp: "2026-12-01T12:00:00Z",
              permalink: "https://instagram.com/reel/free/",
            },
          ],
        })
      )
    );
    mocks.automationFindMany
      .mockResolvedValueOnce([
        {
          id: "waiting",
          instagramAccountId: "acc_1",
          createdAt: new Date("2026-11-30T00:00:00Z"),
          instagramAccount: { id: "acc_1", accessToken: encryptToken("t") },
        },
      ])
      .mockResolvedValueOnce([{ postId: "taken" }]);
    mocks.list.mockResolvedValue({
      blobs: [
        { url: "old", uploadedAt: new Date(Date.now() - 48 * 3600 * 1000) },
        { url: "new", uploadedAt: new Date() },
      ],
      hasMore: false,
    });

    const res = await attachCron(
      new NextRequest("http://localhost/api/cron/attach-next-reel", {
        headers: { authorization: "Bearer cron" },
      })
    );

    expect((await res.json()).data).toMatchObject({
      bound: 1,
      removedUploads: 1,
    });
    expect(mocks.automationUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ postId: "free" }),
      })
    );
    expect(mocks.del).toHaveBeenCalledWith(["old"]);
  });
});

describe("publish helpers", () => {
  it("only trusts this workspace's blob URLs", () => {
    expect(isWorkspaceReelUrl(VIDEO, "ws_1")).toBe(true);
    expect(isWorkspaceReelUrl(VIDEO, "ws_2")).toBe(false);
    expect(
      isWorkspaceReelUrl(
        "https://abc.public.blob.vercel-storage.com/reels/ws_1/../ws_2/a.mp4",
        "ws_1"
      )
    ).toBe(false);
  });

  it("enforces caption limits", () => {
    expect(getCaptionError("ok #uno #due")).toBeNull();
    expect(getCaptionError("a".repeat(2201))).toContain("2200");
    expect(getCaptionError("#a ".repeat(31))).toContain("30");
  });

  it("offers waiting campaigns first and warns about live ones", () => {
    const base = {
      postId: null,
      postUrl: null,
      matchAnyPost: false,
      pendingNextReel: false,
      isActive: false,
    };
    const list = getPublishableCampaigns([
      { ...base, id: "linked", name: "L", postId: "1", isActive: true },
      { ...base, id: "any", name: "A", matchAnyPost: true },
      { ...base, id: "waiting", name: "W", pendingNextReel: true },
    ]);
    expect(list.map((c) => c.id)).toEqual(["waiting", "linked"]);
    expect(getCampaignWarnings(list[0])).toEqual([]);
    expect(getCampaignWarnings(list[1])).toHaveLength(2);
  });
});

describe("toFastStart", () => {
  function box(type: string, ...parts: Uint8Array[]): Uint8Array {
    const size = 8 + parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(size);
    new DataView(out.buffer).setUint32(0, size);
    out.set(new TextEncoder().encode(type), 4);
    let at = 8;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  function chunkTable(offset: number) {
    const body = new Uint8Array(12);
    new DataView(body.buffer).setUint32(4, 1);
    new DataView(body.buffer).setUint32(8, offset);
    return box("stco", body);
  }

  const ftyp = box("ftyp", new Uint8Array(4));
  const mdat = box("mdat", new TextEncoder().encode("SAMPLE"));
  const moovFor = (offset: number) =>
    box("moov", box("trak", box("mdia", box("minf", box("stbl", chunkTable(offset))))));
  const sampleOffset = ftyp.length + 8;

  it("moves the index forward and keeps offsets on the same bytes", async () => {
    const moov = moovFor(sampleOffset);
    const result = new Uint8Array(
      await (
        await toFastStart(new Blob([ftyp, mdat, moov] as BlobPart[]))
      ).arrayBuffer()
    );

    expect(result.length).toBe(ftyp.length + mdat.length + moov.length);
    expect(new TextDecoder().decode(result.slice(ftyp.length + 4, ftyp.length + 8))).toBe("moov");
    // The single chunk offset is the last field of the moved index.
    const shifted = new DataView(result.buffer).getUint32(
      ftyp.length + moov.length - 4
    );
    expect(shifted).toBe(sampleOffset + moov.length);
    expect(new TextDecoder().decode(result.slice(shifted, shifted + 6))).toBe("SAMPLE");
  });

  it("returns files that are already fast start untouched", async () => {
    const file = new Blob([ftyp, moovFor(0), mdat] as BlobPart[]);
    expect(await toFastStart(file)).toBe(file);
  });

  it("rejects files that are not MP4", async () => {
    await expect(toFastStart(new Blob(["not a video at all"]))).rejects.toThrow();
  });
});
