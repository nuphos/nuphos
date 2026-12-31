import SwiftUI

/// Asks for a code from the authenticator app, or a recovery code instead. A
/// full six-digit code submits by itself. `submit` throws when the code is
/// refused; the reason then shows under the field.
struct MfaCodeEntry: View {
    let submitLabel: LocalizedStringKey
    let submit: (String) async throws -> Void
    /// Offered when the account may answer with a passkey instead.
    var passkey: (() async throws -> Void)? = nil
    /// Off while two-factor is being turned on: no recovery codes exist yet.
    var allowsRecovery = true
    /// Whether a recovery code is being entered, so the caller can explain it.
    var recovery: Binding<Bool>? = nil

    @State private var code = ""
    @State private var localRecovery = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var usingRecovery: Bool {
        get { recovery?.wrappedValue ?? localRecovery }
        nonmutating set { if let recovery { recovery.wrappedValue = newValue } else { localRecovery = newValue } }
    }

    private var complete: Bool {
        usingRecovery ? !code.trimmingCharacters(in: .whitespaces).isEmpty : code.count == 6
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField(usingRecovery ? "xxxx-xxxx-xxxx-xxxx" : "000000", text: $code)
                .font(.title3.monospaced())
                .multilineTextAlignment(.center)
                #if os(iOS)
                .keyboardType(usingRecovery ? .asciiCapable : .numberPad)
                .textInputAutocapitalization(.never)
                .textContentType(usingRecovery ? nil : .oneTimeCode)
                #endif
                .autocorrectionDisabled()
                .focused($focused)
                // A focused field keeps its keyboard, so swap in a new field
                // when the mode changes: recovery codes need letters.
                .id(usingRecovery)
                .padding(.horizontal, 16).frame(minHeight: 52)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("mfa.code")
                .onChange(of: code) { old, new in
                    // A refused code empties the field; only typing again clears its reason.
                    if !new.isEmpty { error = nil }
                    guard !usingRecovery else { return }
                    let digits = String(new.filter(\.isNumber).prefix(6))
                    if digits != new { code = digits; return }
                    if digits.count == 6, old.count != 6 { Task { await send() } }
                }
            if let error {
                Text(error).font(.footnote).foregroundStyle(.red).accessibilityIdentifier("mfa.error")
            }
            Button {
                Task { await send() }
            } label: {
                HStack {
                    if busy { ProgressView() }
                    Text(busy ? "Verifying…" : submitLabel)
                }.frame(maxWidth: .infinity, minHeight: 20)
            }
            .buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
            .disabled(!complete || busy)
            if let passkey {
                Button("Use a passkey") {
                    Task {
                        busy = true
                        defer { busy = false }
                        do { try await passkey() } catch Passkeys.Failure.cancelled {} catch { self.error = error.localizedDescription }
                    }
                }
                .font(.subheadline).buttonStyle(.plain).foregroundStyle(Theme.body).frame(minHeight: 44)
                .disabled(busy).accessibilityIdentifier("mfa.passkey")
            }
            if allowsRecovery {
                Button(usingRecovery ? "Use your authenticator app" : "Use a recovery code") {
                    usingRecovery.toggle(); code = ""; error = nil
                    // Focus the new field once it is on screen.
                    focused = false
                    Task { try? await Task.sleep(for: .milliseconds(150)); focused = true }
                }
                .font(.subheadline).buttonStyle(.plain).foregroundStyle(Theme.body).frame(minHeight: 44)
                .accessibilityIdentifier("mfa.recovery-toggle")
            }
        }
        .onAppear { focused = true }
    }

    private func send() async {
        guard complete, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await submit(code)
        } catch {
            code = ""
            self.error = error.localizedDescription
        }
    }
}

/// The step-up prompt: shown over everything while a request waits for a code.
struct StepUpSheet: View {
    @Bindable var prompt: StepUpPrompt
    let email: String
    @Environment(\.dismiss) private var dismiss
    @State private var recovery = false
    @State private var sending = false
    @State private var unsent: String?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Group {
                    if prompt.signIn {
                        Text("This needs a recent sign-in. Enter the 6-digit code sent to \(email).")
                    } else if recovery {
                        Text("Enter one of the recovery codes you saved when you turned on two-factor authentication.")
                    } else {
                        Text("Enter a code from your authenticator app to continue.")
                    }
                }
                .foregroundStyle(Theme.body)
                .accessibilityIdentifier("mfa.subtitle")
                if prompt.signIn {
                    if let unsent { Text(unsent).font(.footnote).foregroundStyle(.red) }
                    MfaCodeEntry(submitLabel: "Continue", submit: { try await prompt.submitSignIn(email: email, code: $0) },
                                 allowsRecovery: false)
                    Button("Resend code") { Task { await sendCode(again: true) } }
                        .font(.subheadline).buttonStyle(.plain).foregroundStyle(Theme.body).frame(minHeight: 44)
                        .disabled(sending)
                } else {
                    MfaCodeEntry(submitLabel: "Continue", submit: { try await prompt.submit(code: $0) },
                                 passkey: { try await prompt.submitPasskey() }, recovery: $recovery)
                }
                Spacer()
            }
            .padding(24)
            .navigationTitle("Confirm it’s you")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CancelToolbarButton { prompt.cancel() } }
            }
        }
        .presentationDetents([.medium])
        // Cancel answers the waiting request; a swipe would leave it hanging.
        .interactiveDismissDisabled()
        .onChange(of: prompt.token) { _, token in if token == nil { dismiss() } }
        .task { if prompt.signIn { await sendCode(again: false) } }
    }

    private func sendCode(again: Bool) async {
        sending = true
        unsent = nil
        defer { sending = false }
        do {
            let _: AccountAPI.OK = try await AccountAPI.request("email/request-code", method: "POST", body: ["email": email])
        } catch {
            // Asked again right after Cancel: the code already sent still works.
            if !again, case NuphosAPI.Failure.http(429, _) = error { return }
            unsent = error.localizedDescription
        }
    }
}
