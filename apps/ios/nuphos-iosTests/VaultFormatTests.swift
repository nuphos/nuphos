import CryptoKit
import Foundation
import Testing
@testable import nuphos_ios

/// The vectors of `apps/desktop/electron/vault/crypto.test.ts`, made by the CLI for the private key
/// 0x11 x 32 and the item key 0x22 x 32, so the phone keeps reading what Desktop and the CLI wrote.
enum VaultFormatTests {
    private static let privateKey = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x11, count: 32))
    private static let wrapped = "DLhrFkE1hgChQy3jTc0W87HZBTGOjG0c/oUm4cAgBlvHWhJ3SaCq9zIcBSUFkR0fMWfD84axVHZj+0jveXqArLuWR5oTnwXsJd+rUT5M3Zo="
    private static let sealed = "62kjfgR0VtLvMfSScbFoakfj5xH1qgtso2+Ads8wl1bbsnejc3W1"

    @Test static func run() throws {
        try opensWhatTheCLIWrappedAndSealed()
        try roundTripsThroughAWrappedKey()
        refusesAnotherNameOrDevice()
        limitsNames()
        print("Vault format passed")
    }

    private static func opensWhatTheCLIWrappedAndSealed() throws {
        let publicKey = privateKey.publicKey.rawRepresentation
        #expect(publicKey.base64EncodedString() == "e06Qm75//kTEZaIgA31gjuNYl9Me+XLwf3SJLLD3PxM=")
        #expect(VaultFormat.fingerprint(publicKey) == "D19B-F3F0-8278-2C87-B783")
        let itemKey = try VaultFormat.unwrap(wrapped, name: "github-token", with: privateKey)
        #expect(itemKey == Data(repeating: 0x22, count: 32))
        #expect(String(decoding: try VaultFormat.open(sealed, name: "github-token", with: itemKey), as: UTF8.self) == "ghp_example")
    }

    private static func roundTripsThroughAWrappedKey() throws {
        let device = Curve25519.KeyAgreement.PrivateKey()
        let itemKey = Data(repeating: 7, count: 32)
        let wrapped = try VaultFormat.wrap(itemKey, name: "github-token", to: device.publicKey.rawRepresentation)
        #expect(Data(base64Encoded: wrapped)?.count == 32 + 32 + 16)
        #expect(try VaultFormat.unwrap(wrapped, name: "github-token", with: device) == itemKey)
        let sealed = try VaultFormat.seal(Data("v".utf8), name: "github-token", with: itemKey)
        #expect(try VaultFormat.open(sealed, name: "github-token", with: itemKey) == Data("v".utf8))
    }

    private static func refusesAnotherNameOrDevice() {
        let device = Curve25519.KeyAgreement.PrivateKey()
        let itemKey = Data(repeating: 7, count: 32)
        let wrapped = try! VaultFormat.wrap(itemKey, name: "a", to: device.publicKey.rawRepresentation)
        #expect(throws: (any Error).self) { try VaultFormat.unwrap(wrapped, name: "b", with: device) }
        #expect(throws: (any Error).self) { try VaultFormat.unwrap(wrapped, name: "a", with: Curve25519.KeyAgreement.PrivateKey()) }
        let sealed = try! VaultFormat.seal(Data("v".utf8), name: "a", with: itemKey)
        #expect(throws: (any Error).self) { try VaultFormat.open(sealed, name: "b", with: itemKey) }
    }

    private static func limitsNames() {
        #expect(VaultFormat.validName("github.token-2"))
        for bad in ["", ".", "..", "-x", "a/b", "a b", String(repeating: "a", count: 129)] {
            #expect(!VaultFormat.validName(bad), "\(bad)")
        }
    }
}
