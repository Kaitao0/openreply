"use client";

/* eslint-disable @next/next/no-img-element */

/**
 * Publish Trial Reel
 *
 * Uploads a video and cover, publishes them as an Instagram trial reel and ties
 * a campaign to the new post. Nothing goes live without a confirmation, and
 * turning the campaign on is a second, separate one.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { upload } from "@vercel/blob/client";
import AccountSelect, { type AccountOption } from "@/components/account-select";
import {
  describeCampaign,
  getCampaignWarnings,
  getPublishableCampaigns,
  type PublishableCampaign,
} from "@/lib/reels/campaign-options";
import { toFastStart } from "@/lib/reels/faststart";
import {
  getCaptionError,
  MAX_CAPTION_LENGTH,
  MAX_COVER_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MIN_VIDEO_SECONDS,
} from "@/lib/reels/limits";

const POLL_INTERVAL_MS = 15_000;
const POLL_ATTEMPTS = 40; // ten minutes

type Step = "form" | "uploading" | "processing" | "ready" | "publishing" | "done";

interface Prepared {
  containerId: string;
  videoUrl: string;
  coverUrl: string;
}

interface Published {
  mediaId: string;
  postUrl: string | null;
  linked: boolean;
  isActive: boolean;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.success) {
    throw new Error(payload?.error ?? `Request failed (${res.status})`);
  }
  return payload.data as T;
}

/** Duration in seconds, or null when the browser cannot decode the file. */
function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const finish = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.preload = "metadata";
    video.onloadedmetadata = () => finish(video.duration);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/** Instagram only takes JPEG covers, so convert whatever was picked. */
async function toJpegCover(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1440 / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot process the cover");
  // JPEG has no transparency; without this, transparent areas turn black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.92)
  );
  if (!blob || blob.size > MAX_COVER_BYTES) {
    throw new Error("The cover could not be converted to a JPEG under 8 MB");
  }
  return blob;
}

const fieldClass =
  "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-zinc-500 focus:border-accent/40 focus:outline-none disabled:opacity-60";
const primaryButton =
  "rounded-lg bg-accent px-5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50";
const secondaryButton =
  "rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted hover:text-foreground disabled:opacity-50";

