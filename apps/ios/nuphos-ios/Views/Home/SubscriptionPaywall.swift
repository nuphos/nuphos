import SwiftUI

extension View {
    /// The paywall for a team without a subscription: over the whole screen on a phone, a page
    /// sheet on an iPad.
    func subscriptionPaywall(isPresented: Binding<Bool>, teamId: String) -> some View {
        modifier(PaywallPresentation(isPresented: isPresented, teamId: teamId))
    }
}

private struct PaywallPresentation: ViewModifier {
    @Binding var isPresented: Bool
    let teamId: String

    func body(content: Content) -> some View {
        if UIDevice.current.userInterfaceIdiom == .pad {
            content.sheet(isPresented: $isPresented) {
                SubscriptionPaywall(teamId: teamId).presentationSizing(.page)
            }
        } else {
            content.fullScreenCover(isPresented: $isPresented) { SubscriptionPaywall(teamId: teamId) }
        }
    }
}

/// The team plans, sold through the App Store. Only an administrator buys one; anyone else is
/// shown the plans and who can. A team already subscribed on the web is told so, with nothing
/// to buy, so it can't pay twice.
struct SubscriptionPaywall: View {
    let teamId: String

    private enum Notice: Equatable {
        case failed, cancelled, waiting, unconfirmed, nothingToRestore, restored, otherTeam, notConfirmed, other(String)
    }

    private static let featureList: [LocalizedStringKey] = [
        "Computers that run 24/7", "Parallel Bots and Tasks", "Voice input included", "Shared with your team",
    ]

    @Environment(AuthSession.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.locale) private var locale
    @State private var shop = PlanShop()
    /// Set once the prices are in as well.
    @State private var team: Team?
    @State private var admin: TeamMember?
    /// A plan's ID, the recommended one at first; empty until the plans are in.
    @State private var selected = ""
    /// The plan bought or restored here, which the team now has.
    @State private var current: String?
    /// The vCPUs of the plan the team pays for on the web, which only the web changes.
    @State private var webVcpus: Int?
    @State private var purchasing = false
    @State private var restoring = false
    @State private var notice: Notice?
    @State private var size = CGSize(width: 402, height: 874)

    private var canBuy: Bool { team?.isAdministrator ?? true }
    private var busy: Bool { purchasing || restoring }

