import CryptoKit
import Foundation

public enum RefreshScope: String, Sendable {
    case active
    case all
    case campus
    case carmen
    case schoologyOnly = "schoology-only"
}

public struct SchoologyCredentials: Sendable {
    public let key: String
    public let secret: String

    public init(key: String, secret: String) {
        self.key = key
        self.secret = secret
    }
}

public struct SnapshotSyncResult: Sendable {
    public let state: SavedState
    public let cooldown: Double?

    public init(state: SavedState, cooldown: Double? = nil) {
        self.state = state
        self.cooldown = cooldown
    }
}

public struct SyncCoordinator: Sendable {
    public let api: HostedAPIClient
    public let repository: LocalRepository

    public init(api: HostedAPIClient, repository: LocalRepository) {
        self.api = api
        self.repository = repository
    }

    public func schoologyState(_ state: SavedState, schoologyAccount: String?) -> SavedState {
        let keep: (Course) -> Bool = { course in
            guard isSchoology(course) else { return true }
            guard let schoologyAccount else { return false }
            let owner = course.fields["user_id"] ?? state.account
            return owner == schoologyAccount
        }
        let filteredCourses = state.courses.filter(keep)
        let filteredArchived = state.archivedSchoology?.filter { course in
            guard let schoologyAccount else { return false }
            let owner = course.fields["user_id"] ?? state.account
            return isSchoology(course) && owner == schoologyAccount
        }
        let validIDs = Set(filteredCourses.map(\.id)).union((filteredArchived ?? []).map(\.id))
        var next = state
        next.courses = filteredCourses
        next.archivedSchoology = (filteredArchived?.isEmpty ?? true) ? nil : filteredArchived
        next.scenarios = state.scenarios.filter { id, _ in
            isPortalCourseID(id) || validIDs.contains(id)
        }
        if schoologyAccount == nil {
            next.hiddenSchoology = nil
            next.schoologyVisibility = nil
            next.metadata = nil
        } else if let vis = state.schoologyVisibility, vis.account != schoologyAccount {
            next.hiddenSchoology = nil
            next.schoologyVisibility = nil
        }
        return next
    }

    public func snapshotRequestBody(
        previous: SavedState,
        cacheAccount: String?,
        credentials: SchoologyCredentials? = nil,
        refreshMetadata: Bool = false,
        metadataSummary: [String: MetadataSummaryEntry]? = nil,
        now: Double = Date().timeIntervalSince1970 * 1000
    ) -> (metadataJobs: [ScanJob], body: JSONRow) {
        let entries: [(String, MetadataSummaryEntry)]
        if let metadataSummary {
            entries = metadataSummary.map { ($0.key, $0.value) }
        } else if let meta = previous.metadata {
            entries = meta.map { ($0.key, MetadataSummaryEntry(account: $0.value.account, fetched: $0.value.fetched)) }
        } else {
            entries = []
        }

        let reuse: [String]
        if credentials == nil && !refreshMetadata {
            reuse = entries
                .filter { _, cached in
                    cached.account == previous.account && now - cached.fetched < 5 * 60_000
                }
                .map(\.0)
                .prefix(32)
                .map { $0 }
        } else {
            reuse = []
        }

        let sectionsWithScales = Set(
            previous.courses
                .filter { $0.fields["reported_scale_id"] != nil }
                .compactMap { $0.fields["section_id"] }
        )

        let targetAccount = cacheAccount ?? previous.account
        let metadataJobs: [ScanJob] = entries
            .filter { _, cached in
                cached.account == targetAccount && (refreshMetadata || now - cached.fetched >= 5 * 60_000)
            }
            .flatMap { section, _ -> [ScanJob] in
                var resources = ["section", "items", "categories", "periods"]
                if sectionsWithScales.contains(section) { resources.append("scales") }
                return resources.map { ScanJob(resource: $0, section: section) }
            }

        var body: JSONRow = [
            "refreshMetadata": .bool(refreshMetadata),
            "includeRoots": .bool(true),
            "reuse": .array(reuse.map(JSONValue.string)),
            "prefetch": .array(metadataJobs.prefix(32).map { job in
                .object(["resource": .string(job.resource), "section": .string(job.section)])
            }),
            "prefetchMetadata": .bool(true),
        ]
        if let credentials {
            body["key"] = .string(credentials.key)
            body["secret"] = .string(credentials.secret)
        }
        return (metadataJobs, body)
    }

