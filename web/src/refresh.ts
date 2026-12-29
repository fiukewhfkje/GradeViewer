import {
  api,
  RequestError,
  resultValue,
  type ApiResult,
  type Status,
} from "./api";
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
import {
  snapshotRequest,
  beginRefresh,
  type Page,
  type ReadResult,
  type SnapshotStart,
  type RefreshScope,
  type RefreshStart,
} from "./refresh-start";
export {
  beginRefresh,
  type SnapshotStart,
  type RefreshScope,
  type RefreshStart,
};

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
  preloadedMetadata?: Promise<SavedState["metadata"]> | SavedState["metadata"],
): Promise<{ state: SavedState; cooldown?: number }> {
  const startGeneration =
    (initial?.ok ? initial.generation : undefined) ??
    expectedGeneration ??
    (await repository.generation());
  if (status.schoologyConnected === false && !credentials) {
    const latest = await repository.loadActive();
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
  if (previous.metadata === undefined && preloadedMetadata !== undefined) {
    const loadedMetadata = await preloadedMetadata;
    if (loadedMetadata !== undefined)
      previous = { ...previous, metadata: loadedMetadata };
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
    [...(previous.archivedSchoology ?? []), ...previous.courses.filter(isSchoology)].map((course) => [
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
  let didNetworkCall = !initial;
  let preservePending = false;
  const gradeOwners: Record<string, string> = {};
  const prefetched = new Map<string, ReadResult>();
  let titleDeadline = Infinity;
  let titleSignal: AbortSignal | undefined;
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
      didNetworkCall = true;
      const chunk = jobs.slice(offset, offset + 32);
      const { results } = await api<{ results: ReadResult[] }>(
        "scan/read-batch",
        { scan, jobs: chunk },
        titleSignal,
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
      if (Date.now() >= titleDeadline || titleSignal?.aborted) break;
      let response: Page;
      for (let attempt = 0; ; attempt++) {
        try {
          const key = resource + ":" + (section ?? "") + ":" + (extra ?? "");
          const cached = !next && prefetched.get(key);
          if (cached) {
            prefetched.delete(key);
            if (!cached.ok && cached.error === "batchDeferred") {
              if (titleSignal) return values;
              didNetworkCall = true;
              response = await api("scan/read", {
                scan,
                resource,
                section,
                extra,
                next,
              });
            } else if (!cached.ok)
              throw new RequestError(
                cached.error,
                cached.retryAfter,
                cached.status,
              );
            else response = cached.value;
          } else {
            didNetworkCall = true;
            response = await api(
              "scan/read",
              {
                scan,
                resource,
                section,
                extra,
                next,
              },
              titleSignal,
            );
          }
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
    const candidateRows: { id: string; match: Row; owner: string }[] = [];
    for (const { id, match } of batches) {
      if (!match) continue;
      const owner = nonempty(match.section_id);
      if (!owner) throw new Error("malformed");
      if (seen.has(owner)) continue;
      seen.add(owner);
      const entry = { id, match, owner };
      selectedBatches.push(entry);
      const cached = previous.metadata?.[id];
      if (
        !credentials &&
        !refreshMetadata &&
        cached?.account === account &&
        Date.now() - cached.fetched < 5 * 60000
      )
        candidateRows.push(entry);
    }
    const fingerprintPairs = await Promise.all(
      selectedBatches.map(
        async ({ id, match }) => [id, await fingerprintGrade(match)] as const,
      ),
    );
    const fingerprints = new Map(fingerprintPairs);
    const candidates: string[] = [],
      reused = new Set<string>();
    for (const { id } of candidateRows) {
      if (previous.metadata?.[id]?.fingerprint === fingerprints.get(id))
        candidates.push(id);
    }
    for (const id of candidates) if (startedReuse.has(id)) reused.add(id);

    const remaining = candidates.filter((id) => !reused.has(id));
    for (let offset = 0; offset < remaining.length; offset += 32) {
      const sections = remaining.slice(offset, offset + 32);
      try {
        didNetworkCall = true;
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
            ...cached.payload,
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
          metadata[enrollment] = {
            ...metadata[enrollment],
            payload: { ...metadata[enrollment].payload, scales: p.scales },
          };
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
      parsed = parsed.filter((course) => {
        const old = previousCourses.get(course.id)?.course;
        return (
          course.fields.schedule_only !== "true" ||
          !old ||
          (old.grade.percent === undefined &&
            !old.grade.letter &&
            !old.history.length &&
            !old.assignments.some(graded))
        );
      });
      entry.courses = parsed;
      sources.push(...parsed);
    }
    let cooldown: number | undefined;
    const attemptedTitles = new Set<string>();
    titleDeadline = Date.now() + 4000;
    titleSignal = AbortSignal.timeout(4000);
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
        Date.now() < titleDeadline &&
        !titleSignal.aborted &&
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
          );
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
            let level = new Set(["0"]);
            const visited = new Set<string>();
            while (
              level.size &&
              visited.size < 16 &&
              Date.now() < titleDeadline &&
              !titleSignal.aborted &&
              unresolved.some(({ a }) => !hasTitle(a))
            ) {
              const batch = [...level].slice(0, 16 - visited.size);
              level = new Set();
              for (const folder of batch) visited.add(folder);
              await preload(
                batch.map((extra) => ({
                  resource: "folder",
                  section: enrollment,
                  extra,
                })),
              );
              for (const folder of batch) {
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
                    level.add(String(item.id));
              }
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
    const latest =
      didNetworkCall || !previous.account || previous.account !== account
        ? await repository.loadActive()
        : previous;
    const preserved =
      latest.account === account
        ? repository.schoologyState(latest, schoologyAccount)
        : previous;
    const prevKeys = previous.metadata ? Object.keys(previous.metadata) : [];
    const metadataUnchanged =
      !credentials &&
      !refreshMetadata &&
      latest.account === account &&
      previous.account === account &&
      previous.metadata !== undefined &&
      prevKeys.length > 0 &&
      selectedBatches.length === prevKeys.length &&
      selectedBatches.every(
        ({ id }) => reused.has(id) && metadata[id] === previous.metadata![id],
      );
    const next: SavedState = {
      ...preserved,
      primaryLms:
        preserved.primaryLms ??
        (!latest.account ? latest.primaryLms : undefined),
      account,
      metadata,
      courses: [
        ...reconcile(sources, [
          ...(preserved.archivedSchoology ?? []),
          ...preserved.courses.filter(isSchoology),
        ]),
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
      metadataUnchanged,
    });
    try {
      const committed = await api<{ ok?: unknown; refreshDelay?: number } | null>("scan/commit", {
        scan,
      });
      if (committed?.ok !== true) throw new RequestError("invalidResponse");
      const delay = committed.refreshDelay;
      if (typeof delay === "number" && delay > 0 && delay <= 5000)
        cooldown = Math.max(cooldown ?? 0, Date.now() + delay);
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
      metadataUnchanged,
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
