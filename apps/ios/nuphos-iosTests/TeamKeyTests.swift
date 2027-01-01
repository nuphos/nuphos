import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

enum TeamKeyTests {
    private static let team = "64b5f1c2e4b0a1d2c3e4f501"

    @MainActor @Test static func run() throws {
        try opensATeamKeyDesktopWrapped()
        try aDeviceOpensEveryVersionOnlyOnceApproved()
        try theProofsAreTheSameOnEveryClient()
        try aDevicesCodeIsReadBackHoweverItIsTyped()
        try aDeviceAcceptsWhatContinuesOrAnswersItsCode()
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

    private static func keys(_ bytes: UInt8...) -> [Int: Data] {
        Dictionary(uniqueKeysWithValues: bytes.enumerated().map { ($0 + 1, Data(repeating: $1, count: 32)) })
    }

    /// The values every client computes alike: Desktop, Android and the CLI check the same ones.
    private static func theProofsAreTheSameOnEveryClient() throws {
        let team = "64b000000000000000000001"
        let device = Data(repeating: 0xd0, count: 32), secret = Data([1, 2, 3, 4, 5])
        #expect(try TeamKeyProof.link(keys(1, 2, 3), teamId: team) == "54dh4apB7qqAxL5J8arKZbwfZmgWqYshHo0xo/ijZ74=")
        #expect(try TeamKeyProof.link(keys(1), teamId: team) == "dpgI1NAi6a+8b9EXma4p9qi9Xggm9XvIIOVr0Y1c3IA=")
        #expect(try TeamKeyProof.holder(keys(1, 2, 3), teamId: team, publicKey: device) == "+d138FV5cm1gd8M4OYoFirDKVH5Ujj0hlG9Es36rmO4=")
        #expect(try TeamKeyProof.confirm(keys(1, 2, 3), teamId: team, publicKey: device, secret: secret)
            == "cZx4lyQ2SRdIddNlw8hzZlReYNAlT+QC7tAEGA6nW1Y=")
        for short in [[:], [2: Data(repeating: 2, count: 32)], [1: Data(repeating: 1, count: 31)]] {
            #expect(throws: TeamKey.NotHeld.self) { try TeamKeyProof.link(short, teamId: team) }
        }
    }

    private static func aDevicesCodeIsReadBackHoweverItIsTyped() throws {
        let device = Data(repeating: 0xd0, count: 32), secret = Data([1, 2, 3, 4, 5])
        #expect(TeamKey.code(publicKey: device, secret: secret) == "2PRD-4PP1-9E5J-638F-0410-6105")
        for typed in ["2PRD-4PP1-9E5J-638F-0410-6105", " 2prd4ppl 9e5j638f\nO4iO 6lo5 "] {
            let bytes = try #require(TeamKey.codeBytes(typed))
            #expect(TeamKey.secret(in: bytes, for: device) == secret)
            #expect(TeamKey.secret(in: bytes, for: Data(repeating: 0xd1, count: 32)) == nil)
        }
        for typed in ["", "2PRD-4PP1-9E5J-638F-0410-610", "2PRD-4PP1-9E5J-638F-0410-61055", "2PRD-4PP1-9E5J-638F-0410-610U"] {
            #expect(TeamKey.codeBytes(typed) == nil)
        }
    }

    @MainActor private static func aDeviceAcceptsWhatContinuesOrAnswersItsCode() throws {
        var stored: String?
        let memory = TeamKeyMemory(read: { stored }, write: { stored = $0 })
        let device = Data(repeating: 0xd0, count: 32)
        func accept(_ held: [Int: Data], link: String? = nil, confirm: TeamKeyProof.Confirm? = nil) throws {
            let link = try link ?? TeamKeyProof.link(held, teamId: team)
            try memory.accept(held, teamId: team, publicKey: device, link: link, confirm: confirm)
        }
        func answer(_ held: [Int: Data], _ secret: Data, _ publicKey: Data? = nil) throws -> TeamKeyProof.Confirm {
            .init(version: held.count, proof: try TeamKeyProof.confirm(held, teamId: team, publicKey: publicKey ?? device, secret: secret))
        }

        // Nothing is taken without an answer, and a wrong one uses the code up.
        let first = try memory.secret(team)
        #expect(try memory.secret(team) == first)
        #expect(throws: TeamKey.NotHeld.self) { try accept(keys(1, 2)) }
        #expect(try memory.team(team).secret == first)
        #expect(throws: TeamKey.NotHeld.self) { try accept(keys(1, 2), confirm: answer(keys(1, 2), first, Data(repeating: 1, count: 32))) }
        #expect(try memory.team(team) == TeamKeyMemory.Team())
        #expect(throws: TeamKey.NotHeld.self) { try accept(keys(1, 2), confirm: answer(keys(1, 2), first)) }

        // The link has to be the one of these versions.
        let late = try memory.secret(team)
        #expect(throws: TeamKey.NotHeld.self) {
            try accept(keys(1, 2, 3), link: TeamKeyProof.link(keys(1, 2), teamId: team), confirm: answer(keys(1, 2), late))
        }

        // The answer to the code shown now counts, also after a later version, but only with the versions it ties.
        let second = try memory.secret(team)
        #expect(second != first && second.count == 5)
        let confirm = try answer(keys(1, 2), second)
        try accept(keys(1, 2, 3), confirm: confirm)
        #expect(try memory.team(team) == .init(accepted: TeamKeyProof.accepted(keys(1, 2, 3))))

        // From then on a later version needs no answer.
        try accept(keys(1, 2, 3, 4))
        #expect(try memory.team(team).accepted?.version == 4)
        for other in [keys(1, 2, 3), keys(1, 2, 3, 9), keys(1, 2, 3, 9, 5)] {
            #expect(throws: TeamKey.NotHeld.self) { try accept(other, confirm: confirm) }
        }
        #expect(throws: TeamKey.NotHeld.self) { try accept(keys(1, 2, 3, 4, 5), link: TeamKeyProof.link(keys(9, 2, 3, 4, 5), teamId: team)) }
        #expect(throws: TeamKey.NotHeld.self) {
            try memory.accept(keys(1, 2, 3, 4), teamId: team, publicKey: device, link: nil, confirm: nil)
        }
        #expect(try memory.team(team).accepted?.version == 4)
        #expect(try memory.team("another team") == TeamKeyMemory.Team())
    }
}
