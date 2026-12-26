#if os(iOS) && !targetEnvironment(macCatalyst)
import Foundation
import Testing
@testable import nuphos_ios

struct AppStoreUpdateTests {
    @Test func onlyOffersANewerInstallableVersionOfThisApp() {
        let listing = AppStoreUpdate.Listing(trackId: 6812533633, version: "0.10.0", minimumOsVersion: "18.0.0")
        #expect(listing.offer(installed: "0.9.9", system: "18.0", lastOffered: "0.9.9"))
        #expect(!listing.offer(installed: "0.10.0", system: "18.0", lastOffered: ""))
        #expect(!listing.offer(installed: "0.11.0", system: "18.0", lastOffered: ""))
        #expect(!listing.offer(installed: "0.9.9", system: "17.6", lastOffered: ""))
        #expect(!listing.offer(installed: "0.9.9", system: "18.0", lastOffered: "0.10.0"))
        let other = AppStoreUpdate.Listing(trackId: 1, version: "1.0.0", minimumOsVersion: "18.0")
        #expect(!other.offer(installed: "0.9.9", system: "18.0", lastOffered: ""))
        #expect(AppStoreUpdate.productURL.absoluteString == "https://apps.apple.com/app/id6812533633")
    }
}
#endif
