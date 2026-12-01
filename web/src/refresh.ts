import {
  api,
  RequestError,
  resultValue,
  type ApiResult,
  type Status,
} from "./api";
import type { PortalSnapshot } from "./portal-refresh";
import {
  type SourceCourse,
  type SavedState,
  hasTitle,
  graded,
  courseOrder,
  isSchoology,
  emptyState,
} from "./core/model";
import {
  parseSection,
  collection,
  object,
  nonempty,
  assignmentMetadata,
  type Row,
  type SectionPayload,
} from "./core/parser";
import { reconcile } from "./core/reconcile";
import * as repository from "./repository";
type Page = { data: Row; next: boolean; owners?: Record<string, string> };
type ReadResult = ApiResult<Page>;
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
function snapshotRequest(
  previous: SavedState,
  cacheAccount?: string,
  credentials?: { key: string; secret: string },
  refreshMetadata = false,
) {
  const reuse =
    !credentials && !refreshMetadata
      ? Object.entries(previous.metadata ?? {})
          .filter(
            ([, cached]) =>
              cached.account === previous.account &&
              Date.now() - cached.fetched < 5 * 60000,
          )
          .map(([id]) => id)
          .slice(0, 32)
      : [];
  const sectionsWithScales = new Set(
    previous.courses
      .filter((c) => c.fields.reported_scale_id)
      .map((c) => c.fields.section_id),
  );
  const metadataJobs = Object.entries(previous.metadata ?? {})
    .filter(
      ([, cached]) =>
        cached.account === (cacheAccount ?? previous.account) &&
        (refreshMetadata || Date.now() - cached.fetched >= 5 * 60000),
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
): Promise<RefreshStart> {
  const provider =
    scope === "campus" || scope === "carmen"
      ? scope
      : scope === "active" && previous.primaryLms === "carmen"
        ? "carmen"
        : "schoology";
  const body =
    provider === "schoology"
      ? snapshotRequest(previous, previous.account, undefined, manual).body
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
        error.code !== "unlockRequired")
    )
      throw error;
    return { status: await api<Status>("status") };
  }
}

export async function readSnapshot(
  ...args: Parameters<typeof readSnapshotWithCooldown>
) {
  return (await readSnapshotWithCooldown(...args)).state;
}

