import XCTest
@testable import GradeCore

final class ScaffoldTests: XCTestCase {
    func testInviteTokenExtraction() {
        let token = String(repeating: "a", count: 32)
        XCTAssertEqual(extractInviteToken(from: "https://gradeviewer-hosted.fiukewhfkje.workers.dev/#invite=\(token)"), token)
        XCTAssertEqual(extractInviteToken(from: "gradeviewer://invite?token=\(token)"), token)
        XCTAssertEqual(extractInviteToken(from: token), token)
        XCTAssertNil(extractInviteToken(from: "short"))
    }

    func testNormalizeAndScoreInput() {
        XCTAssertEqual(normalize("AP Chemistry — Honors!"), "ap chemistry honors")
        XCTAssertEqual(scoreInput("94,5"), 94.5)
        XCTAssertEqual(scoreInput("−12.25"), -12.25)
        XCTAssertNil(scoreInput("abc"))
    }
}