    public func beginRefresh(
        userId: String,
        previous: SavedState,
        manual: Bool = false,
        scope: RefreshScope = .active,
        expectedGeneration: Int? = nil,
        metadataSummary: [String: MetadataSummaryEntry]? = nil
    ) async throws -> (start: RefreshStart, generation: Int) {
        let provider: String
        switch scope {
        case .campus: provider = "campus"
        case .carmen: provider = "carmen"
        case .active: provider = previous.primaryLms == .carmen ? "carmen" : "schoology"
        case .all, .schoologyOnly: provider = "schoology"
        }

        var body: JSONRow = if provider == "schoology" {
            snapshotRequestBody(
                previous: previous,
                cacheAccount: previous.account,
                credentials: nil,
                refreshMetadata: manual,
                metadataSummary: metadataSummary
            ).body
        } else {
            [:]
        }

        body["provider"] = .string(provider)
        if let prevAccount = previous.account {
            body["previousAccount"] = .string(prevAccount)
        }
        body["includeCampus"] = .bool(provider == "schoology" && scope != .schoologyOnly)

        var generation = expectedGeneration
        if !userId.isEmpty, generation == nil {
            generation = try await repository.generation(userId: userId)
        }
        let started: RefreshStart
        do {
            started = try await api.refreshStart(body: body)
        } catch let error as RequestError {
            let fallback = error.status == 404 || error.status == 405 || error.code == "featureDisabled"
            guard fallback, !error.sessionRejected else { throw error }
            started = RefreshStart(status: try await api.status())
        }
        if started.status.authenticated, let id = started.status.user?.id, !id.isEmpty, id != userId {
            generation = try await repository.generation(userId: id)
        }
        return (started, generation ?? 0)
    }

    public func recoverPendingIfCommitted(
        userId: String,
        status: HostedStatus
    ) async throws -> SavedState? {
        guard let pending = try await repository.loadPending(userId: userId) else { return nil }
        if let committed = status.committedScan, committed == pending.scan {
            let gen: Int
            if let pendingGen = pending.generation {
                gen = pendingGen
            } else {
                gen = try await repository.generation(userId: userId)
            }
            return try await activate(
                pending.state,
                userId: userId,
                expectedGeneration: gen,
                providerSchoologyAccount: pending.schoologyAccount,
                scan: pending.scan,
                metadataUnchanged: pending.metadataUnchanged ?? false
            )
        }
        if status.revision != pending.previousRevision {
            try await repository.cancelPending(scan: pending.scan, userId: userId)
        }
        return nil
    }

    public func synchronizeVisibility(
        userId: String,
        local: SavedState,
        status: HostedStatus, expectedGeneration: Int? = nil
    ) async throws -> SavedState {
        guard status.authenticated,
              var remote = status.schoologyVisibility,
              let account = local.account, account == status.account else {
            return local
        }
        if let existing = local.schoologyVisibility,
           existing.scope == remote.scope,
           existing.revision >= remote.revision {
            return local
        }

        let generation: Int
        if let expectedGeneration { generation = expectedGeneration }
        else { generation = try await repository.generation(userId: userId) }
        if local.schoologyVisibility == nil,
           let legacyHidden = local.hiddenSchoology,
           !legacyHidden.isEmpty {
            let legacy = Array(Set(
                local.courses
                    .filter { course in
                        schoologyHidden(course, keys: legacyHidden) &&
                            (course.fields["user_id"] ?? local.account) == remote.account
                    }
                    .map(physicalKey)
            ))
            guard legacy.count <= 512 else { throw RequestError(code: "visibilityLimit") }
            let sections = legacy.sorted()
            for start in stride(from: 0, to: sections.count, by: 64) {
                try Task.checkCancellation()
                remote = try await api.updateCourseVisibility(body: [
                    "account": .string(remote.account),
                    "scope": .string(remote.scope),
                    "import": .array(sections[start...].prefix(64).map(JSONValue.string)),
                ])
            }
        }

        return try await mergeVisibility(userId: userId, account: account, remote: remote, expectedGeneration: generation)
    }

    public func mergeVisibility(
        userId: String,
        account: String,
        remote: SchoologyVisibility, expectedGeneration: Int? = nil
    ) async throws -> SavedState {
        let gen: Int
        if let expectedGeneration { gen = expectedGeneration }
        else { gen = try await repository.generation(userId: userId) }
        return try await repository.mergeVisibility(userId: userId, generation: gen, account: account, remote: remote)
    }

