import XCTest
@testable import GradeCore

final class ScaffoldTests: XCTestCase {
    func testCheckEmailAndAdminSummaryDecoding() throws {
        let setupData = Data(#"{"ok":true,"email":"friend@example.com","step":"setPassword","mode":"setup"}"#.utf8)
        let setup = try JSONDecoder().decode(CheckEmailResponse.self, from: setupData)
        XCTAssertEqual(setup, CheckEmailResponse(email: "friend@example.com", step: .setPassword, mode: .setup))

        let passwordData = Data(#"{"ok":true,"email":"friend@example.com","step":"password"}"#.utf8)
        let password = try JSONDecoder().decode(CheckEmailResponse.self, from: passwordData)
        XCTAssertEqual(password, CheckEmailResponse(email: "friend@example.com", step: .password, mode: nil))

        let summaryData = Data(#"{"id":"u_1","email":"friend@example.com","role":"member","approved":true,"features":{"schoology":true,"campus":true,"carmen":false,"dublinGpa":true,"osuGpa":false,"admin":false},"createdAt":1000,"hasPassword":true,"providers":{"schoology":false,"campus":false,"carmen":false}}"#.utf8)
        let summary = try JSONDecoder().decode(AdminUserSummary.self, from: summaryData)
        XCTAssertEqual(summary.hasPassword, true)
        XCTAssertNil(summary.passwordResetAllowed)
    }

    func testNormalizeAndScoreInput() {
        XCTAssertEqual(normalize("AP Chemistry — Honors!"), "ap chemistry honors")
        XCTAssertEqual(scoreInput("94,5"), 94.5)
        XCTAssertEqual(scoreInput("−12.25"), -12.25)
        XCTAssertNil(scoreInput("abc"))
    }
}
