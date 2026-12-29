import Foundation

public func schoologyHidden<C: CourseLike>(_ c: C, keys: [String] = []) -> Bool {
    isSchoology(c) && keys.contains(physicalKey(c))
}

public func campusSelected<C: CourseLike>(_ c: C, selected: Set<String>? = nil) -> Bool {
    guard let selected else { return true }
    let prefix = "campus:" + (c.fields["provider_account"] ?? "undefined") + ":"
    let key = physicalKey(c)
    return key.hasPrefix(prefix) && selected.contains(String(key.dropFirst(prefix.count)))
}

public func workspaceCourses(_ state: SavedState) -> [Course] {
    if state.primaryLms == .carmen { return state.courses.filter { $0.fields["provider"] == "carmen" } }
    let selected = state.campusSelected.map(Set.init)
    let hidden = state.hiddenSchoology ?? []
    let active = state.courses.filter {
        $0.fields["provider"] != "carmen"
            && ($0.fields["provider"] != "campus" || campusSelected($0, selected: selected))
            && !schoologyHidden($0, keys: hidden)
    }
    guard let archived = state.archivedSchoology, !archived.isEmpty else { return active }
    let ids = Set(active.map(\.id))
    return active + archived.filter { !ids.contains($0.id) && !schoologyHidden($0, keys: hidden) }
}

public func parseVisibility(_ value: JSONValue) throws -> SchoologyVisibility {
    let row = try jsonObject(value)
    guard let account = row["account"]?.stringValue, !account.isEmpty, let scope = row["scope"]?.stringValue,
        !scope.isEmpty, row["revision"]?.doubleValue != nil, let array = row["hidden"]?.arrayValue,
        array.count <= 512
    else { throw ProviderError("malformed") }
    let revision = try safeCount(row["revision"])
    let hidden = array.compactMap(\.stringValue)
    guard Set(hidden).count == array.count, hidden.allSatisfy({ $0.wholeMatch(of: /[a-zA-Z0-9_-]{1,100}/) != nil })
    else { throw ProviderError("malformed") }
    return SchoologyVisibility(account: account, scope: scope, revision: revision, hidden: hidden)
}

public func withVisibility(_ state: SavedState, remote: SchoologyVisibility) -> SavedState {
    if let old = state.schoologyVisibility, old.scope == remote.scope,
        old.revision > remote.revision
            || (old.revision == remote.revision && (state.hiddenSchoology ?? []) == remote.hidden)
    {
        return state
    }
    var result = state
    result.hiddenSchoology = remote.hidden
    result.schoologyVisibility = SchoologyVisibilityMeta(
        account: remote.account, scope: remote.scope, revision: remote.revision)
    return result
}