export async function readSnapshotWithCooldown(
  previous: SavedState,
  status: Status,
  credentials?: { key: string; secret: string },
  refreshMetadata = false,
  initial?: ApiResult<SnapshotStart>,
  expectedGeneration?: number,
): Promise<{ state: SavedState; cooldown?: number }> {
  const startGeneration =
    (initial?.ok ? initial.generation : undefined) ??
    expectedGeneration ??
    (await repository.generation());
  if (status.schoologyConnected === false && !credentials) {
    const latest = await repository.load();
    const base =
      latest.account === status.account
        ? latest
        : previous.account === status.account
          ? previous
          : {
              ...emptyState(),
              primaryLms: !previous.account ? previous.primaryLms : undefined,
            };
    const state = await repository.activate(
      { ...repository.schoologyState(base, null), account: status.account },
      {
        expectedGeneration: startGeneration,
        provider: "schoology",
        schoologyAccount: null,
      },
    );
    return { state };
  }
  const { metadataJobs, body } = snapshotRequest(
    previous,
    status.account,
    credentials,
    refreshMetadata,
  );
  const started = initial
    ? resultValue(initial)
    : await api<SnapshotStart>("scan/start", body);
  const { scan, account: schoologyAccount } = started;
  const account = status.account ?? schoologyAccount;
  previous =
    previous.account === account
      ? repository.schoologyState(previous, schoologyAccount)
      : emptyState();
  const previousCourses = new Map(
    previous.courses.filter(isSchoology).map((course) => [
      course.id,
      {
        course,
        removed: new Set(course.removed),
        assignments: new Map(course.assignments.map((a) => [a.id, a])),
      },
    ]),
  );
  const startedReuse = new Set(started.reused);
  async function fingerprintGrade(row: Row) {
    return btoa(
      String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(JSON.stringify(row)),
          ),
        ),
      ),
    );
  }
  let preservePending = false;
  const gradeOwners: Record<string, string> = {};
  const prefetched = new Map<string, ReadResult>();
  async function preload(
    jobs: { resource: string; section: string; extra?: string }[],
  ) {
    jobs = jobs.filter((job) => {
      const cached = prefetched.get(
        job.resource + ":" + job.section + ":" + (job.extra ?? ""),
      );
      return !cached || (!cached.ok && cached.error === "batchDeferred");
    });

    jobs.sort(
      (a, b) =>
        Number(a.resource === "scales") - Number(b.resource === "scales"),
    );
    for (let offset = 0; offset < jobs.length; offset += 32) {
      const chunk = jobs.slice(offset, offset + 32);
      const { results } = await api<{ results: ReadResult[] }>(
        "scan/read-batch",
        { scan, jobs: chunk },
      );
      if (!Array.isArray(results) || results.length !== chunk.length)
        throw new Error("malformed");
      chunk.forEach((job, index) =>
        prefetched.set(
          job.resource + ":" + job.section + ":" + (job.extra ?? ""),
          results[index],
        ),
      );
    }
  }
  async function read(
    resource: string,
    key?: string,
    section?: string,
    extra?: string,
    optional = false,
  ): Promise<Row[]> {
    const values: Row[] = [];
    let next = false;
    do {
      let response: Page;
      for (let attempt = 0; ; attempt++) {
        try {
          const key = resource + ":" + (section ?? "") + ":" + (extra ?? "");
          const cached = !next && prefetched.get(key);
          if (cached) {
            prefetched.delete(key);
            if (!cached.ok && cached.error === "batchDeferred")
              response = await api("scan/read", {
                scan,
                resource,
                section,
                extra,
                next,
              });
            else if (!cached.ok)
              throw new RequestError(
                cached.error,
                cached.retryAfter,
                cached.status,
              );
            else response = cached.value;
          } else
            response = await api("scan/read", {
              scan,
              resource,
              section,
              extra,
              next,
            });
          break;
        } catch (e) {
          if (
            !optional &&
            e instanceof RequestError &&
            e.code === "providerUnavailable" &&
            e.status === 502 &&
            attempt === 0
          ) {
            await new Promise((r) => setTimeout(r, 150));
            continue;
          }
          throw e;
        }
      }
      values.push(
        ...(key ? collection(response.data[key]) : [object(response.data)]),
      );
      if (resource === "grades" && !section && response.owners)
        Object.assign(gradeOwners, response.owners);
      next = response.next;
    } while (next);
    return values;
  }
  try {
    if (started.prefetched) {
      const { jobs, results } = started.prefetched;
      if (
        !Array.isArray(jobs) ||
        !Array.isArray(results) ||
        results.length !== jobs.length
      )
        throw new Error("malformed");
      jobs.forEach((job, i) =>
        prefetched.set(job.resource + ":" + job.section + ":", results[i]),
      );
    }
    const roots =
      started.roots ??
      (await api<{ sections: Page; grades: ReadResult }>("scan/roots", {
        scan,
      }));
    prefetched.set("sections::", { ok: true, value: roots.sections });
    prefetched.set("grades::", roots.grades);
    const sections = await read("sections", "section"),
      bulk = await read("grades", "section").catch((e) => {
        if (e instanceof RequestError && [403, 502].includes(e.status ?? 0))
          return undefined;
        throw e;
      });
    const metadata: NonNullable<SavedState["metadata"]> = {},
      payloads: { p: SectionPayload; enrollment: string; cachedAt?: number }[] =
        [],
      seen = new Set<string>(),
      sources: SourceCourse[] = [];
    const batches: { id: string; match?: Row }[] = [],
      gradeFailures: { id: string; error: unknown }[] = [];
    const enrollmentIDs = new Set(
      sections.map((enrollment) => {
        const id = nonempty(enrollment.id);
        if (!id) throw new Error("malformed");
        return id;
      }),
    );
    const bulkByOwner = new Map<string, Row[]>();
    for (const row of bulk ?? []) {
      const owner = nonempty(row.section_id);
      if (!owner) continue;
      const rows = bulkByOwner.get(owner);
      if (rows) rows.push(row);
      else bulkByOwner.set(owner, [row]);
    }
    await preload([
      ...[...enrollmentIDs]
        .filter((id) => !bulkByOwner.has(gradeOwners[id] ?? id))
        .map((section) => ({ resource: "grades", section })),
      ...metadataJobs.filter(
        (job) =>
          enrollmentIDs.has(job.section) && previous.metadata?.[job.section],
      ),
    ]);
    for (const id of enrollmentIDs) {
      try {
        const grades =
          bulkByOwner.get(gradeOwners[id] ?? id) ??
          (await read("grades", "section", id));
        const match =
          grades.find((r) => nonempty(r.section_id) === id) ??
          (grades.length === 1 ? grades[0] : undefined);
        if (!match && grades.length) throw new Error("malformed");
        batches.push({ id, match });
      } catch (error) {
        gradeFailures.push({ id, error });
      }
    }
    const owners = new Set(
      batches.map((b) => nonempty(b.match?.section_id)).filter(Boolean),
    );
    for (const failure of gradeFailures)
      if (!(
        failure.error instanceof RequestError &&
        failure.error.status === 403 &&
        owners.has(failure.id)
      ))
        throw failure.error;

    batches.sort(
      (a, b) =>
        Number(!previous.metadata?.[a.id]) - Number(!previous.metadata?.[b.id]),
    );
    const selectedBatches: { id: string; match: Row; owner: string }[] = [];
    const fingerprints = new Map<string, string>();
    const candidates: string[] = [],
      reused = new Set<string>();
    for (const { id, match } of batches) {
      if (!match) continue;
      const owner = nonempty(match.section_id);
      if (!owner) throw new Error("malformed");
      if (seen.has(owner)) continue;
      seen.add(owner);
      selectedBatches.push({ id, match, owner });
      const fingerprint = await fingerprintGrade(match),
        cached = previous.metadata?.[id];
      fingerprints.set(id, fingerprint);
      if (
        !credentials &&
        !refreshMetadata &&
        cached?.account === account &&
        cached.fingerprint === fingerprint &&
        Date.now() - cached.fetched < 5 * 60000
      )
        candidates.push(id);
    }
    for (const id of candidates) if (startedReuse.has(id)) reused.add(id);

    const remaining = candidates.filter((id) => !reused.has(id));
    for (let offset = 0; offset < remaining.length; offset += 32) {
      const sections = remaining.slice(offset, offset + 32);
      try {
        await api("scan/reuse", { scan, sections });
        sections.forEach((id) => reused.add(id));
      } catch {}
    }
    await preload(
      selectedBatches
        .filter(({ id }) => !reused.has(id))
        .flatMap(({ id }) =>
          ["section", "items", "categories", "periods"].map((resource) => ({
            resource,
            section: id,
          })),
        ),
    );
    for (const { id, match, owner } of selectedBatches) {
      const fingerprint = fingerprints.get(id)!,
        cached = previous.metadata?.[id];
      if (reused.has(id) && cached) {
        metadata[id] = cached;
        payloads.push({
          p: {
            ...structuredClone(cached.payload),
            grades: { section: [match] },
            owner,
            fetched: Date.now(),
          },
          enrollment: id,
          cachedAt: cached.fetched,
        });
        continue;
      }
      const [section] = await read("section", undefined, id),
        items = await read("items", "assignment", id),
        categories = await read("categories", "grading_category", id),
        periods = await read("periods", "grading_period", id).catch((e) => {
          if (e instanceof RequestError && e.status === 403) return [];
          throw e;
        });
      const p = {
        section,
        grades: { section: [match] },
        items,
        categories,
        periods,
        owner,
        fetched: Date.now(),
      };
      metadata[id] = {
        account,
        fetched: p.fetched,
        fingerprint,
        payload: { section, items, categories, periods },
      };
      payloads.push({ p, enrollment: id });
    }

    const parsedPayloads = payloads.map((entry) => {
      const courses = parseSection(entry.p);
      return {
        ...entry,
        courses,
        needsScales:
          !entry.p.scales && courses.some((c) => c.fields.reported_scale_id),
      };
    });
    await preload(
      parsedPayloads
        .filter(({ needsScales }) => needsScales)
        .map(({ enrollment }) => ({ resource: "scales", section: enrollment })),
    ).catch(() => {});
    for (const entry of parsedPayloads) {
      const { p, enrollment, cachedAt, needsScales } = entry;
      let parsed = entry.courses;
      if (p.scales && cachedAt) {
        for (const c of parsed)
          if (c.fields.overall_scale_verified_at)
            c.fields.overall_scale_verified_at = String(cachedAt);
      }
      if (needsScales) {
        try {
          p.scales = await read(
            "scales",
            "grading_scale",
            enrollment,
            undefined,
            true,
          );
          metadata[enrollment].payload.scales = p.scales;
          parsed = parseSection(p);
        } catch {
          for (const c of parsed) {
            const old = previousCourses.get(c.id)?.course,
              stamp = Number(old?.fields.overall_scale_verified_at);
            if (
              old?.fields.overall_scale_type &&
              old.fields.reported_scale_id === c.fields.reported_scale_id &&
              old.fields.section_id === c.fields.section_id &&
              Date.now() - stamp < 3600000 &&
              c.fields.reported_numeric_total
            ) {
              c.grade.percent = Number(c.fields.reported_numeric_total);
              delete c.fields.unsupported_overall_scale;
              c.fields.overall_scale_type = old.fields.overall_scale_type;
              c.fields.overall_scale_verified_at = String(stamp);
            }
          }
        }
      }
      entry.courses = parsed;
      sources.push(...parsed);
    }
    let cooldown: number | undefined;
    const attemptedTitles = new Set<string>();
    for (const { courses, enrollment } of parsedPayloads) {
      const unresolved = courses.flatMap((c) => {
        const saved = previousCourses.get(c.id);
        return c.assignments.flatMap((a) => {
          const old = saved?.assignments.get(a.id);
          return !hasTitle(a) &&
            graded(a) &&
            !saved?.removed.has(a.id) &&
            !(old && hasTitle(old)) &&
            Number(old?.fields.title_lookup_retry_after ?? 0) <= Date.now()
            ? [{ a, c }]
            : [];
        });
      });
      const apply = (items: Row[]) => {
        for (const { a, c } of unresolved) {
          const candidates = items.filter(
              (i) =>
                String(i.grade_item_id ?? i.id) === a.fields.assignment_id ||
                String(i.id) === a.fields.assignment_id,
            ),
            valid = candidates
              .map((i) => assignmentMetadata(i, a, c.term.id))
              .filter((x) => x !== undefined);
          if (valid.length === 1) Object.assign(a, valid[0]);
        }
      };

      if (
        unresolved.length &&
        cooldown === undefined &&
        (credentials || refreshMetadata || !previous.courses.length)
      ) {
        for (const { a } of unresolved) attemptedTitles.add(a.id);
        try {
          const lookups = [
            ...new Set(
              unresolved
                .slice(0, 20)
                .filter(({ a }) => !hasTitle(a))
                .map(({ a }) => a.fields.assignment_id),
            ),
          ];
          await preload(
            lookups.map((extra) => ({
              resource: "assignment",
              section: enrollment,
              extra,
            })),
          ).catch((error) => {
            if (error instanceof RequestError && error.code === "rateLimited")
              throw error;
          });
          const queried = new Set<string>();
          for (const { a } of unresolved.slice(0, 20)) {
            if (!hasTitle(a) && !queried.has(a.fields.assignment_id)) {
              queried.add(a.fields.assignment_id);
              try {
                apply(
                  await read(
                    "assignment",
                    undefined,
                    enrollment,
                    a.fields.assignment_id,
                    true,
                  ),
                );
              } catch (e) {
                if (e instanceof RequestError && e.code === "rateLimited")
                  throw e;
              }
            }
          }
          if (unresolved.some(({ a }) => !hasTitle(a)))
            apply(
              await read(
                "assignmentList",
                "assignment",
                enrollment,
                undefined,
                true,
              ),
            );
          if (unresolved.some(({ a }) => !hasTitle(a))) {
            const queue = ["0"],
              visited = new Set<string>();
            while (queue.length && visited.size < 40) {
              const folder = queue.shift()!;
              if (visited.has(folder)) continue;
              visited.add(folder);
              const items = await read(
                "folder",
                "folder-item",
                enrollment,
                folder,
                true,
              );
              apply(items);
              for (const item of items)
                if (
                  item.type === "folder" &&
                  nonempty(item.id) &&
                  !visited.has(String(item.id))
                )
                  queue.push(String(item.id));
            }
          }
        } catch (e) {
          if (e instanceof RequestError && e.code === "rateLimited")
            cooldown = Date.now() + (e.retryAfter ?? 60) * 1000;
        }
      }
    }
    for (const c of sources) {
      c.fields.user_id = schoologyAccount;
      for (const a of c.assignments)
        if (!hasTitle(a)) {
          const old = previousCourses.get(c.id)?.assignments.get(a.id);
          if (attemptedTitles.has(a.id))
            a.fields.title_lookup_retry_after = String(Date.now() + 15 * 60000);
          else if (old?.fields.title_lookup_retry_after)
            a.fields.title_lookup_retry_after =
              old.fields.title_lookup_retry_after;
        }
    }
    const latest = await repository.load();
    const preserved =
      latest.account === account
        ? repository.schoologyState(latest, schoologyAccount)
        : previous;
    const next: SavedState = {
      ...preserved,
      primaryLms:
        preserved.primaryLms ??
        (!latest.account ? latest.primaryLms : undefined),
      account,
      metadata,
      courses: [
        ...reconcile(sources, preserved.courses.filter(isSchoology)),
        ...preserved.courses.filter((c) => !isSchoology(c)),
      ].sort(courseOrder),
    };
    await repository.prepare({
      state: next,
      account,
      previousRevision: started.revision ?? status.revision,
      scan,
      generation: startGeneration,
      schoologyAccount,
    });
    try {
      await api("scan/commit", { scan });
    } catch (error) {
      preservePending =
        error instanceof RequestError &&
        ["networkUnavailable", "invalidResponse"].includes(error.code);
      throw error;
    }
    preservePending = true;
    const active = await repository.activate(next, {
      expectedGeneration: startGeneration,
      provider: "schoology",
      schoologyAccount,
      scan,
    });
    void navigator.storage?.persist?.().catch(() => {});
    return { state: active, cooldown };
  } catch (e) {
    if (!preservePending) {
      await repository.cancel(scan);
      await api("scan/cancel", { scan }).catch(() => {});
    }
    throw e;
  }
}
