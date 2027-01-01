import SwiftUI

/// The card that leads a Bot's details, as Desktop's Bot details panel has it
/// (#2983): its face, name, and the way into the Bot's own Task.
struct BotDetailsCard: View {
    let faces: [ChatFace]
    let title: String
    /// Nil when the viewer cannot open the Bot's own Task.
    let openTask: (() -> Void)?
    /// Nil unless the Bot's owner can open its desktop now.
    var openDesktop: (() -> Void)?
    /// Nil unless the viewer owns the Bot.
    var edit: (() -> Void)?

    var body: some View {
        VStack(spacing: 8) {
            ChatIcon(faces: faces, title: title, size: 64)
            Text(title).font(.system(.headline, weight: .semibold)).foregroundStyle(Theme.heading).lineLimit(2)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { entries }
                VStack(spacing: 8) { entries }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(Theme.Space.large)
        .overlay(alignment: .topTrailing) {
            if let edit {
                Button(action: edit) { LucideIcon("pencil", size: 16).frame(width: 44, height: 44) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Edit Bot")
                    .accessibilityIdentifier("bot-edit-entry")
            }
        }
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.card).stroke(Theme.hairline, lineWidth: 1))
    }

    @ViewBuilder private var entries: some View {
        if let openTask {
            Button(action: openTask) {
                Label { Text("Task") } icon: { LucideIcon("clipboard-list", size: 14) }
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("bot-task-entry")
        }
        if let openDesktop {
            Button(action: openDesktop) {
                Label { Text("Desktop") } icon: { LucideIcon("monitor", size: 14) }
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("bot-desktop-entry")
        }
    }
}

/// A Bot's runtime and model, where they are picked: its owner pushes either
/// picker onto the details' stack; anyone else sees what it runs.
struct BotRuntimeCard: View {
    let bot: ChatSession
    var onMove: (RuntimeInstance) -> Void
    @Environment(AgentStore.self) private var store

    var body: some View {
        SummaryCard("Runtime", trailing: usage) {
            if bot.ownsChat {
                NavigationLink {
                    RuntimePicker(session: bot, onMove: onMove, detent: .constant(.large), pushed: true)
                } label: { row("Runtime", bot.runtimeName(in: store), opens: true) { runtimeMark } }
                .accessibilityIdentifier("bot-details-runtime")
            } else {
                row("Runtime", bot.runtimeName(in: store), opens: false) { runtimeMark }
                    .accessibilityIdentifier("bot-details-runtime")
            }
            if bot.ownsChat {
                NavigationLink {
                    ModelSettingsSheet(session: bot, pushed: true)
                } label: { row("Model", bot.modelTitle, opens: true) { LucideIcon("cpu", size: 14).foregroundStyle(Theme.body) } }
                .accessibilityIdentifier("bot-details-model")
            } else {
                row("Model", bot.modelTitle, opens: false) { LucideIcon("cpu", size: 14).foregroundStyle(Theme.body) }
                    .accessibilityIdentifier("bot-details-model")
            }
        }
        .buttonStyle(.plain)
        // Again once the Bot's own read settles: a model read that failed with it gets another try.
        .task(id: bot.loaded) {
            async let quotas: Void = store.loadQuotas()
            await store.loadRuntimes()
            await bot.refreshSessionConfig()
            await quotas
        }
    }

    /// What is left of the usage the Bot's model draws on, as Desktop's Runtime header shows it to the owner.
    private var usage: AnyView? {
        guard bot.ownsChat, let id = (bot.runtime ?? store.runtimes.first { $0.id == bot.runtimeId })?.id,
              let quota = store.quotas[id] else { return nil }
        return AnyView(QuotaLine(quota: quota.forModel(bot.sessionConfig?.model?.currentValue)))
    }

    /// The runtime's own mark, as Desktop and the Task list point to a runtime.
    private var runtimeMark: some View {
        RuntimeMark(runtime: (bot.runtime ?? store.runtimes.first { $0.id == bot.runtimeId })?.provider.rawValue ?? bot.agentRuntime, size: 14).frame(width: 14, height: 14)
    }

    private func row(_ title: LocalizedStringKey, _ value: String, opens: Bool, @ViewBuilder icon: () -> some View) -> some View {
        let name = HStack(spacing: 12) {
            icon().frame(width: 14)
            Text(title).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
        }
        let current = HStack(spacing: 12) {
            if !value.isEmpty { Text(value).font(.subheadline).foregroundStyle(Theme.muted).lineLimit(1) }
            if opens { LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted) }
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { name; Spacer(minLength: 8); current }
            VStack(alignment: .leading, spacing: 2) { name; HStack { Spacer(minLength: 0); current } }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}

/// What a Bot may use, as Desktop's Access section has it: its owner opens the pickers, anyone
/// else reads the counts. The mode is the owner's to see here.
struct BotAccessCard: View {
    let bot: ChatSession
    @Environment(AgentStore.self) private var store
    @State private var picking: CredentialScope?
    @State private var showModes = false

    private var selection: CredentialSelection { (bot.credentialAccess ?? CredentialSelection()).reaching(store.credentialCatalog) }

    var body: some View {
        if !bot.loadDenied {
            SummaryCard("Access") {
                if !bot.loaded || (bot.loadError != nil && bot.loading) {
                    ProgressView()
                        .controlSize(.small)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("bot-details-access-loading")
                } else if let loadError = bot.loadError {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(loadError)
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("bot-details-access-error")
                        Button("Retry") { Task { await bot.load() } }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .accessibilityIdentifier("bot-details-access-retry")
                    }
                } else {
                    access("Credentials", icon: LucideIcon("shield", size: 14), scope: .credentials, all: selection.allCredentials)
                    access("Computers", icon: LucideIcon("laptop", size: 14), scope: .devices, all: selection.allDevices)
                    if bot.canManage {
                        Button { showModes = true } label: { mode(opens: true) }
                            .accessibilityIdentifier("bot-details-mode")
                    } else {
                        mode(opens: false).accessibilityIdentifier("bot-details-mode")
                    }
                }
            }
            .buttonStyle(.plain)
            .sheet(item: $picking) { scope in
                CredentialPickerSheet(selection: Binding(get: { selection }, set: { bot.setCredentials($0) }), scope: scope)
                    .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $showModes) {
                PermissionModeSheet(mode: Binding(get: { bot.permissionMode }, set: { bot.setPermissionMode($0) }))
            }
            .task { await store.loadCredentialOptions() }
        }
    }

    @ViewBuilder
    private func access(_ title: LocalizedStringKey, icon: some View, scope: CredentialScope, all: Bool) -> some View {
        let value = all ? String(localized: "All") : "\(selection.count(in: scope))"
        if bot.canManage {
            Button { picking = scope } label: { row(title, value, opens: true) { icon } }
                .accessibilityIdentifier("bot-details-access-\(scope == .devices ? "computers" : "credentials")")
        } else {
            row(title, value, opens: false) { icon }
                .accessibilityIdentifier("bot-details-access-\(scope == .devices ? "computers" : "credentials")")
        }
    }

    private func mode(opens: Bool) -> some View {
        row(LocalizedStringKey(bot.permissionMode.title), "", opens: opens) {
            Image(systemName: "slider.horizontal.3").font(.system(size: 12))
        }
    }

    private func row(_ title: LocalizedStringKey, _ value: String, opens: Bool, @ViewBuilder icon: () -> some View) -> some View {
        let name = HStack(spacing: 12) {
            icon().foregroundStyle(Theme.body).frame(width: 14)
            Text(title).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
        }
        let current = HStack(spacing: 12) {
            if !value.isEmpty { Text(value).font(.subheadline).foregroundStyle(Theme.muted).lineLimit(1) }
            if opens { LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted) }
            else { Image(systemName: "lock").font(.system(size: 12)).foregroundStyle(Theme.muted).accessibilityLabel("Read-only") }
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { name; Spacer(minLength: 8); current }
            VStack(alignment: .leading, spacing: 2) { name; HStack { Spacer(minLength: 0); current } }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}

/// A Task a Bot dispatched, as its details list it: what it is doing at a glance.
struct BotTaskRow: View {
    let task: AgentConversation
    let state: ConversationIndicator

    var body: some View {
        HStack(spacing: 12) {
            RuntimeMark(runtime: task.agentRuntime, size: 22).frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                Text(task.displayTitle).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                Text(label).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
            }
            Spacer(minLength: 0)
            if state == .waiting {
                Circle().fill(Theme.unread).frame(width: 7, height: 7)
            } else if state.isRunning {
                ProgressView().controlSize(.small).tint(Theme.muted)
            }
            LucideIcon("chevron-right", size: 14).foregroundStyle(Theme.muted)
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
    }

    private var label: String {
        if state == .waiting { return String(localized: "Needs your input") }
        if state.isRunning { return String(localized: "Running") }
        return String(localized: "Idle · \(HistoryTime.format(task.lastActiveAt))")
    }
}
