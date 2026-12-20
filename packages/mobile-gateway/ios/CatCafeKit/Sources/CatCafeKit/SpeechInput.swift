import Foundation

/// Whether the paired Mac's speech recognizer can take dictation now.
public struct SpeechInputStatus: Decodable, Sendable, Equatable {
    public var installed, ready, starting: Bool

    public init(installed: Bool, ready: Bool, starting: Bool) {
        self.installed = installed
        self.ready = ready
        self.starting = starting
    }
}

extension GatewayClient {
    public func speechInputStatus() async throws -> SpeechInputStatus {
        let (data, _) = try await perform("GET", path: ["v1", "speech", "input"], timeout: 10)
        return try decode(SpeechInputStatus.self, data)
    }

    /// Turns the recognizer on with the same switch as the desktop Settings page. The Mac may still be
    /// loading the model when this returns or times out; read `speechInputStatus()` until it is ready.
    public func startSpeechInput() async throws {
        struct Reply: Decodable { var ok: Bool }
        let (data, _) = try await perform("POST", path: ["v1", "speech", "input", "start"], body: Data("{}".utf8), timeout: 45)
        guard try decode(Reply.self, data).ok else { throw GatewayError.decoding("Cannot start speech recognition") }
    }

    /// One 16 kHz mono WAV window. The text only returns here; nothing is sent to a conversation.
    public func transcribe(_ audio: Data) async throws -> String {
        struct Transcript: Decodable { var text: String }
        let body = try encoder.encode(["audio": audio])
        let (data, _) = try await perform("POST", path: ["v1", "speech", "input", "transcribe"], body: body, timeout: 12)
        return try decode(Transcript.self, data).text
    }
}
