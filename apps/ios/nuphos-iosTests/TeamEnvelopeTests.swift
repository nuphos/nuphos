import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

/// The vectors of `apps/desktop/electron/vault/envelope.test.ts` and the CLI's, for the team key
/// 0x55 x 32, so the phone reads what Desktop and the CLI sealed and they read what it seals.
enum TeamEnvelopeTests {
    private static let teamKey = Data(repeating: 0x55, count: 32)
    private static let at = TeamEnvelope.Place(teamId: "64b5f1c2e4b0a1d2c3e4f501", kind: "message", recordId: "m-1", field: "text")
    private static let text = "héllo, team 👋"

    nonisolated private static func key(_: Int) -> Data { teamKey }

    private static let cli = "e2e1.3.CBTrd6loKCS_Av2Nzn_gLjOapJjtZdl338f7J-zPBE9r2haB7X81doFC8PVt_v_Mlo2KQfI6J3tr3kRe0A"
    private static let desktop = "e2e1.3.Dj6z4ydH9jjLo9HZg_G5nWi0ywV0gytNx9ht5GK6bYkOVF4BMwz22rS0UAn-E9TfxmNKDwFaAsAQ1Gaxnw"
    // Sealed for the salt 0x44 x 16 and the nonce 0x66 x 12; Desktop's `openField` opens the same bytes.
    private static let fixed = "e2e1.3.RERERERERERERERERERERGZmZmZmZmZmZmZmZsRceb7lUnDr_qkgIf3Gh3BoA-fgVdxS_6usVOl0ooTtkw"

    @Test static func run() throws {
        try opensWhatDesktopAndTheCLISealed()
        try sealsTheBytesDesktopOpens()
        try roundTripsAndPassesLegacyTextThrough()
        refusesMovedChangedOrLaterValues()
        print("Team envelope passed")
    }

    private static func opensWhatDesktopAndTheCLISealed() throws {
        for value in [cli, desktop] {
            #expect(try TeamEnvelope.keyVersion(value) == 3)
            #expect(try TeamEnvelope.open(value, at: at, with: key) == text)
        }
    }

    private static func sealsTheBytesDesktopOpens() throws {
        let nonce = try AES.GCM.Nonce(data: Data(repeating: 0x66, count: 12))
        #expect(try TeamEnvelope.seal(text, version: 3, at: at, with: teamKey, salt: Data(repeating: 0x44, count: 16), nonce: nonce) == fixed)
    }

    private static func roundTripsAndPassesLegacyTextThrough() throws {
        let value = try TeamEnvelope.seal("hi", version: 1, at: at, with: teamKey)
        #expect(value.count == "e2e1.1.".count + ((2 + TeamEnvelope.overhead) * 4 + 2) / 3)
        #expect(try TeamEnvelope.open(value, at: at, with: key) == "hi")
        #expect(try TeamEnvelope.open("plain words", at: at, with: key) == "plain words")
    }

    private static func refusesMovedChangedOrLaterValues() {
        let value = try! TeamEnvelope.seal("hi", version: 1, at: at, with: teamKey)
        var moved = [at, at, at, at]
        moved[0].teamId = "64b5f1c2e4b0a1d2c3e4f502"
        moved[1].kind = "memory"
        moved[2].recordId = "m-2"
        moved[3].field = "title"
        for place in moved {
            #expect(throws: (any Error).self) { try TeamEnvelope.open(value, at: place, with: key) }
        }
        #expect(throws: (any Error).self) { try TeamEnvelope.open(value, at: at) { _ in Data(repeating: 0x66, count: 32) } }
        #expect(throws: (any Error).self) { try TeamEnvelope.open(String(value.dropLast(4)), at: at, with: key) }
        for bad in ["e2e2.1.AAAA", "e2e1.01.AAAA", "e2e1.1001.AAAA", "e2e1.1.AA=A", "e2e1.1.AAAA", "\(cli.dropLast())B"] {
            #expect(throws: (any Error).self, "\(bad)") { try TeamEnvelope.open(bad, at: at, with: key) }
        }
        var foo = at
        foo.kind = "foo"
        var pipe = at
        pipe.recordId = "a|b"
        #expect(throws: (any Error).self) { try TeamEnvelope.seal("hi", version: 0, at: at, with: teamKey) }
        #expect(throws: (any Error).self) { try TeamEnvelope.seal("hi", version: 1, at: foo, with: teamKey) }
        #expect(throws: (any Error).self) { try TeamEnvelope.seal("hi", version: 1, at: pipe, with: teamKey) }
    }
}
