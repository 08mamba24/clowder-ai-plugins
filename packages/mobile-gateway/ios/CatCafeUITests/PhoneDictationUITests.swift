import XCTest

/// Phone dictation through the Mac recognizer (F124 1372): when the recognizer is off the composer says
/// so and offers the Settings switch; turned on, the words appear in the draft while dictating, sending
/// is held until the owner stops, and the final text stays an editable draft — nothing is sent.
/// `CATCAFE_TEST_PCM=1` feeds a fixed sample instead of the simulator microphone.
final class PhoneDictationUITests: XCTestCase {
    private var app: XCUIApplication!
    private var mock: MockGateway!
    private var screenshotDir: String?

    func testDictationOffersTheMacSwitchAndLeavesAnEditableDraft() throws {
        let env = ProcessInfo.processInfo.environment
        guard let link = env["CATCAFE_PAIR_LINK"], !link.isEmpty else {
            throw XCTSkip("Start DevMock/mock_gateway.py and pass TEST_RUNNER_CATCAFE_PAIR_LINK.")
        }
        screenshotDir = env["CATCAFE_SCREENSHOT_DIR"]
        continueAfterFailure = false
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/speech-input", body: ["ready": false])
        app = XCUIApplication()
        app.launchEnvironment["CATCAFE_TEST_PCM"] = "1"
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 5) { pair(with: link) }
        must(element("star-thread_demo_main"), 20, tag: "home")
        element("star-thread_demo_main").tap()

        let mic = app.buttons["macDictation"]
        must(mic, 10, tag: "mic")
        let seq = mock.lastSeq()
        mic.tap()
        must(app.buttons["enableSpeechService"], 10, tag: "enable")
        XCTAssertTrue(app.staticTexts["家里的语音识别没开"].exists)
        shot("dictation-01-off")

        app.buttons["enableSpeechService"].tap()
        let field = element("composerField")
        let preview = NSPredicate(format: "value CONTAINS %@", "Review the reading plan")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: preview, object: field)], timeout: 10), .completed)
        XCTAssertFalse(app.buttons["composerSend"].isEnabled, "sending waits until dictation stops")
        shot("dictation-02-preview")

        mic.tap()
        let editable = NSPredicate(format: "enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: editable, object: field)], timeout: 8), .completed)
        // Stopping hands the draft back with the keyboard up and the caret after the dictated words:
        // the owner keeps typing without tapping the field first.
        must(app.keyboards.firstMatch, 5, tag: "keyboard")
        field.typeText(" when ready")
        XCTAssertTrue((field.value as? String)?.contains("Review the reading plan when ready") == true)
        shot("dictation-03-edit")

        let posts = mock.requests(since: seq).filter { $0.method == "POST" }
        XCTAssertFalse(posts.contains { $0.path.hasSuffix("/messages") }, "dictation never sends a message")
        XCTAssertEqual(posts.filter { $0.path.hasSuffix("/speech/input/start") }.count, 1)
        XCTAssertTrue(posts.contains { $0.path.hasSuffix("/speech/input/transcribe") })
    }

    private func pair(with link: String) {
        if let url = URL(string: link) {
            app.open(url)
            let connect = app.buttons["pairConnect"]
            let deadline = Date().addingTimeInterval(6)
            while Date() < deadline {
                if element("star-thread_demo_main").exists { return }
                if connect.exists && connect.isEnabled {
                    connect.tap()
                    return
                }
                usleep(200_000)
            }
            if element("star-thread_demo_main").exists { return }
        }
        let field = element("pairLinkField")
        must(field, 5, tag: "pairLinkField")
        field.tap()
        field.typeText(link)
        let connect = app.buttons["pairConnect"]
        must(connect, 5, tag: "pairConnect")
        connect.tap()
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
    }

    private func must(_ el: XCUIElement, _ timeout: TimeInterval, tag: String? = nil, file: StaticString = #filePath, line: UInt = #line) {
        if !el.waitForExistence(timeout: timeout) {
            shot("fail-missing-\(tag ?? el.identifier)")
            XCTFail("missing element: \(el)", file: file, line: line)
        }
    }

    private func shot(_ name: String) {
        guard let dir = screenshotDir, !dir.isEmpty else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url)
    }
}
