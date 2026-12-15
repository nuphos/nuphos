import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

enum TeamKeyTests {
    private static let team = "64b5f1c2e4b0a1d2c3e4f501"

    @Test static func run() throws {
        try opensATeamKeyDesktopWrapped()
        try aDeviceOpensEveryVersionOnlyOnceApproved()
        print("Team key passed")
    }

    /// Made by Desktop's `wrapTeamKey` for the private key 0x11 x 32, version 2 and the team key
    /// 0x77 x 32; the CLI and Android open it too.
    private static func opensATeamKeyDesktopWrapped() throws {
        let own = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x11, count: 32))
        let wrapped = "7kvGc4w8myyYAnknak8z7jQscA8GeHBTif1Nh+pd023gLY5nw0pVplgHxMo6NSo3JCDJqCc9tRktb+XEoqzAJZFIFFXfXGVJqPOc8HXgrZg="
        #expect(try TeamKey.unwrap(wrapped, teamId: team, version: 2, with: own) == Data(repeating: 0x77, count: 32))
        #expect(throws: (any Error).self) { try TeamKey.unwrap(wrapped, teamId: team, version: 1, with: own) }
        #expect(throws: (any Error).self) { try TeamKey.unwrap(wrapped, teamId: "64b5f1c2e4b0a1d2c3e4f502", version: 2, with: own) }
        #expect(!VaultFormat.validName(TeamKey.bound(team, 2)))
    }

    private static func aDeviceOpensEveryVersionOnlyOnceApproved() throws {
        let device = Curve25519.KeyAgreement.PrivateKey()
        let versions = try (1...2).map { v in
            TeamKey.Version(version: v, wraps: [
                "r1": try TeamKey.wrap(Data(repeating: UInt8(v), count: 32), teamId: team, version: v, to: device.publicKey.rawRepresentation),
            ])
        }
        let recipients = [
            TeamKey.Recipient(id: "r1", deviceId: "d1", approved: true),
            TeamKey.Recipient(id: "r2", deviceId: "d2", approved: false),
        ]
        let keys = try TeamKey.open(teamId: team, deviceId: "d1", recipients: recipients, versions: versions, with: device)
        #expect(keys == [1: Data(repeating: 1, count: 32), 2: Data(repeating: 2, count: 32)])
        for other in ["d2", "d3"] {
            #expect(throws: (any Error).self) {
                try TeamKey.open(teamId: team, deviceId: other, recipients: recipients, versions: versions, with: device)
            }
        }
        #expect(throws: (any Error).self) {
            try TeamKey.open(teamId: "64b5f1c2e4b0a1d2c3e4f502", deviceId: "d1", recipients: recipients, versions: versions, with: device)
        }
    }
}
