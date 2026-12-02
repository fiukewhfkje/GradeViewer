import {
  compareVersions,
  officialRelease,
  releaseVersion,
  upstream,
  type ReleaseChannel,
} from "../src/release";
import { cancelBody } from "./provider";

export function releaseReader(
  upstreamFetch: typeof fetch = fetch,
  now = () => Date.now(),
) {
  type Release = ReturnType<typeof officialRelease>;
  const channels: Record<
    ReleaseChannel,
    {
      cached?: { value: Release; until: number };
      flight?: Promise<Release>;
    }
  > = { stable: {}, preview: {} };
  return async (channel: ReleaseChannel = "stable") => {
    const state = channels[channel];
    if (state.cached && state.cached.until > now()) return state.cached.value;
    if (state.flight) return state.flight;
    state.flight = (async () => {
      const response = await upstreamFetch(
        channel === "preview"
          ? `https://api.github.com/repos/${upstream}/releases?per_page=100`
          : `https://github.com/${upstream}/releases/latest/download/manifest.json`,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "GradeViewer-update-check",
          },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok || !response.body) {
        void cancelBody(response.body);
        throw new Error("Release check unavailable.");
      }
      const limit = 1_000_000;
      if (Number(response.headers.get("Content-Length")) > limit) {
        void cancelBody(response.body);
        throw new Error("Release response too large.");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = "",
        size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) throw new Error("Release response too large.");
          text += decoder.decode(value, { stream: true });
        }
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      }
      const data = JSON.parse(text + decoder.decode());
      if (channel === "preview") {
        if (!Array.isArray(data))
          throw new Error("Invalid official release list.");
        let latest: Release | undefined;
        for (const candidate of data) {
          try {
            const release = officialRelease(candidate, "preview");
            if (!latest || compareVersions(release.version, latest.version) > 0)
              latest = release;
          } catch {}
        }
        if (!latest) throw new Error("No official preview-channel release.");
        state.cached = { value: latest, until: now() + 15 * 60000 };
        return latest;
      }
      const manifest = data;
      if (
        manifest.schema !== 2 ||
        manifest.verification !== "github-attestation" ||
        manifest.localSchema !== 1 ||
        !releaseVersion.test(manifest.version) ||
        manifest.version.includes("-") ||
        !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
        !/^[a-f0-9]{64}$/.test(manifest.archiveSha256) ||
        manifest.archive !== "gradeviewer-source.json"
      )
        throw new Error("Invalid official release manifest.");
      const modified = response.headers.get("Last-Modified");
      const value = {
        version: manifest.version,
        publishedAt:
          modified && Number.isFinite(Date.parse(modified))
            ? new Date(modified).toISOString()
            : undefined,
      };
      state.cached = { value, until: now() + 15 * 60000 };
      return value;
    })();
    try {
      return await state.flight;
    } finally {
      state.flight = undefined;
    }
  };
}
export const latestRelease = releaseReader();
