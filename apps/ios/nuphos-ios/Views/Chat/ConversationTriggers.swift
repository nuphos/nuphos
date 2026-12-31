import SwiftUI

struct ConversationTrigger: Decodable, Identifiable {
    let id: String
    let name: String
    let enabled: Bool
    let triggerType: String
    let scheduleDescription: String?
    let cronExpression: String?
    let nextRunAt: String?
    let canManage: Bool?
    let messageTemplate: String?
    /// Why Nuphos paused it, when the owner has to act before turning it back on.
    let executionAuthorizationError: String?

    var pauseReason: String? { enabled ? nil : executionAuthorizationError }
    var schedule: String { scheduleDescription ?? (triggerType == "cron" ? String(localized: "Schedule: \(cronExpression ?? "") (UTC)") : String(localized: "When a webhook arrives")) }
    var nextRun: Date? {
        guard let nextRunAt else { return nil }
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: nextRunAt) ?? ISO8601DateFormatter().date(from: nextRunAt)
    }
}

struct ConversationTriggers: View {
    let teamId: String
    let sessionId: String
    let token: String
    var readOnly = false
    /// Starts a message asking the agent to change a Trigger; without one, the details say to ask in the conversation.
    var onEdit: ((String) -> Void)? = nil
    /// The Trigger whose details open over the list once it loads: one a post named (#6602).
    var opening: String? = nil
    @State private var opened: String?
    @State private var triggers: [ConversationTrigger] = []
    @State private var loading = true
    @State private var pending: Set<String> = []
    @State private var failure: String?
    @State private var revision = 0
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let failure { Text(failure).foregroundStyle(.red).accessibilityAddTraits(.updatesFrequently) }
                if loading { ProgressView() }
                if !loading && triggers.isEmpty && failure == nil {
                    Text("Ask here to schedule recurring work.").foregroundStyle(Theme.body)
                }
                ForEach(triggers) { trigger in
                    // The row opens what the Trigger sends; the switch beside it stays a separate control.
                    HStack(alignment: .top) {
                        Button { opened = trigger.id } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(trigger.name).foregroundStyle(Theme.heading)
                                Text(trigger.schedule).font(.caption).foregroundStyle(Theme.body)
                                if let next = nextRunLabel(trigger) { Text(next).font(.caption).foregroundStyle(Theme.body) }
                                if let reason = trigger.pauseReason { Text(reason).font(.caption).foregroundStyle(Theme.warning) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("trigger-row-\(trigger.id)")
                        Toggle(isOn: Binding(get: { trigger.enabled }, set: { enabled in
                            Task { await toggle(trigger, enabled: enabled) }
                        })) { EmptyView() }
                        .labelsHidden()
                        .tint(Theme.toggleOn)
                        .disabled(trigger.canManage != true || pending.contains(trigger.id))
                        .accessibilityLabel("Enable \(trigger.name)")
                        .disabled(readOnly)
                    }
                }
            }
            .navigationDestination(item: $opened) { id in
                if let trigger = triggers.first(where: { $0.id == id }) { details(trigger) }
            }
            .navigationTitle("Triggers")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .refreshable { await reload() }
        }
        // On the stack, not the list: the list's own task restarts each time Back reveals it, which opened the details again.
        .task {
            await reload()
            opened = opening
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                await reload()
            }
        }
    }

    /// When the Trigger runs next; none for an email or calendar Trigger, whose schedule line already names the event it waits for.
    private func nextRunLabel(_ trigger: ConversationTrigger) -> String? {
        if !trigger.enabled { return String(localized: "Paused") }
        if let date = trigger.nextRun { return String(localized: "Next: \(date.formatted(date: .abbreviated, time: .shortened))") }
        if trigger.triggerType == "webhook" { return String(localized: "Waiting for webhook") }
        if trigger.triggerType == "composio" { return nil }
        return String(localized: "No upcoming runs")
    }

    private func details(_ trigger: ConversationTrigger) -> some View {
        List {
            Section {
                Text(trigger.messageTemplate ?? "").foregroundStyle(Theme.body).textSelection(.enabled)
                    .accessibilityIdentifier("trigger-instruction")
            }
            Section {
                Text(trigger.schedule)
                if let next = nextRunLabel(trigger) { Text(next).foregroundStyle(Theme.muted) }
                if let reason = trigger.pauseReason { Text(reason).foregroundStyle(Theme.warning) }
            }
            if !readOnly && trigger.canManage == true {
                Section {
                    if let onEdit {
                        Button("Edit") {
                            onEdit(String(localized: "Edit your trigger “\(trigger.name)”: "))
                            dismiss()
                        }
                        .accessibilityIdentifier("trigger-edit")
                    } else {
                        Text("Ask here to change this trigger.").foregroundStyle(Theme.body)
                    }
                }
            }
        }
        .navigationTitle(trigger.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func reload() async {
        let requested = revision
        do {
            let rows: [ConversationTrigger] = try await WorkspaceAPI.request(
                "agent/triggers", query: [URLQueryItem(name: "teamId", value: teamId), URLQueryItem(name: "targetSessionId", value: sessionId)], token: token)
            if Task.isCancelled || requested != revision { return }
            triggers = rows
            failure = nil
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        loading = false
    }

    private func toggle(_ trigger: ConversationTrigger, enabled: Bool) async {
        guard !readOnly, trigger.canManage == true, pending.insert(trigger.id).inserted else { return }
        defer { pending.remove(trigger.id) }
        do {
            let _: ConversationTrigger = try await WorkspaceAPI.request(
                "agent/triggers/\(trigger.id)", query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
                method: "PATCH", body: .object(["enabled": .bool(enabled)]))
            revision += 1
            await reload()
        } catch { failure = error.localizedDescription }
    }
}
