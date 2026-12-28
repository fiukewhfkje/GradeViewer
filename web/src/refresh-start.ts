import { api, RequestError, type ApiResult, type Status } from "./api";
import type { PortalSnapshot } from "./portal-refresh";
import type { SavedState } from "./core/model";
import type { Row } from "./core/parser";
import * as repository from "./repository";

export type Page = {
  data: Row;
  next: boolean;
  owners?: Record<string, string>;
};
export type ReadResult = ApiResult<Page>;
export interface SnapshotStart {
  scan: string;
  account: string;
  revision?: string;
  roots?: { sections: Page; grades: ReadResult };
  reused?: string[];
  prefetched?: {
    jobs: { resource: string; section: string }[];
    results: ReadResult[];
  };
}
export type RefreshScope =
  "active" | "all" | "campus" | "carmen" | "schoology-only";
export interface RefreshStart {
  status: Status;
  schoology?: ApiResult<SnapshotStart>;
  campus?: ApiResult<PortalSnapshot>;
  carmen?: ApiResult<PortalSnapshot>;
}

export function snapshotRequest(
  previous: SavedState,
  cacheAccount?: string,
  credentials?: { key: string; secret: string },
  refreshMetadata = false,
  metadataSummary?: repository.MetadataSummary,
) {
  const entries = Object.entries(metadataSummary ?? previous.metadata ?? {});
  const now = Date.now();
  const reuse =
    !credentials && !refreshMetadata
      ? entries
          .filter(
            ([, cached]) =>
              cached.account === previous.account &&
              now - cached.fetched < 5 * 60000,
          )
          .map(([id]) => id)
          .slice(0, 32)
      : [];
  const sectionsWithScales = new Set(
    previous.courses
      .filter((c) => c.fields.reported_scale_id)
      .map((c) => c.fields.section_id),
  );
  const metadataJobs = entries
    .filter(
      ([, cached]) =>
        cached.account === (cacheAccount ?? previous.account) &&
        (refreshMetadata || now - cached.fetched >= 5 * 60000),
    )
    .flatMap(([section]) =>
      [
        "section",
        "items",
        "categories",
        "periods",
        ...(sectionsWithScales.has(section) ? ["scales"] : []),
      ].map((resource) => ({ resource, section })),
    );
  return {
    metadataJobs,
    body: {
      ...credentials,
      refreshMetadata,
      includeRoots: true,
      reuse,
      prefetch: metadataJobs.slice(0, 32),
      prefetchMetadata: true,
    },
  };
}

export async function beginRefresh(
  previous: SavedState,
  manual = false,
  scope: RefreshScope = "active",
  expectedGeneration?: number,
  metadataSummary?: repository.MetadataSummary,
): Promise<RefreshStart> {
  const provider =
    scope === "campus" || scope === "carmen"
      ? scope
      : scope === "active" && previous.primaryLms === "carmen"
        ? "carmen"
        : "schoology";
  const body =
    provider === "schoology"
      ? snapshotRequest(
          previous,
          previous.account,
          undefined,
          manual,
          metadataSummary,
        ).body
      : {};
  const generation = expectedGeneration ?? (await repository.generation());
  try {
    const started = await api<RefreshStart>("refresh/start", {
      ...body,
      provider,
      previousAccount: previous.account,
      includeCampus: provider === "schoology" && scope !== "schoology-only",
    });
    for (const result of [started.schoology, started.campus, started.carmen])
      if (result?.ok) result.generation = generation;
    return started;
  } catch (error) {
    if (
      !(error instanceof RequestError) ||
      (![404, 405].includes(error.status ?? 0) &&
        error.code !== "signInRequired" &&
        error.code !== "featureDisabled")
    )
      throw error;
    return { status: await api<Status>("status") };
  }
}
