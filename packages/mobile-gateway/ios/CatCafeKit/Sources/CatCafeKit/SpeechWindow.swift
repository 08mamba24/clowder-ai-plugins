import Foundation

/// One mono, 16 kHz PCM window. Interim hypotheses replace each other. Commit
/// at pauses, with a hard upper bound even when the speaker never takes a breath.
public struct SpeechWindow {
    public struct Packet {
        public var audio: Data
        public var committed: Bool
    }

    private var samples: [Int16] = []
    private var offered = 0
    public init() {}
    public mutating func append(_ buffer: [Int16]) { samples += buffer }

    public mutating func take(finishing: Bool) -> Packet? {
        guard !samples.isEmpty else { return nil }
        let maximum = 6 * 16_000
        let paused = samples.count > 32_000 && samples.suffix(3_200).allSatisfy { $0.magnitude < 500 }
        let seal = finishing || samples.count >= maximum || paused
        guard seal || samples.count - offered >= 9_600 else { return nil }
        var count = min(maximum, samples.count)
        if samples.count >= maximum {
            // Cut in the quietest 20 ms near the end, never drop the tail.
            count = stride(from: maximum - 8_000, through: maximum, by: 320)
                .min { energy($0) < energy($1) } ?? maximum
        }
        let audio = Self.wav(samples.prefix(count))
        if seal {
            samples.removeFirst(count)
            offered = 0
        } else {
            offered = count
        }
        return Packet(audio: audio, committed: seal)
    }

    private func energy(_ end: Int) -> Int {
        samples[(end - 320)..<end].reduce(0) { $0 + Int($1.magnitude) }
    }

    private static func wav(_ samples: ArraySlice<Int16>) -> Data {
        var bytes = Data("RIFF".utf8)
        func put<T: FixedWidthInteger>(_ value: T) {
            withUnsafeBytes(of: value.littleEndian) { bytes.append(contentsOf: $0) }
        }
        let size = UInt32(samples.count * 2)
        put(size + 36)
        bytes += Data("WAVEfmt ".utf8)
        put(UInt32(16))
        put(UInt16(1))
        put(UInt16(1))
        put(UInt32(16_000))
        put(UInt32(32_000))
        put(UInt16(2))
        put(UInt16(16))
        bytes += Data("data".utf8)
        put(size)
        samples.withUnsafeBytes { bytes.append(contentsOf: $0) }
        return bytes
    }
}