    var body: some View {
        ZStack(alignment: .topLeading) {
            ScrollView {
                VStack(spacing: 0) {
                    // Short enough to leave the plans in view above the footer.
                    hero(height: min(size.width * 0.74, size.height * 0.34, 420))
                    VStack(spacing: Theme.Space.medium) {
                        if let webVcpus, let team {
                            title("You’re already", "subscribed")
                            Text("\(team.name) has an active plan.")
                                .font(.subheadline)
                                .foregroundStyle(Theme.body)
                            features
                            webPlanCard(vcpus: webVcpus)
                                .padding(.top, 4)
                            Text("To change or cancel your plan, open Billing in Nuphos on the web.")
                                .font(.subheadline)
                                .foregroundStyle(Theme.body)
                        } else {
                            title("Your Bots keep working", "while you’re away")
                            Text("Run your team’s Bots and Tasks in the cloud.")
                                .font(.subheadline)
                                .foregroundStyle(Theme.body)
                            features
                            VStack(spacing: 10) {
                                ForEach(shop.plans.isEmpty ? TeamPlan.placeholders : shop.plans) { planCard($0) }
                            }
                            .padding(.top, 4)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Theme.Space.page)
                    .padding(.bottom, Theme.Space.large)
                    .frame(maxWidth: 560)
                }
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .safeAreaInset(edge: .bottom, spacing: 0) { footer }
            .ignoresSafeArea(edges: .top)
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }

            Button { dismiss() } label: {
                LucideIcon("x", size: 16)
                    .foregroundStyle(Theme.heading)
                    .frame(width: 32, height: 32)
                    .background(Theme.raised, in: Circle())
                    .shadow(color: .black.opacity(0.12), radius: 4, y: 1)
                    .frame(width: 44, height: 44)
            }
            .disabled(purchasing)
            .opacity(purchasing ? 0.5 : 1)
            .accessibilityLabel("Close")
            .accessibilityIdentifier("paywall-close")
            .padding(.leading, 8)
            .padding(.top, 4)
        }
        .background(Theme.canvas.ignoresSafeArea())
        .interactiveDismissDisabled(purchasing)
        .task { await load() }
    }

    private func title(_ first: LocalizedStringKey, _ second: LocalizedStringKey) -> some View {
        VStack(spacing: 0) {
            Text(first)
            Text(second).italic()
        }
        .font(.system(.title, design: .serif))
        .foregroundStyle(Theme.heading)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("paywall-title")
    }

    private var features: some View {
        let columns = typeSize.isAccessibilitySize ? 1 : 2
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Theme.Space.medium, alignment: .leading), count: columns),
                         alignment: .leading, spacing: Theme.Space.small) {
            ForEach(Self.featureList.indices, id: \.self) { index in
                HStack(spacing: Theme.Space.small) {
                    LucideIcon("check", size: 14).foregroundStyle(Theme.success)
                    Text(Self.featureList[index])
                        .font(.subheadline)
                        .foregroundStyle(Theme.body)
                        .multilineTextAlignment(.leading)
                }
            }
        }
    }

    private func planCard(_ plan: TeamPlan) -> some View {
        let loaded = team != nil
        let chosen = loaded && canBuy && (current ?? selected) == plan.id
        let dimmed = (purchasing && plan.id != selected) || (current != nil && plan.id != current)
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        return Button {
            selected = plan.id
        } label: {
            HStack(spacing: Theme.Space.medium) {
                ZStack {
                    if chosen {
                        Circle().fill(Theme.heading)
                        LucideIcon("check", size: 13).foregroundStyle(Theme.surface)
                    } else {
                        Circle().strokeBorder(Theme.outline, lineWidth: 1.5)
                    }
                }
                .frame(width: 22, height: 22)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: Theme.Space.small) {
                        Text(plan.name).font(.headline).foregroundStyle(Theme.heading)
                        if current == plan.id {
                            pill("Current plan")
                        } else if plan.recommended {
                            pill("Recommended")
                        }
                    }
                    Text(plan.detail).font(.footnote).foregroundStyle(Theme.body)
                }
                Spacer(minLength: Theme.Space.small)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(shop.prices[plan.id] ?? "$00.00").font(.headline.monospacedDigit()).foregroundStyle(Theme.heading)
                    Text("per month").font(.caption2).foregroundStyle(Theme.muted)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Theme.raised, in: shape)
            .overlay(shape.strokeBorder(chosen ? Theme.heading : Theme.hairline, lineWidth: chosen ? 2 : 1))
            .contentShape(shape)
            .redacted(reason: loaded ? [] : .placeholder)
        }
        .buttonStyle(.plain)
        .disabled(!loaded || !canBuy || busy || current != nil)
        .opacity(dimmed ? 0.45 : 1)
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("paywall-plan-\(plan.name)")
    }

    private func webPlanCard(vcpus: Int) -> some View {
        let plan = shop.plans.first { $0.vcpus == vcpus }
        return HStack(spacing: Theme.Space.medium) {
            ZStack {
                Circle().fill(Theme.success)
                LucideIcon("check", size: 13).foregroundStyle(.white)
            }
            .frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text("\(plan?.name ?? "\(vcpus) vCPU") · managed on the web").font(.headline).foregroundStyle(Theme.heading)
                if let plan { Text(plan.detail).font(.footnote).foregroundStyle(Theme.body) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: Theme.Space.small)
            pill("Active")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .raisedCard(cornerRadius: Theme.Radius.card)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("paywall-web-plan")
    }

    private func pill(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Theme.surface)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Theme.heading, in: Capsule())
    }

    private var footer: some View {
        VStack(spacing: 10) {
            if let notice { noticeRow(notice) }
            if webVcpus != nil {
                Button { dismiss() } label: { Text("Done").font(.headline).frame(maxWidth: .infinity) }
                    .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 56))
                    .accessibilityIdentifier("paywall-done")
            } else if let team, !team.isAdministrator {
                askAdmin(team)
            } else {
                action
                Text("Renews monthly until canceled. Cancel anytime in Settings › Apple ID. Payment is charged to your Apple ID.")
                    .font(.caption2)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            }
            ViewThatFits {
                HStack(spacing: Theme.Space.large) { links }
                VStack(spacing: Theme.Space.small) { links }
            }
            .font(.footnote)
            .foregroundStyle(Theme.link)
        }
        .padding(.horizontal, Theme.Space.page)
        .padding(.top, Theme.Space.medium)
        .padding(.bottom, Theme.Space.small)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
        .background(Theme.canvas.ignoresSafeArea())
        .overlay(alignment: .top) { Theme.hairline.frame(height: 1) }
    }

    @ViewBuilder private var links: some View {
        Link("Terms of Use", destination: URL(string: "https://nuphos.ai/terms")!)
        Link("Privacy Policy", destination: URL(string: "https://nuphos.ai/privacy")!)
        if canBuy && webVcpus == nil {
            Button("Restore Purchases", action: restore)
                .disabled(team == nil || busy)
                .accessibilityIdentifier("paywall-restore")
        }
    }

    private var action: some View {
        Group {
            if current != nil {
                Button { dismiss() } label: { Text("Continue").font(.headline).frame(maxWidth: .infinity) }
            } else {
                Button(action: subscribe) {
                    VStack(spacing: 2) {
                        if purchasing {
                            HStack(spacing: Theme.Space.small) {
                                ProgressView().tint(Theme.muted)
                                Text("Subscribing…").font(.headline)
                            }
                        } else {
                            if notice == .failed { Text("Try again").font(.headline) } else { Text("Subscribe").font(.headline) }
                            if team != nil, let price = shop.prices[selected] {
                                Text("\(price) billed monthly").font(.caption)
                            } else {
                                Text("Loading prices…").font(.caption)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .disabled(team == nil || busy)
            }
        }
        .buttonStyle(DesignPrimaryButtonStyle(minimumHeight: 56))
        .accessibilityIdentifier("paywall-subscribe")
    }

    private func noticeRow(_ notice: Notice) -> some View {
        let tint: Color? = switch notice {
        case .failed: Theme.attention
        case .restored, .unconfirmed: Theme.success
        default: nil
        }
        return HStack(spacing: Theme.Space.small) {
            LucideIcon(notice == .restored || notice == .unconfirmed ? "check" : "circle-alert", size: 16)
                .foregroundStyle(tint ?? Theme.body)
            text(notice)
                .font(.footnote)
                .foregroundStyle(Theme.heading)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Theme.Space.medium)
        .padding(.vertical, 10)
        .background(tint.map { $0.opacity(0.12) } ?? Theme.sunken, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("paywall-notice")
    }

    private func text(_ notice: Notice) -> Text {
        switch notice {
        case .failed: return Text("Purchase failed. You weren’t charged.")
        case .cancelled: return Text("Purchase canceled. You weren’t charged.")
        case .waiting: return Text("Waiting for approval…")
        case .unconfirmed: return Text("Purchase complete. Your plan will apply within a few minutes.")
        case .nothingToRestore: return Text("No subscription found for this Apple ID.")
        case .otherTeam: return Text("This subscription belongs to another team.")
        case .notConfirmed: return Text("Couldn’t confirm the plan. Try again.")
        case .restored:
            let plan = shop.plans.first { $0.id == current }?.name ?? ""
            return Text("\(plan) restored. \(team?.name ?? "") is all set.")
        case .other(let message): return Text(message)
        }
    }

    private func askAdmin(_ team: Team) -> some View {
        HStack(spacing: Theme.Space.medium) {
            if let admin {
                Text(Self.initials(admin.displayName))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.body)
                    .frame(width: 40, height: 40)
                    .background(Theme.sunken, in: Circle())
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("Ask an admin to upgrade").font(.headline).foregroundStyle(Theme.heading)
                Group {
                    if let admin {
                        Text("Only admins of \(team.name) can change the plan. \(admin.displayName) is an admin.")
                    } else {
                        Text("Only admins of \(team.name) can change the plan.")
                    }
                }
                .font(.footnote)
                .foregroundStyle(Theme.body)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(14)
        .raisedCard()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("paywall-ask-admin")
    }

    private static func initials(_ name: String) -> String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }

    /// The team, its plan, its administrator when the viewer is not one, the plans and their prices; tried
    /// again until all are in, as the paywall can't sell without them.
    private func load() async {
        guard let token = auth.token else { return }
        while !Task.isCancelled {
            do {
                async let usage: Usage = WorkspaceAPI.request("teams/\(teamId)/computer-usage", token: token)
                guard let found = try await NuphosAPI.teams(token: token).first(where: { $0.id == teamId }) else {
                    throw URLError(.fileDoesNotExist)
                }
                let plan = try await usage
                // Without billing, nothing bought here could reach the team.
                guard let billing = plan.billingUrl.flatMap(URL.init(string:)) else { throw URLError(.resourceUnavailable) }
                try await shop.loadPlans(from: billing, locale: locale)
                if plan.planSource == "stripe" {
                    webVcpus = plan.limitVcpus ?? 0
                    team = found
                    return
                }
                if !found.isAdministrator {
                    admin = try await NuphosAPI.teamMembers(token: token, teamId: teamId, includeRemoved: false)
                        .first { $0.role == TeamRole.administrator.rawValue }
                }
                try await shop.loadPrices()
                selected = (shop.plans.first(where: \.recommended) ?? shop.plans.first)?.id ?? ""
                team = found
                return
            } catch {
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    /// The website's shared-work art at full resolution, centred on the table, with its painted
    /// mist cut off so it fades into the canvas in Dark as well as Light.
    private func hero(height: CGFloat) -> some View {
        Image("OnboardingSharedWork")
            .resizable()
            .scaledToFill()
            .frame(width: size.width, height: height / 0.86)
            .frame(height: height, alignment: .top)
            .clipped()
            .overlay(alignment: .bottom) {
                LinearGradient(colors: [Theme.canvas.opacity(0), Theme.canvas], startPoint: .top, endPoint: .bottom)
                    .frame(height: 56)
            }
            .accessibilityElement()
            .accessibilityLabel("Nuphos Bots working together along a long stone table")
            .accessibilityAddTraits(.isImage)
    }

    /// The part of the team's `computer-usage` the paywall needs.
    private struct Usage: Decodable {
        /// `stripe` (the web) or `apple`; null without a subscription.
        let planSource: String?
        let limitVcpus: Int?
        let billingUrl: String?
    }

    private func deliver(_ transaction: UInt64) async -> PlanShop.Delivery {
        guard let token = auth.token else { return .unconfirmed }
        return await PlanShop.deliver(transaction, teamId: teamId, token: token)
    }

    private func subscribe() {
        purchasing = true
        notice = nil
        Task {
            defer { purchasing = false }
            do {
                switch try await shop.purchase(selected, for: teamId) {
                case .purchased(let transaction):
                    switch await deliver(transaction) {
                    case .applied: dismiss()
                    case .otherTeam: notice = .otherTeam
                    case .unconfirmed:
                        // Billing also learns of it from the App Store, so a purchase it can't
                        // confirm yet still applies.
                        current = selected
                        notice = .unconfirmed
                    }
                case .cancelled: notice = .cancelled
                case .pending: notice = .waiting
                case .otherTeam: notice = .otherTeam
                }
            } catch {
                notice = .failed
            }
        }
    }

    private func restore() {
        restoring = true
        notice = nil
        Task {
            defer { restoring = false }
            do {
                if let found = try await shop.restore() {
                    switch await deliver(found.transaction) {
                    case .applied:
                        current = found.plan
                        notice = .restored
                    case .otherTeam: notice = .otherTeam
                    case .unconfirmed: notice = .notConfirmed
                    }
                } else {
                    notice = .nothingToRestore
                }
            } catch {
                notice = .other(error.localizedDescription)
            }
        }
    }
}
