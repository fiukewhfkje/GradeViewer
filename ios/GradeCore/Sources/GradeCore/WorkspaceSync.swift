import Foundation

public func stripForSync(_ state: SavedState) -> SavedState {
    var copy = state
    copy.metadata = nil
    return copy
}

private struct HistoryKey: Hashable {
    let date: Double
    let percentBits: UInt64?
    let letter: String?
}

private func mergeHistory(_ local: [GradeObservation], _ remote: [GradeObservation]) -> [GradeObservation] {
    var indices: [HistoryKey: Int] = [:]
    var result: [GradeObservation] = []
    for obs in local + remote {
        let normalizedPercent = obs.grade.percent.flatMap { $0.isFinite ? ($0 == 0 ? 0.0 : $0) : nil }
        let key = HistoryKey(
            date: obs.date,
            percentBits: normalizedPercent?.bitPattern,
            letter: normalizedPercent == nil ? obs.grade.letter : nil
        )
        if let idx = indices[key] {
            if result[idx].grade.letter == nil && obs.grade.letter != nil {
                result[idx].grade.letter = obs.grade.letter
            }
        } else {
            indices[key] = result.count
            result.append(obs)
        }
    }
    return result.sorted { a, b in
        if a.date != b.date { return a.date < b.date }
        return a.id < b.id
    }
}

private func preservingTitles(fresher: [Assignment], older: [Assignment], schoology: Bool) -> [Assignment] {
    var olderByID: [String: Assignment] = [:]
    var olderByMatch: [String: Assignment] = [:]
    for item in older where hasTitle(item) {
        olderByID[item.id] = item
        if schoology, let key = item.fields["matched_item"], !key.isEmpty {
            olderByMatch[key] = item
        }
    }
    return fresher.map { row in
        guard !hasTitle(row) else { return row }
        if let prior = olderByID[row.id] {
            var updated = row
            updated.title = prior.title
            return updated
        }
        if schoology, let key = row.fields["matched_item"], !key.isEmpty, let prior = olderByMatch[key] {
            var updated = row
            updated.title = prior.title
            return updated
        }
        return row
    }
}

private func mergeCourse(_ local: Course, _ remote: Course) -> Course {
    let remoteIsFresher = remote.fetched > local.fetched
    var merged = remoteIsFresher ? remote : local
    let older = remoteIsFresher ? local : remote
    merged.assignments = preservingTitles(
        fresher: merged.assignments,
        older: older.assignments,
        schoology: isSchoology(merged)
    )
    merged.history = mergeHistory(local.history, remote.history)
    var seenRemoved = Set<String>()
    var removed: [String] = []
    for id in merged.removed + older.removed where seenRemoved.insert(id).inserted {
        removed.append(id)
    }
    merged.removed = removed
    return merged
}

private func mergeCourseLists(_ local: [Course], _ remote: [Course]) -> [Course] {
    var byID: [String: Course] = [:]
    for course in local {
        byID[course.id] = byID[course.id].map { mergeCourse($0, course) } ?? course
    }
    for course in remote {
        byID[course.id] = byID[course.id].map { mergeCourse($0, course) } ?? course
    }
    return byID.values.sorted(by: courseOrder)
}

public func mergeSyncedState(
    local: SavedState,
    remote: SavedState,
    preferRemoteEdits: Bool
) -> SavedState {
    if !hasSavedGrades(local) {
        var next = remote
        let sameAccount = local.account == remote.account
        if sameAccount || local.account == nil || remote.account == nil {
            if let metadata = local.metadata { next.metadata = metadata }
        }
        if sameAccount {
            if let visibility = local.schoologyVisibility {
                next.schoologyVisibility = visibility
                next.hiddenSchoology = local.hiddenSchoology
            }
            if let selected = local.campusSelected {
                next.campusSelected = selected
            }
        }
        if next.account == nil { next.account = local.account }
        if !preferRemoteEdits {
            next.scenarios = local.scenarios.isEmpty ? remote.scenarios : local.scenarios
            next.gpa = local.gpa ?? remote.gpa
            next.carmenGpa = local.carmenGpa ?? remote.carmenGpa
            next.primaryLms = local.primaryLms ?? remote.primaryLms
        }
        return next
    }

    let mergedCourses = mergeCourseLists(local.courses, remote.courses)
    let activeIDs = Set(mergedCourses.map(\.id))
    let rawArchived = mergeCourseLists(local.archivedSchoology ?? [], remote.archivedSchoology ?? [])
    let mergedArchived = rawArchived.filter { !activeIDs.contains($0.id) }

    var merged = local
    merged.schema = 1
    merged.account = local.account ?? remote.account
    merged.courses = mergedCourses
    merged.archivedSchoology = mergedArchived.isEmpty ? nil : mergedArchived

    if local.campusSelected == nil, let remoteSelected = remote.campusSelected {
        merged.campusSelected = remoteSelected
    }
    if local.schoologyVisibility == nil, let remoteVisibility = remote.schoologyVisibility {
        merged.schoologyVisibility = remoteVisibility
        merged.hiddenSchoology = remote.hiddenSchoology
    }
    if local.portalFetches != nil || remote.portalFetches != nil {
        var fetches = local.portalFetches ?? [:]
        for (key, entry) in remote.portalFetches ?? [:] {
            if let existing = fetches[key], existing.fetched >= entry.fetched { continue }
            fetches[key] = entry
        }
        merged.portalFetches = fetches.isEmpty ? nil : fetches
    }

    let primary = preferRemoteEdits ? remote : local
    let fallback = preferRemoteEdits ? local : remote
    merged.scenarios = primary.scenarios.isEmpty && !hasSavedGrades(primary)
        ? fallback.scenarios
        : primary.scenarios
    merged.gpa = primary.gpa ?? fallback.gpa
    merged.carmenGpa = primary.carmenGpa ?? fallback.carmenGpa
    merged.primaryLms = primary.primaryLms ?? fallback.primaryLms
    return merged
}