export default function PublishReelPage() {
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [accountId, setAccountId] = useState("");
  // Campaigns are tagged with the account they were loaded for, so switching
  // account never shows (or submits) the previous account's list.
  const [loaded, setLoaded] = useState<{
    accountId: string;
    campaigns: PublishableCampaign[];
  } | null>(null);
  const [storage, setStorage] = useState<{
    configured: boolean;
    prefix: string;
  } | null>(null);

  const [video, setVideo] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [campaignId, setCampaignId] = useState("");

  const [step, setStep] = useState<Step>("form");
  const [progress, setProgress] = useState(0);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [published, setPublished] = useState<Published | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Remounting the file inputs is the only way to clear them.
  const [formKey, setFormKey] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    api<{ instagramAccounts: AccountOption[] }>("/api/instagram/accounts")
      .then((data) => {
        setAccounts(data.instagramAccounts);
        setAccountId(data.instagramAccounts[0]?.id ?? "");
      })
      .catch((err: Error) => setError(err.message));
    api<{ configured: boolean; prefix: string }>("/api/instagram/reels/upload")
      .then(setStorage)
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    api<PublishableCampaign[]>(
      `/api/automations?instagramAccountId=${encodeURIComponent(accountId)}`
    )
      .then((campaigns) => {
        if (!cancelled) {
          setLoaded({ accountId, campaigns: getPublishableCampaigns(campaigns) });
        }
      })
      .catch((err: Error) => setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  useEffect(() => {
    return () => {
      if (coverPreview) URL.revokeObjectURL(coverPreview);
    };
  }, [coverPreview]);

  const working =
    step === "uploading" || step === "processing" || step === "publishing";

  useEffect(() => {
    if (!working) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [working]);

  const campaigns = loaded?.accountId === accountId ? loaded.campaigns : [];
  const campaign = campaigns.find((c) => c.id === campaignId) ?? null;
  const username = accounts.find((a) => a.id === accountId)?.username;
  const captionError = getCaptionError(caption);
  const locked = step !== "form";
  const canPrepare =
    !locked &&
    Boolean(storage?.configured && accountId && video && cover && campaign) &&
    !captionError;

  async function discardUploads(urls: string[]) {
    if (urls.length === 0) return;
    await api("/api/instagram/reels/upload", {
      method: "DELETE",
      body: JSON.stringify({ urls }),
    }).catch(() => {});
  }

  async function waitUntilProcessed(containerId: string) {
    const query = new URLSearchParams({
      containerId,
      instagramAccountId: accountId,
    });
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (!mounted.current) throw new Error("Cancelled");
      const { status, detail } = await api<{
        status: string;
        detail: string | null;
      }>(`/api/instagram/reels/status?${query}`);
      if (status === "FINISHED") return;
      if (status !== "IN_PROGRESS") {
        throw new Error(
          `Instagram could not process the reel: ${detail ?? status}`
        );
      }
    }
    throw new Error("Instagram is still processing after 10 minutes. Try again.");
  }

  async function prepare() {
    if (!video || !cover || !campaign || !storage) return;
    setError(null);
    setProgress(0);
    setStep("uploading");
    const uploaded: string[] = [];

    try {
      const extension = video.name.toLowerCase().endsWith(".mov")
        ? "mov"
        : "mp4";
      if (video.size > MAX_VIDEO_BYTES) {
        throw new Error("The video is larger than 300 MB");
      }
      const duration = await readDuration(video);
      if (
        duration !== null &&
        (duration < MIN_VIDEO_SECONDS || duration > MAX_VIDEO_SECONDS)
      ) {
        throw new Error("Reels must be between 3 seconds and 15 minutes long");
      }

      const [videoBody, coverBody] = await Promise.all([
        toFastStart(video),
        toJpegCover(cover),
      ]);

      const coverBlob = await upload(`${storage.prefix}cover.jpg`, coverBody, {
        access: "public",
        handleUploadUrl: "/api/instagram/reels/upload",
        contentType: "image/jpeg",
      });
      uploaded.push(coverBlob.url);

      const videoBlob = await upload(
        `${storage.prefix}video.${extension}`,
        videoBody,
        {
          access: "public",
          handleUploadUrl: "/api/instagram/reels/upload",
          contentType: extension === "mov" ? "video/quicktime" : "video/mp4",
          multipart: true,
          onUploadProgress: ({ percentage }) => setProgress(percentage),
        }
      );
      uploaded.push(videoBlob.url);

      setStep("processing");
      const { containerId } = await api<{ containerId: string }>(
        "/api/instagram/reels",
        {
          method: "POST",
          body: JSON.stringify({
            instagramAccountId: accountId,
            automationId: campaign.id,
            videoUrl: videoBlob.url,
            coverUrl: coverBlob.url,
            caption,
          }),
        }
      );
      await waitUntilProcessed(containerId);

      setPrepared({
        containerId,
        videoUrl: videoBlob.url,
        coverUrl: coverBlob.url,
      });
      setStep("ready");
    } catch (err) {
      await discardUploads(uploaded);
      setError(err instanceof Error ? err.message : "Upload failed");
      setStep("form");
    }
  }

  async function publish() {
    if (!prepared || !campaign) return;
    const message = [
      `Publish this trial reel to @${username} now?`,
      `It will be linked to the campaign "${campaign.name}".`,
      ...getCampaignWarnings(campaign),
    ].join("\n\n");
    if (!window.confirm(message)) return;

    setError(null);
    setStep("publishing");
    try {
      const result = await api<Published>("/api/instagram/reels/publish", {
        method: "POST",
        body: JSON.stringify({
          instagramAccountId: accountId,
          automationId: campaign.id,
          ...prepared,
        }),
      });
      setPublished(result);
      setStep("done");
    } catch (err) {
      setError(
        `${err instanceof Error ? err.message : "Publishing failed"} — check your Instagram profile before retrying.`
      );
      setStep("ready");
    }
  }

  async function updateCampaign(changes: Record<string, unknown>) {
    if (!campaign) return false;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/automations?id=${encodeURIComponent(campaign.id)}`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function retryLink() {
    if (!published) return;
    const ok = await updateCampaign({
      postId: published.mediaId,
      postUrl: published.postUrl,
      pendingNextReel: false,
    });
    if (ok) setPublished({ ...published, linked: true });
  }

  async function activate() {
    if (!published || !campaign) return;
    if (
      !window.confirm(
        `Activate "${campaign.name}"? It will start replying to comments on this reel.`
      )
    ) {
      return;
    }
    const ok = await updateCampaign({ isActive: true });
    if (ok) setPublished({ ...published, isActive: true });
  }

  function reset() {
    setVideo(null);
    setCover(null);
    setCoverPreview(null);
    setCaption("");
    setCampaignId("");
    setPrepared(null);
    setPublished(null);
    setError(null);
    setStep("form");
    setFormKey((key) => key + 1);
    // The linked campaign changed; reload so the list reflects it.
    if (accountId) {
      api<PublishableCampaign[]>(
        `/api/automations?instagramAccountId=${encodeURIComponent(accountId)}`
      )
        .then((list) =>
          setLoaded({ accountId, campaigns: getPublishableCampaigns(list) })
        )
        .catch((err: Error) => setError(err.message));
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <p className="text-sm text-muted">
        A trial reel is shown only to non-followers. You can share it with your
        followers later from the Instagram app.
      </p>

      {storage && !storage.configured && (
        <div className="rounded border border-warning/30 bg-warning/10 p-3 text-sm text-foreground">
          Uploads are not set up: connect a public Vercel Blob store so that
          BLOB_READ_WRITE_TOKEN is available, then redeploy.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="break-words rounded border border-error/20 bg-error/10 p-3 text-sm text-error"
        >
          {error}
        </div>
      )}

      {step !== "done" && (
        <fieldset key={formKey} disabled={locked} className="space-y-5">
          {accounts.length > 1 && (
            <AccountSelect
              accounts={accounts}
              value={accountId}
              onChange={(id) => {
                setAccountId(id);
                setCampaignId("");
              }}
              includeAll={false}
            />
          )}

          <label className="block space-y-2">
            <span className="text-sm font-semibold">Video (MP4 or MOV)</span>
            <input
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              onChange={(e) => setVideo(e.target.files?.[0] ?? null)}
              className={fieldClass}
            />
          </label>

          <label className="block space-y-2">
            <span className="text-sm font-semibold">Cover (9:16 image)</span>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setCover(file);
                setCoverPreview(file ? URL.createObjectURL(file) : null);
              }}
              className={fieldClass}
            />
          </label>
          {coverPreview && (
            <img
              src={coverPreview}
              alt="Cover preview"
              className="aspect-[9/16] w-32 rounded border border-border object-cover"
            />
          )}

          <label className="block space-y-2">
            <span className="text-sm font-semibold">Caption</span>
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={7}
              className={fieldClass}
            />
            <span
              className={`block text-xs ${captionError ? "text-error" : "text-muted"}`}
            >
              {captionError ?? `${caption.length} / ${MAX_CAPTION_LENGTH}`}
            </span>
          </label>

          <label className="block space-y-2">
            <span className="text-sm font-semibold">Campaign to link</span>
            <select
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
              className={fieldClass}
            >
              <option value="">Choose a campaign…</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {describeCampaign(c)}
                </option>
              ))}
            </select>
            <span className="block text-xs text-muted">
              Missing?{" "}
              <Link href="/campaigns/new" className="underline">
                Create it first
              </Link>
              .
            </span>
          </label>
          {campaign &&
            getCampaignWarnings(campaign).map((warning) => (
              <p
                key={warning}
                className="rounded border border-warning/30 bg-warning/10 p-3 text-sm"
              >
                {warning}
              </p>
            ))}
        </fieldset>
      )}

      {step === "form" && (
        <button onClick={prepare} disabled={!canPrepare} className={primaryButton}>
          Upload and prepare
        </button>
      )}

      <div aria-live="polite" className="text-sm text-muted">
        {step === "uploading" && `Uploading… ${Math.round(progress)}%`}
        {step === "processing" &&
          "Instagram is processing the video. This can take a few minutes; keep this page open."}
        {step === "publishing" && "Publishing…"}
      </div>

      {(step === "ready" || step === "publishing") && (
        <div className="panel space-y-3 rounded p-4">
          <p className="text-sm">
            Ready. Nothing is on Instagram until you publish.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              onClick={publish}
              disabled={step === "publishing"}
              className={primaryButton}
            >
              Publish trial reel
            </button>
            <button
              onClick={() => {
                if (prepared) {
                  void discardUploads([prepared.videoUrl, prepared.coverUrl]);
                }
                setPrepared(null);
                setError(null);
                setStep("form");
              }}
              disabled={step === "publishing"}
              className={secondaryButton}
            >
              Back
            </button>
          </div>
        </div>
      )}

      {step === "done" && published && campaign && (
        <div className="panel space-y-4 rounded p-4 sm:p-6">
          <p className="text-base font-semibold">Trial reel published</p>
          {published.postUrl ? (
            <a
              href={published.postUrl}
              target="_blank"
              rel="noreferrer"
              className="block break-all text-sm underline"
            >
              {published.postUrl}
            </a>
          ) : (
            <p className="text-sm text-muted">
              Media ID {published.mediaId} (link not available yet)
            </p>
          )}

          {!published.linked ? (
            <>
              <p className="text-sm text-error">
                The reel is live but &quot;{campaign.name}&quot; could not be
                linked. Do not publish it again.
              </p>
              <button onClick={retryLink} disabled={busy} className={primaryButton}>
                Retry linking
              </button>
            </>
          ) : (
            <>
              <p className="text-sm">
                Linked to &quot;{campaign.name}&quot;.{" "}
                {published.isActive
                  ? "The campaign is active."
                  : "The campaign is still paused."}
              </p>
              {!published.isActive && (
                <button onClick={activate} disabled={busy} className={primaryButton}>
                  Activate campaign
                </button>
              )}
            </>
          )}

          <button onClick={reset} className={`${secondaryButton} block`}>
            Publish another reel
          </button>
        </div>
      )}
    </div>
  );
}
