#if os(iOS) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
import StoreKit
import SwiftUI

/// Look up the public product page, never a beta build or a GitHub release.
enum AppStoreUpdate {
    static let productID = 6812533633
    static let productURL = URL(string: "https://apps.apple.com/app/id\(productID)")!

    struct Listing: Decodable, Identifiable {
        var id: String { version }
        let trackId: Int
        let version: String
        let minimumOsVersion: String

        func offer(installed: String, system: String, lastOffered: String) -> Bool {
            guard trackId == productID, version != lastOffered,
                  ComputerUpdate.newer(version, than: installed),
                  minimumOsVersion.wholeMatch(of: #/[0-9]+(\.[0-9]+){0,2}/#) != nil else { return false }
            // The store can report 18.0.0 on a device that reports 18.0.
            return !ComputerUpdate.newer(Self.padded(minimumOsVersion), than: Self.padded(system))
        }

        private static func padded(_ version: String) -> String {
            (version.components(separatedBy: ".") + ["0", "0"]).prefix(3).joined(separator: ".")
        }
    }

    private struct Response: Decodable { let results: [Listing] }

    static func lookup() async -> Listing? {
        // StoreKit uses a three-letter country code. Apple lookup takes two letters.
        guard Bundle.main.bundleIdentifier == "ai.nuphos.ios",
              let storefront = await Storefront.current,
              let country = Locale(identifier: "en_\(storefront.countryCode)").region?.identifier,
              country.count == 2,
              let url = URL(string: "https://itunes.apple.com/lookup?id=\(productID)&country=\(country)") else { return nil }
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        guard let (data, response) = try? await session.data(for: URLRequest(url: url, timeoutInterval: 4)),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(Response.self, from: data).results.first
    }
}

/// Only a launch to an idle Home may offer an update. Navigating away during
/// the lookup cancels the offer, including when a notification opens a chat.
struct AppUpdatePrompt: ViewModifier {
    let atHome: Bool
    @Environment(\.scenePhase) private var phase
    @AppStorage("appUpdate.lastOffered") private var lastOffered = ""
    @AppStorage("appUpdate.lastCheck") private var lastCheck = 0.0
    @State private var checked = false
    @State private var offer: AppStoreUpdate.Listing?

    private var eligible: Bool {
        let push = PushNotifications.shared
        return atHome && push.pendingTarget == nil && push.pendingPlan == nil && push.pendingBoard == nil
            && push.pendingComputers == nil
            && !push.pendingConversations
    }

    func body(content: Content) -> some View {
        content
            .task(id: phase == .active && eligible) {
                guard !checked, phase == .active, eligible else { return }
                checked = true
                guard let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return }
                let listing: AppStoreUpdate.Listing?
                #if DEBUG
                guard CommandLine.arguments.contains("-preview-home"),
                      let preview = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_UPDATE"] else { return }
                listing = try? JSONDecoder().decode(AppStoreUpdate.Listing.self, from: Data(preview.utf8))
                #else
                let elapsed = Date.now.timeIntervalSince1970 - lastCheck
                guard elapsed < 0 || elapsed >= 86_400 else { return }
                listing = await AppStoreUpdate.lookup()
                #endif
                guard let listing, !Task.isCancelled else { return }
                #if !DEBUG
                lastCheck = Date.now.timeIntervalSince1970
                #endif
                if listing.offer(installed: installed, system: UIDevice.current.systemVersion, lastOffered: lastOffered) {
                    offer = listing
                }
            }
            .onChange(of: eligible, initial: true) { _, allowed in
                if !allowed { checked = true; offer = nil }
            }
            .fullScreenCover(item: $offer) { listing in
                AppUpdateScreen()
                    #if DEBUG
                    .environment(\.openURL, OpenURLAction { url in
                        PreviewIsolation.refuses(url) ? .discarded : .systemAction
                    })
                    #endif
                    .onAppear { lastOffered = listing.version }
            }
    }
}

private struct AppUpdateScreen: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GeometryReader { area in
            ScrollView {
                VStack(spacing: 0) {
                    Text("Update Nuphos")
                        .font(.title.weight(.medium))
                        .foregroundStyle(Theme.heading)
                        .accessibilityAddTraits(.isHeader)
                    Text("A new version is available. Update now or keep using this version.")
                        .font(.body)
                        .foregroundStyle(Theme.body)
                        .padding(.top, 12)
                    Spacer(minLength: 28)
                    Image("NuphosMark")
                        .resizable().scaledToFit()
                        .frame(width: min(148, area.size.width * 0.38, area.size.height * 0.24))
                        .accessibilityHidden(true)
                    Spacer(minLength: 32)
                    actions
                }
                .multilineTextAlignment(.center)
                .padding(.top, min(120, area.size.height * 0.12))
                .padding(.bottom, 16)
                .padding(.horizontal, 24)
                .frame(maxWidth: 520, minHeight: area.size.height)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Theme.surface.ignoresSafeArea())
        .accessibilityAction(.escape) { dismiss() }
    }

    private var actions: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Button { dismiss() } label: {
                Text("Not now")
                    .foregroundStyle(Theme.heading)
                    .padding(.horizontal, 18)
                    .frame(maxWidth: stacked ? .infinity : nil, minHeight: 50)
                    .glass(interactive: true, in: Capsule())
            }
            .accessibilityIdentifier("appUpdate.later")
            Button {
                openURL(AppStoreUpdate.productURL)
                dismiss()
            } label: {
                Text("Update")
                    .foregroundStyle(Theme.surface)
                    .padding(.horizontal, 16)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.brand, in: Capsule())
            }
            .accessibilityIdentifier("appUpdate.open")
        }
        .buttonStyle(.plain)
        .font(.body.weight(.medium))
    }
}
#endif