    public func readSnapshotWithCooldown(
        userId: String,
        previous initialPrevious: SavedState,
        status: HostedStatus,
        credentials: SchoologyCredentials? = nil,
        refreshMetadata: Bool = false,
        initial: ApiResult<SnapshotStart>? = nil,
        expectedGeneration: Int? = nil
    ) async throws -> SnapshotSyncResult {
        let startGeneration: Int
        if case .ok(_, let gen?) = initial {
            if let expectedGeneration, gen != expectedGeneration { throw RepositoryError.accountChanged }
            startGeneration = gen
        } else if let expectedGeneration {
            startGeneration = expectedGeneration
        } else {
            startGeneration = try await repository.generation(userId: userId)
        }

        if status.schoologyConnected == false && credentials == nil {
            let latest = try await repository.loadActive(userId: userId)
            if status.account == nil && latest.account == nil && hasSavedGrades(latest) {
                return SnapshotSyncResult(state: latest)
            }
            let base: SavedState
            if latest.account == status.account {
                base = latest
            } else if initialPrevious.account == status.account {
                base = initialPrevious
            } else {
                var empty = SavedState.empty()
                if initialPrevious.account == nil { empty.primaryLms = initialPrevious.primaryLms }
                base = empty
            }
            var cleared = schoologyState(base, schoologyAccount: nil)
            cleared.account = status.account
            let activated = try await activate(
                cleared,
                userId: userId,
                expectedGeneration: startGeneration,
                providerSchoologyAccount: nil,
                scan: nil,
                metadataUnchanged: false
            )
            return SnapshotSyncResult(state: activated)
        }

        var previous = initialPrevious
        if previous.metadata == nil {
            previous.metadata = try await repository.loadMetadata(userId: userId)
        }

        let req = snapshotRequestBody(
            previous: previous,
            cacheAccount: status.account,
            credentials: credentials,
            refreshMetadata: refreshMetadata
        )

        let started: SnapshotStart
        if let initial {
            started = try resultValue(initial)
        } else {
            started = try await api.scanStart(body: req.body)
        }

        let scan = started.scan
        let schoologyAccount = started.account
        let account = status.account ?? schoologyAccount
        previous = previous.account == account
            ? schoologyState(previous, schoologyAccount: schoologyAccount)
            : .empty()

        let previousSchoologyCourses = (previous.archivedSchoology ?? []) + previous.courses.filter(isSchoology)
        var previousCourses: [String: (course: Course, removed: Set<String>, assignments: [String: Assignment])] = [:]
        for course in previousSchoologyCourses {
            previousCourses[course.id] = (
                course: course,
                removed: Set(course.removed),
                assignments: Dictionary(course.assignments.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
            )
        }

        let startedReuse = Set(started.reused ?? [])
        var didNetworkCall = initial == nil
        var preservePending = false
        var gradeOwners: [String: String] = [:]
        var prefetched: [String: ApiResult<ScanPage>] = [:]

        func cacheKey(_ resource: String, _ section: String?, _ extra: String?) -> String {
            "\(resource):\(section ?? ""):\(extra ?? "")"
        }

        func fingerprintGrade(_ row: JSONRow) -> String {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let data = (try? encoder.encode(row)) ?? Data()
            let digest = SHA256.hash(data: data)
            return Data(digest).base64EncodedString()
        }

        func preload(_ inputJobs: [ScanJob]) async throws {
            var jobs = inputJobs.filter { job in
                guard let cached = prefetched[cacheKey(job.resource, job.section, job.extra)] else {
                    return true
                }
                if case .failure(let error, _, _) = cached, error == "batchDeferred" {
                    return true
                }
                return false
            }
            jobs.sort { a, b in
                (a.resource == "scales" ? 1 : 0) < (b.resource == "scales" ? 1 : 0)
            }
            var offset = 0
            while offset < jobs.count {
                didNetworkCall = true
                let end = min(offset + 32, jobs.count)
                let chunk = Array(jobs[offset..<end])
                let results = try await api.scanReadBatch(scan: scan, jobs: chunk)
                for (index, job) in chunk.enumerated() {
                    prefetched[cacheKey(job.resource, job.section, job.extra)] = results[index]
                }
                offset = end
            }
        }

        func read(
            _ resource: String,
            key: String? = nil,
            section: String? = nil,
            extra: String? = nil,
            optional: Bool = false
        ) async throws -> [JSONRow] {
            var values: [JSONRow] = []
            var next = false
            repeat {
                var page: ScanPage!
                var attempt = 0
                while true {
                    do {
                        let k = cacheKey(resource, section, extra)
                        if !next, let cached = prefetched.removeValue(forKey: k) {
                            switch cached {
                            case .failure(let error, _, _) where error == "batchDeferred":
                                didNetworkCall = true
                                page = try await api.scanRead(scan: scan, resource: resource, section: section, extra: extra, next: next)
                            case .failure(let error, let status, let retryAfter):
                                throw RequestError(code: error, retryAfter: retryAfter, status: status)
                            case .ok(let value, _):
                                page = value
                            }
                        } else {
                            didNetworkCall = true
                            page = try await api.scanRead(scan: scan, resource: resource, section: section, extra: extra, next: next)
                        }
                        break
                    } catch let e as RequestError {
                        if !optional && e.code == "providerUnavailable" && e.status == 502 && attempt == 0 {
                            attempt += 1
                            try await Task.sleep(for: .milliseconds(150))
                            continue
                        }
                        throw e
                    }
                }
                if let key {
                    values.append(contentsOf: try jsonCollection(page.data[key]))
                } else {
                    values.append(page.data)
                }
                if resource == "grades" && section == nil, let owners = page.owners {
                    for (k, v) in owners { gradeOwners[k] = v }
                }
                next = page.next
            } while next
            return values
        }

        do {
            if let pre = started.prefetched {
                guard pre.jobs.count == pre.results.count else { throw RequestError(code: "malformed") }
                for (index, job) in pre.jobs.enumerated() {
                    prefetched[cacheKey(job.resource, job.section, job.extra)] = pre.results[index]
                }
            }

            let roots: ScanRootsResponse
            if let r = started.roots {
                roots = r
            } else {
                didNetworkCall = true
                roots = try await api.scanRoots(scan: scan)
            }
            prefetched[cacheKey("sections", nil, nil)] = .ok(value: roots.sections, generation: nil)
            prefetched[cacheKey("grades", nil, nil)] = roots.grades

            let sections = try await read("sections", key: "section")
            let bulk: [JSONRow]?
            do {
                bulk = try await read("grades", key: "section")
            } catch let e as RequestError where e.status == 403 || e.status == 502 {
                bulk = nil
            }

            var enrollmentOrder: [String] = []
            var enrollmentIDs = Set<String>()
            for enrollment in sections {
                guard let id = jsonNonempty(enrollment["id"]) else { throw RequestError(code: "malformed") }
                if enrollmentIDs.insert(id).inserted { enrollmentOrder.append(id) }
            }

            var bulkByOwner: [String: [JSONRow]] = [:]
            for row in bulk ?? [] {
                if let owner = jsonNonempty(row["section_id"]) {
                    bulkByOwner[owner, default: []].append(row)
                }
            }

            let gradeJobs = enrollmentOrder
                .filter { id in bulkByOwner[gradeOwners[id] ?? id] == nil }
                .map { ScanJob(resource: "grades", section: $0) }
            let metaJobs = req.metadataJobs.filter { job in
                enrollmentIDs.contains(job.section) && previous.metadata?[job.section] != nil
            }
            try await preload(gradeJobs + metaJobs)

            var batches: [(id: String, match: JSONRow?)] = []
            var gradeFailures: [(id: String, error: Error)] = []
            for id in enrollmentOrder {
                do {
                    let grades: [JSONRow]
                    if let cachedGrades = bulkByOwner[gradeOwners[id] ?? id] {
                        grades = cachedGrades
                    } else {
                        grades = try await read("grades", key: "section", section: id)
                    }
                    let match = grades.first(where: { jsonNonempty($0["section_id"]) == id })
                        ?? (grades.count == 1 ? grades[0] : nil)
                    if match == nil && !grades.isEmpty { throw RequestError(code: "malformed") }
                    batches.append((id: id, match: match))
                } catch let error as RequestError where error.sessionRejected {
                    throw error
                } catch {
                    gradeFailures.append((id: id, error: error))
                }
            }

            let owners = Set(batches.compactMap { $0.match.flatMap { jsonNonempty($0["section_id"]) } })
            for failure in gradeFailures {
                if let e = failure.error as? RequestError, e.status == 403, owners.contains(failure.id) {
                    continue
                }
                throw failure.error
            }

            batches.sort { a, b in
                (previous.metadata?[a.id] == nil ? 1 : 0) < (previous.metadata?[b.id] == nil ? 1 : 0)
            }

            let nowMs = Date().timeIntervalSince1970 * 1000
            var seen = Set<String>()
            var selectedBatches: [(id: String, match: JSONRow, owner: String)] = []
            var candidateIDs: [String] = []
            for batch in batches {
                guard let match = batch.match else { continue }
                guard let owner = jsonNonempty(match["section_id"]) else { throw RequestError(code: "malformed") }
                guard seen.insert(owner).inserted else { continue }
                selectedBatches.append((id: batch.id, match: match, owner: owner))
                if credentials == nil && !refreshMetadata,
                   let cached = previous.metadata?[batch.id],
                   cached.account == account,
                   nowMs - cached.fetched < 5 * 60_000 {
                    candidateIDs.append(batch.id)
                }
            }

            var fingerprints: [String: String] = [:]
            for item in selectedBatches {
                fingerprints[item.id] = fingerprintGrade(item.match)
            }

            let reuseCandidates = candidateIDs.filter { id in
                previous.metadata?[id]?.fingerprint == fingerprints[id]
            }
            var reused = Set(reuseCandidates.filter { startedReuse.contains($0) })
            let remainingReuse = reuseCandidates.filter { !reused.contains($0) }
            var offset = 0
            while offset < remainingReuse.count {
                let end = min(offset + 32, remainingReuse.count)
                let slice = Array(remainingReuse[offset..<end])
                do {
                    didNetworkCall = true
                    try await api.scanReuse(scan: scan, sections: slice)
                    slice.forEach { reused.insert($0) }
                } catch let error as RequestError where error.sessionRejected || error.code == "rateLimited" {
                    throw error
                } catch {}
                offset = end
            }

            let fetchJobs = selectedBatches
                .filter { !reused.contains($0.id) }
                .flatMap { item in
                    ["section", "items", "categories", "periods"].map {
                        ScanJob(resource: $0, section: item.id)
                    }
                }
            try await preload(fetchJobs)

            var metadata: [String: SectionMetadataCache] = [:]
            struct ParsedEntry {
                var payload: SectionPayload
                var enrollment: String
                var cachedAt: Double?
                var courses: [SourceCourse]
                var needsScales: Bool
            }
            var parsedEntries: [ParsedEntry] = []

            for item in selectedBatches {
                let fp = fingerprints[item.id]!
                if reused.contains(item.id), let cached = previous.metadata?[item.id] {
                    metadata[item.id] = cached
                    let payload = SectionPayload(
                        section: cached.payload.section,
                        grades: ["section": .array([.object(item.match)])],
                        items: cached.payload.items,
                        categories: cached.payload.categories,
                        periods: cached.payload.periods,
                        scales: cached.payload.scales,
                        owner: item.owner,
                        fetched: Date().timeIntervalSince1970 * 1000
                    )
                    let courses = try parseSection(payload)
                    parsedEntries.append(ParsedEntry(
                        payload: payload,
                        enrollment: item.id,
                        cachedAt: cached.fetched,
                        courses: courses,
                        needsScales: payload.scales == nil && courses.contains { $0.fields["reported_scale_id"] != nil }
                    ))
                    continue
                }

                let sectionRows = try await read("section", section: item.id)
                guard let section = sectionRows.first else { throw RequestError(code: "malformed") }
                let items = try await read("items", key: "assignment", section: item.id)
                let categories = try await read("categories", key: "grading_category", section: item.id)
                let periods: [JSONRow]
                do {
                    periods = try await read("periods", key: "grading_period", section: item.id)
                } catch let e as RequestError where e.status == 403 {
                    periods = []
                }

                let fetchedAt = Date().timeIntervalSince1970 * 1000
                let payload = SectionPayload(
                    section: section,
                    grades: ["section": .array([.object(item.match)])],
                    items: items,
                    categories: categories,
                    periods: periods,
                    scales: nil,
                    owner: item.owner,
                    fetched: fetchedAt
                )
                metadata[item.id] = SectionMetadataCache(
                    account: account,
                    fetched: fetchedAt,
                    fingerprint: fp,
                    payload: SectionMetadataPayload(
                        section: section,
                        items: items,
                        categories: categories,
                        periods: periods
                    )
                )
                let courses = try parseSection(payload)
                parsedEntries.append(ParsedEntry(
                    payload: payload,
                    enrollment: item.id,
                    cachedAt: nil,
                    courses: courses,
                    needsScales: courses.contains { $0.fields["reported_scale_id"] != nil }
                ))
            }

            let scaleJobs = parsedEntries
                .filter(\.needsScales)
                .map { ScanJob(resource: "scales", section: $0.enrollment) }
            if !scaleJobs.isEmpty {
                do { try await preload(scaleJobs) }
                catch let error as RequestError where error.sessionRejected || error.code == "rateLimited" { throw error }
                catch {}
            }

            var sources: [SourceCourse] = []
            for idx in parsedEntries.indices {
                if parsedEntries[idx].payload.scales != nil, let cachedAt = parsedEntries[idx].cachedAt {
                    for cIdx in parsedEntries[idx].courses.indices {
                        if parsedEntries[idx].courses[cIdx].fields["overall_scale_verified_at"] != nil {
                            parsedEntries[idx].courses[cIdx].fields["overall_scale_verified_at"] = String(cachedAt)
                        }
                    }
                }
                if parsedEntries[idx].needsScales {
                    do {
                        let scales = try await read(
                            "scales",
                            key: "grading_scale",
                            section: parsedEntries[idx].enrollment,
                            optional: true
                        )
                        parsedEntries[idx].payload.scales = scales
                        metadata[parsedEntries[idx].enrollment]?.payload.scales = scales
                        parsedEntries[idx].courses = try parseSection(parsedEntries[idx].payload)
                    } catch let error as RequestError where error.sessionRejected || error.code == "rateLimited" {
                        throw error
                    } catch {
                        let nowCheck = Date().timeIntervalSince1970 * 1000
                        for cIdx in parsedEntries[idx].courses.indices {
                            let c = parsedEntries[idx].courses[cIdx]
                            if let old = previousCourses[c.id]?.course,
                               let scaleType = old.fields["overall_scale_type"],
                               old.fields["reported_scale_id"] == c.fields["reported_scale_id"],
                               old.fields["section_id"] == c.fields["section_id"],
                               let stampStr = old.fields["overall_scale_verified_at"],
                               let stamp = Double(stampStr),
                               nowCheck - stamp < 3_600_000,
                               let totalStr = c.fields["reported_numeric_total"],
                               let total = Double(totalStr) {
                                parsedEntries[idx].courses[cIdx].grade.percent = total
                                parsedEntries[idx].courses[cIdx].fields.removeValue(forKey: "unsupported_overall_scale")
                                parsedEntries[idx].courses[cIdx].fields["overall_scale_type"] = scaleType
                                parsedEntries[idx].courses[cIdx].fields["overall_scale_verified_at"] = String(stamp)
                            }
                        }
                    }
                }

                parsedEntries[idx].courses = parsedEntries[idx].courses.filter { course in
                    guard course.fields["schedule_only"] == "true" else { return true }
                    guard let old = previousCourses[course.id]?.course else { return true }
                    return old.grade.percent == nil &&
                        old.grade.letter == nil &&
                        old.history.isEmpty &&
                        !old.assignments.contains(where: graded)
                }
            }

            var cooldown: Double?
            var attemptedTitles = Set<String>()
            let titleCheckNow = Date().timeIntervalSince1970 * 1000

            for idx in parsedEntries.indices {
                let enrollment = parsedEntries[idx].enrollment
                var unresolvedIndices: [(courseIndex: Int, assignmentIndex: Int)] = []
                for cIdx in parsedEntries[idx].courses.indices {
                    let c = parsedEntries[idx].courses[cIdx]
                    let saved = previousCourses[c.id]
                    for aIdx in c.assignments.indices {
                        let a = c.assignments[aIdx]
                        let old = saved?.assignments[a.id]
                        let retryAfter = Double(old?.fields["title_lookup_retry_after"] ?? "") ?? 0
                        if !hasTitle(a),
                           graded(a),
                           !(saved?.removed.contains(a.id) ?? false),
                           !(old.map(hasTitle) ?? false),
                           retryAfter <= titleCheckNow {
                            unresolvedIndices.append((cIdx, aIdx))
                        }
                    }
                }

                func applyItems(_ items: [JSONRow]) {
                    for pair in unresolvedIndices {
                        let a = parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex]
                        let termID = parsedEntries[idx].courses[pair.courseIndex].term.id
                        guard let aid = a.fields["assignment_id"] else { continue }
                        let candidates = items.filter { item in
                            jsonText(item["grade_item_id"] ?? item["id"]) == aid || jsonText(item["id"]) == aid
                        }
                        let valid = candidates.compactMap { assignmentMetadata($0, row: a, period: termID) }
                        if valid.count == 1 {
                            parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex] = valid[0]
                        }
                    }
                }

                func anyStillUnresolved() -> Bool {
                    unresolvedIndices.contains { pair in
                        !hasTitle(parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex])
                    }
                }

                if !unresolvedIndices.isEmpty && cooldown == nil &&
                    (credentials != nil || refreshMetadata || previous.courses.isEmpty) {
                    for pair in unresolvedIndices {
                        attemptedTitles.insert(parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex].id)
                    }
                    do {
                        let first20 = unresolvedIndices.prefix(20)
                        var uniqueLookups: [String] = []
                        var seenLookups = Set<String>()
                        for pair in first20 {
                            let a = parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex]
                            if !hasTitle(a), let aid = a.fields["assignment_id"], seenLookups.insert(aid).inserted {
                                uniqueLookups.append(aid)
                            }
                        }
                        do {
                            try await preload(uniqueLookups.map {
                                ScanJob(resource: "assignment", section: enrollment, extra: $0)
                            })
                        } catch let error as RequestError where error.sessionRejected || error.code == "rateLimited" {
                            throw error
                        } catch {}

                        var queried = Set<String>()
                        for pair in first20 {
                            let a = parsedEntries[idx].courses[pair.courseIndex].assignments[pair.assignmentIndex]
                            if !hasTitle(a), let aid = a.fields["assignment_id"], queried.insert(aid).inserted {
                                do {
                                    applyItems(try await read("assignment", section: enrollment, extra: aid, optional: true))
                                } catch let error as RequestError where error.sessionRejected || error.code == "rateLimited" {
                                    throw error
                                } catch {}
                            }
                        }

                        if anyStillUnresolved() {
                            applyItems(try await read("assignmentList", key: "assignment", section: enrollment, optional: true))
                        }

                        if anyStillUnresolved() {
                            var queue = ["0"]
                            var visited = Set<String>()
                            while !queue.isEmpty && visited.count < 40 {
                                let folder = queue.removeFirst()
                                guard visited.insert(folder).inserted else { continue }
                                let items = try await read("folder", key: "folder-item", section: enrollment, extra: folder, optional: true)
                                applyItems(items)
                                for item in items {
                                    if jsonNonempty(item["type"]) == "folder",
                                       let fid = jsonNonempty(item["id"]),
                                       !visited.contains(fid) {
                                        queue.append(fid)
                                    }
                                }
                            }
                        }
                    } catch let e as RequestError where e.code == "rateLimited" {
                        cooldown = Date().timeIntervalSince1970 * 1000 + (e.retryAfter ?? 60) * 1000
                    }
                }

                sources.append(contentsOf: parsedEntries[idx].courses)
            }

            let retryStamp = String(Date().timeIntervalSince1970 * 1000 + 15 * 60_000)
            for idx in sources.indices {
                sources[idx].fields["user_id"] = schoologyAccount
                for aIdx in sources[idx].assignments.indices {
                    let a = sources[idx].assignments[aIdx]
                    if !hasTitle(a) {
                        let old = previousCourses[sources[idx].id]?.assignments[a.id]
                        if attemptedTitles.contains(a.id) {
                            sources[idx].assignments[aIdx].fields["title_lookup_retry_after"] = retryStamp
                        } else if let prevRetry = old?.fields["title_lookup_retry_after"] {
                            sources[idx].assignments[aIdx].fields["title_lookup_retry_after"] = prevRetry
                        }
                    }
                }
            }

            let latest: SavedState
            if didNetworkCall || previous.account == nil || previous.account != account {
                latest = try await repository.loadActive(userId: userId)
            } else {
                latest = previous
            }

            let preserved = latest.account == account
                ? schoologyState(latest, schoologyAccount: schoologyAccount)
                : previous

            let prevKeys = previous.metadata.map { Array($0.keys) } ?? []
            let metadataUnchanged = credentials == nil &&
                !refreshMetadata &&
                latest.account == account &&
                previous.account == account &&
                previous.metadata != nil &&
                !prevKeys.isEmpty &&
                selectedBatches.count == prevKeys.count &&
                selectedBatches.allSatisfy { item in
                    reused.contains(item.id) && metadata[item.id] == previous.metadata?[item.id]
                }

            let prevSchoology = (preserved.archivedSchoology ?? []) + preserved.courses.filter(isSchoology)
            let reconciled = reconcile(sources, previous: prevSchoology)
            var next = preserved
            if next.primaryLms == nil && latest.account == nil {
                next.primaryLms = latest.primaryLms
            }
            next.account = account
            next.metadata = metadata
            next.courses = (reconciled + preserved.courses.filter { !isSchoology($0) }).sorted(by: courseOrder)

            try await repository.preparePending(
                PendingScan(
                    state: next,
                    account: account,
                    previousRevision: started.revision ?? status.revision,
                    scan: scan,
                    generation: startGeneration,
                    schoologyAccount: schoologyAccount,
                    metadataUnchanged: metadataUnchanged
                ),
                userId: userId
            )

            do {
                let committed = try await api.scanCommit(scan: scan)
                guard committed.ok else { throw RequestError(code: "invalidResponse") }
                if let delay = committed.refreshDelay, delay > 0 && delay <= 5000 {
                    let delayUntil = Date().timeIntervalSince1970 * 1000 + delay
                    cooldown = max(cooldown ?? 0, delayUntil)
                }
            } catch let error as RequestError {
                preservePending = error.code == "networkUnavailable" || error.code == "invalidResponse"
                throw error
            }

            preservePending = true
            let active = try await activate(
                next,
                userId: userId,
                expectedGeneration: startGeneration,
                providerSchoologyAccount: schoologyAccount,
                scan: scan,
                metadataUnchanged: metadataUnchanged
            )
            return SnapshotSyncResult(state: active, cooldown: cooldown)
        } catch {
            if !preservePending {
                try? await repository.cancelPending(scan: scan, userId: userId)
                if !Task.isCancelled, (error as? RequestError)?.sessionRejected != true {
                    _ = try? await api.scanCancel(scan: scan)
                }
            }
            throw error
        }
    }

    public func activate(
        _ nextInput: SavedState,
        userId: String,
        expectedGeneration: Int,
        providerSchoologyAccount: String?,
        scan: String?,
        metadataUnchanged: Bool
    ) async throws -> SavedState {
        let saved = try await repository.mutateSnapshot(
            userId: userId, generation: expectedGeneration, clearVisibility: providerSchoologyAccount == nil
        ) { current in
            var next = nextInput

            if current.account == nextInput.account {
                let local = schoologyState(current, schoologyAccount: providerSchoologyAccount)
                var existingMap: [String: Course] = [:]
                for c in (local.archivedSchoology ?? []) + local.courses.filter(isSchoology) {
                    existingMap[c.id] = c
                }
                let incomingIDs = Set(nextInput.courses.filter(isSchoology).map(\.id))

                var archived: [Course] = []
                if let student = providerSchoologyAccount {
                    for c in existingMap.values where !incomingIDs.contains(c.id) {
                        if let uid = c.fields["user_id"], uid != student { continue }
                        var copy = c
                        copy.fields["user_id"] = student
                        archived.append(copy)
                    }
                }

                var scenarios = local.scenarios
                let remappedSchoology: [Course] = nextInput.courses.filter(isSchoology).map { c in
                    guard let old = existingMap[c.id] else { return c }
                    let aliases = aliasRemap(old, next: c)
                    var updated = c
                    updated.order = old.order
                    if aliases.isEmpty {
                        updated.removed = old.removed
                        return updated
                    }
                    func remapIDs(_ ids: [String]) -> [String] {
                        var seen = Set<String>()
                        return ids.compactMap { id in
                            let mapped = aliases[id] ?? id
                            return seen.insert(mapped).inserted ? mapped : nil
                        }
                    }
                    func remapScores(_ scores: [String: Double]) -> [String: Double] {
                        var result = scores
                        for (legacy, target) in aliases {
                            if let val = result.removeValue(forKey: legacy), result[target] == nil {
                                result[target] = val
                            }
                        }
                        return result
                    }
                    if var scenario = scenarios[c.id] {
                        scenario.scores = remapScores(scenario.scores)
                        if let pp = scenario.possiblePoints {
                            scenario.possiblePoints = remapScores(pp)
                        }
                        scenario.ignored = remapIDs(scenario.ignored)
                        scenarios[c.id] = scenario
                    }
                    updated.removed = remapIDs(old.removed)
                    return updated
                }

                next.archivedSchoology = archived.isEmpty ? nil : archived.sorted(by: courseOrder)
                next.courses = (remappedSchoology + local.courses.filter { !isSchoology($0) }).sorted(by: courseOrder)
                next.scenarios = scenarios
                next.portalFetches = local.portalFetches
                next.campusSelected = local.campusSelected
                next.primaryLms = local.primaryLms
                next.gpa = local.gpa
                next.carmenGpa = local.carmenGpa
                next.hiddenSchoology = local.hiddenSchoology
                next.schoologyVisibility = local.schoologyVisibility
            }

            return next
        }
        if let scan {
            try? await repository.cancelPending(scan: scan, userId: userId)
        }
        return saved
    }

    public func refreshPortal(
        userId: String,
        previous: SavedState,
        status: PortalStatus?,
        provider: PortalProvider,
        prefetched: ApiResult<PortalSnapshot>? = nil,
        expectedGeneration: Int? = nil
    ) async throws -> SavedState {
        guard let status, status.selected.allSatisfy({ !$0.isEmpty }) else { return previous }
        if !status.connected {
            if status.needsReconnect || previous.account == nil {
                return previous
            }
        }
        let gen: Int
        if case .ok(_, let g?) = prefetched {
            if let expectedGeneration, g != expectedGeneration { throw RepositoryError.accountChanged }
            gen = g
        } else if let expectedGeneration {
            gen = expectedGeneration
        } else {
            gen = try await repository.generation(userId: userId)
        }

        var courses: [SourceCourse] = []
        var providerAccount: String?
        var timestamp: Double?
        if status.connected {
            let snapshot: PortalSnapshot
            if let prefetched {
                snapshot = try resultValue(prefetched, provider: provider.rawValue)
            } else {
                snapshot = try await api.portalSnapshot(provider)
            }
            timestamp = snapshot.fetched ?? snapshot.courses.first?.fetched
            guard !snapshot.account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  timestamp?.isFinite == true,
                  snapshot.courses.allSatisfy({ course in
                      course.id.hasPrefix(provider.rawValue + ":" + snapshot.account + ":") &&
                      course.fields["provider"] == provider.rawValue &&
                      course.fields["provider_account"] == snapshot.account &&
                      course.fetched.isFinite && (snapshot.fetched == nil || course.fetched == snapshot.fetched)
                  }) else {
                throw RequestError(code: "invalidResponse", provider: provider.rawValue)
            }
            courses = snapshot.courses
            providerAccount = snapshot.account
        }

        guard let account = previous.account else {
            throw RepositoryError.accountChanged
        }

        let fetchedCourses = courses
        let resolvedProviderAccount = providerAccount
        let fetched = timestamp

        let updated = try await repository.update(
            userId: userId,
            account: account,
            expectedGeneration: gen
        ) { state in
            let providerTag = provider.rawValue
            let existingForProvider = state.courses.filter { $0.fields["provider"] == providerTag }
            let others = state.courses.filter { $0.fields["provider"] != providerTag }
            if let resolvedProviderAccount, let fetched {
                guard existingForProvider.allSatisfy({ $0.fields["provider_account"] == resolvedProviderAccount }) else {
                    throw RepositoryError.accountChanged
                }
                if let last = state.portalFetches?[providerTag], last.account == resolvedProviderAccount,
                   last.fetched > fetched { return }
                guard !existingForProvider.contains(where: { $0.fetched > fetched }) else { return }
                var stamps = state.portalFetches ?? [:]
                stamps[providerTag] = .init(account: resolvedProviderAccount, fetched: fetched)
                state.portalFetches = stamps
                var merged = reconcile(fetchedCourses, previous: existingForProvider)
                if provider == .campus {
                    let refreshed = Set(merged.map(\.id))
                    let selection = Set(status.selected)
                    merged += existingForProvider.filter { !refreshed.contains($0.id) && !campusSelected($0, selected: selection) }
                    state.campusSelected = status.selected
                }
                state.courses = (others + merged).sorted(by: courseOrder)
            } else {
                state.portalFetches?[providerTag] = nil
                if state.portalFetches?.isEmpty == true { state.portalFetches = nil }
                state.courses = others.sorted(by: courseOrder)
                let prefix = providerTag + ":"
                state.scenarios = state.scenarios.filter { !$0.key.hasPrefix(prefix) }
                if provider == .campus {
                    state.campusSelected = nil
                }
            }
        }
        return updated
    }
}
