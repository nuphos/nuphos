import Foundation
import Testing
@testable import nuphos_ios

enum CredentialScopeTests {
    @Test static func run() {
        aStoredSelectionSendsOnlyItsKinds()
        // A removed provider's keys, from an older server or an old selection, decode and round-trip.
        let old = CredentialCatalog(json: JSONValue.parse(#"{"zeaburProviders":[{"zeaburId":"z","name":"Old","kind":"user"}],"awsRoles":[{"roleId":"aws","accountId":"1"}]}"#)!)
        #expect(old.allItems.map(\.id) == ["aws"])
        let removed = CredentialSelection(json: JSONValue.parse(#"{"zeaburIds":["z"]}"#)!)
        #expect(removed.json["zeaburIds"]?.arrayValue?.compactMap(\.stringValue) == ["z"])
        #expect(ConnectorInventory(json: JSONValue.parse(#"{"zeabur":[{"providerId":"p","zeaburId":"z"}]}"#)!).isEmpty)
        // The member's own GitHub is a credential like any other, its id the provider the server answers asks by.
        let personal = CredentialCatalog(json: JSONValue.parse(#"{"personalCredentials":[{"provider":"github","login":"octocat"}]}"#)!)
        #expect(personal.allItems.map(\.id) == ["github"])
        #expect(personal.allItems.first?.label == "octocat")
        var own = CredentialSelection()
        own.toggle(personal.allItems[0])
        #expect(own.json["personalCredentialIds"]?.arrayValue?.compactMap(\.stringValue) == ["github"])
        // With the team's GitHub already selected, opting into one's own adds personalCredentialIds
        // and leaves the installation and teamIdentity as stored.
        var stored = CredentialSelection(json: JSONValue.parse(#"{"githubInstallationIds":["166"],"teamIdentity":["linear"]}"#)!)
        stored.toggle(personal.allItems[0])
        #expect(stored.json["githubInstallationIds"]?.arrayValue?.compactMap(\.stringValue) == ["166"])
        #expect(stored.json["personalCredentialIds"]?.arrayValue?.compactMap(\.stringValue) == ["github"])
        #expect(stored.json["teamIdentity"]?.arrayValue?.compactMap(\.stringValue) == ["linear"])
        // A new chat's defaults tick it, as the desktop's do, so the server does not refuse it (#4028).
        var personalDefaults = CredentialSelection()
        personalDefaults.selectDefaults(in: personal)
        #expect(personalDefaults.json["personalCredentialIds"]?.arrayValue?.compactMap(\.stringValue) == ["github"])
        var personalAll = CredentialSelection()
        personalAll.selectAll(in: personal)
        #expect(personalAll.containsAll(in: personal))
        #expect(personalAll.json["personalCredentialIds"]?.arrayValue?.compactMap(\.stringValue) == ["github"])
        // An integration question's picker offers only what answers it: its providers' kinds and the member's own of that name.
        let team = CredentialCatalog(json: JSONValue.parse(#"{"awsRoles":[{"roleId":"aws","accountId":"1"}],"gcpServiceAccounts":[{"serviceAccountId":"gcp","projectId":"p"}],"githubInstallations":[{"installationId":"166","accountLogin":"o"}],"personalCredentials":[{"provider":"github","login":"octocat"},{"provider":"linear","login":"me"}]}"#)!)
        #expect(team.answering(["gcp"]).allItems.map(\.id) == ["gcp"])
        #expect(Set(team.answering(["github"]).allItems.map(\.id)) == ["github", "166"])
        #expect(team.answering(["play-console"]).isEmpty)
        #expect(team.answering(nil).allItems.count == 5)
        // Huawei Cloud accounts are listed, selectable and answer a question asking for `huawei` (#6120).
        let huawei = CredentialCatalog(json: JSONValue.parse(#"{"huaweiAccounts":[{"accountId":"hw","label":"Acme","domainId":"d1","idpId":"nuphos"}]}"#)!)
        #expect(huawei.allItems.map(\.id) == ["hw"] && huawei.allItems.first?.label == "Acme")
        #expect(huawei.answering(["huawei"]).allItems.map(\.id) == ["hw"])
        var hw = CredentialSelection()
        hw.selectAll(in: huawei)
        #expect(hw.json["huaweiAccountIds"]?.arrayValue?.compactMap(\.stringValue) == ["hw"])
        var gcp = CredentialSelection()
        gcp.selectAll(in: team.answering(["gcp"]))
        #expect(gcp.json["gcpServiceAccountIds"]?.arrayValue?.compactMap(\.stringValue) == ["gcp"] && gcp.count == 1)
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"mac","label":"Mac","platform":"darwin"}],"awsRoles":[{"roleId":"aws","accountId":"123"}]}"#)!)
        let iam = catalog.scoped(to: .credentials)
        let devices = catalog.scoped(to: .devices)
        #expect(iam.allItems.map(\.id) == ["aws"])
        #expect(devices.allItems.map(\.id) == ["mac"])
        #expect(devices.allItems.first?.detail == "macOS")
        var selection = CredentialSelection(json: JSONValue.parse(#"{"deviceIds":["mac","offline"],"futureIds":["future"]}"#)!)
        #expect(selection.count(in: .credentials) == 0)
        #expect(selection.count(in: .devices) == 2)
        selection.selectAll(in: iam)
        #expect(selection.containsAll(in: iam))
        #expect(selection.count(in: .devices) == 2)
        selection.clearAll(scope: .credentials)
        #expect(selection.count(in: .credentials) == 0)
        #expect(selection.count(in: .devices) == 2)
        #expect(selection.json["futureIds"]?.arrayValue?.isEmpty == true)
        selection.selectAll(in: iam)
        selection.clearAll(scope: .devices)
        #expect(selection.containsAll(in: iam))
        #expect(selection.count(in: .devices) == 0)
        selection.selectAll(in: devices)
        let restored = CredentialSelection(json: selection.json)
        #expect(restored.containsAll(in: iam) && restored.containsAll(in: devices))
        selection.clearAll()
        #expect(selection.isEmpty)
        let devicesOnly = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"mac","label":"Mac"}]}"#)!)
        #expect(devicesOnly.scoped(to: .credentials).isEmpty)
        #expect(!devicesOnly.scoped(to: .devices).isEmpty)
        let mixed = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"m1","label":"M1","platform":"darwin","available":true},{"deviceId":"m5","label":"M5","platform":"darwin","available":false}]}"#)!).scoped(to: .devices)
        #expect(mixed.allItems.map(\.detail) == ["macOS", "macOS · Unavailable"])
        var picked = CredentialSelection()
        picked.selectAll(in: mixed)
        #expect(picked.json["deviceIds"]?.arrayValue?.compactMap(\.stringValue) == ["m1"])
        #expect(picked.containsAll(in: mixed))
        let withResend = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"m1","label":"M1","available":true},{"deviceId":"m5","label":"M5","available":false}],"awsRoles":[{"roleId":"aws","accountId":"123"}],"resendIntegrations":[{"integrationId":"mail","label":"Mail"}]}"#)!)
        var defaults = CredentialSelection()
        defaults.selectDefaults(in: withResend)
        #expect(defaults.ids["awsRoleIds"] == ["aws"] && defaults.ids["deviceIds"] == ["m1"])
        defaultsAreAll()
        narrowingTurnsAllOff()
        draftWaitsForTheCatalog(withResend)
        draftDropsStaleResults(withResend)
        allSwitchTicksOnlyItsScope()
        anAllSelectionReachesLaterCredentials()
        robinhoodIsTickedOnlyByHand()
        monidIsListedAndCanBeTurnedOff()
        print("Credential scope tests passed")
    }

    /// The picker's All switch: on ticks every usable row of its own scope and sets only that
    /// scope's flag; off keeps the ticks.
    private static func allSwitchTicksOnlyItsScope() {
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"m1","label":"M1","available":true}],"awsRoles":[{"roleId":"aws","accountId":"123"}]}"#)!)
        var selection = CredentialSelection()
        selection.setAll(true, in: catalog.scoped(to: .credentials), scope: .credentials)
        #expect(selection.isAll(in: .credentials) && !selection.isAll(in: .devices), "All credentials leaves computers alone")
        #expect(selection.json["awsRoleIds"]?.arrayValue?.compactMap(\.stringValue) == ["aws"])
        #expect(selection.json["deviceIds"]?.arrayValue?.isEmpty != false, "no computer was ticked")
        selection.setAll(false, in: catalog.scoped(to: .credentials), scope: .credentials)
        #expect(!selection.isAll(in: .credentials) && selection.count(in: .credentials) == 1, "off keeps the ticks")
        selection.setAll(true, in: catalog.scoped(to: .devices), scope: .devices)
        #expect(selection.json["allDevices"] == .bool(true) && selection.json["allCredentials"] == nil)
    }

    /// Robinhood needs an explicit choice, as on the desktop and the server: with All on, the server takes
    /// a listed one as chosen by hand, so no default, All, Select all or unset kind may add it.
    private static func robinhoodIsTickedOnlyByHand() {
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"personalCredentials":[{"provider":"github","login":"octocat"},{"provider":"robinhood","login":"trader-demo"}]}"#)!)
        let robinhood = catalog.allItems.first { $0.id == "robinhood" }!
        func sent(_ selection: CredentialSelection) -> [String]? {
            selection.json["personalCredentialIds"]?.arrayValue?.compactMap(\.stringValue)
        }
        var defaults = CredentialSelection()
        defaults.selectDefaults(in: catalog)
        #expect(sent(defaults) == ["github"], "A new chat's defaults leave Robinhood out")
        var all = CredentialSelection()
        all.setAll(true, in: catalog, scope: .credentials)
        #expect(sent(all) == ["github"], "All leaves Robinhood out")
        var everyRow = CredentialSelection()
        everyRow.selectAll(in: catalog)
        #expect(sent(everyRow) == ["github"], "Select all leaves Robinhood out")
        #expect(everyRow.containsAll(in: catalog), "Everything Select all ticks is ticked, so it offers Clear all")
        let storedAll = CredentialSelection(json: JSONValue.parse(#"{"allCredentials":true}"#)!)
        #expect(sent(storedAll.reaching(catalog)) == ["github"], "A stored All does not show Robinhood ticked")
        let unset = CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":[]}"#)!)
        #expect(sent(unset.reaching(catalog)) == ["github"], "Unset own credentials do not reach Robinhood")
        // Ticked by hand it is sent, and stays through All, Select all and a reload.
        defaults.toggle(robinhood)
        #expect(sent(defaults) == ["github", "robinhood"] && defaults.json["allCredentials"] == .bool(true))
        defaults.setAll(false, in: catalog, scope: .credentials)
        defaults.setAll(true, in: catalog, scope: .credentials)
        defaults.selectAll(in: catalog)
        #expect(sent(CredentialSelection(json: defaults.json).reaching(catalog)) == ["github", "robinhood"])
        defaults.clearAll(scope: .credentials)
        #expect(sent(defaults) == [], "Clear all revokes it too")
    }

    /// A stored All covers a credential added after it was stored: the picker shows it ticked, and
    /// it survives turning All off, as on the desktop.
    private static func anAllSelectionReachesLaterCredentials() {
        let team = CredentialCatalog(json: JSONValue.parse(#"{"awsRoles":[{"roleId":"aws","accountId":"1"},{"roleId":"aws2","accountId":"2"}]}"#)!)
        let later = team.allItems.first { $0.id == "aws2" }!
        let stored = CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":["aws"],"allCredentials":true}"#)!)
        #expect(!stored.contains(later), "Stored, it lists only the first role")
        var shown = stored.reaching(team)
        #expect(shown.contains(later), "All reaches a role added later")
        shown.setAll(false, in: team, scope: .credentials)
        #expect(shown.json["awsRoleIds"]?.arrayValue?.compactMap(\.stringValue) == ["aws", "aws2"], "Turning All off keeps both")
        #expect(shown.json["allCredentials"] == nil)
        #expect(!CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":["aws"]}"#)!).reaching(team).contains(later), "Without All nothing is added")
    }

    /// A new chat starts on All, as the desktop's `defaultCredentialAccess` (#4940): both flags on the
    /// wire and every usable one ticked, Resend and Trello included.
    private static func defaultsAreAll() {
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"m1","label":"M1","available":true}],"awsRoles":[{"roleId":"aws","accountId":"123"}],"resendIntegrations":[{"integrationId":"mail","label":"Mail"}],"trelloIntegrations":[{"integrationId":"board","label":"Board"}]}"#)!)
        var defaults = CredentialSelection()
        defaults.selectDefaults(in: catalog)
        let wire = defaults.json
        #expect(wire["allCredentials"] == .bool(true), "default allCredentials: \(String(describing: wire["allCredentials"]))")
        #expect(wire["allDevices"] == .bool(true), "default allDevices: \(String(describing: wire["allDevices"]))")
        #expect(wire["resendIntegrationIds"]?.arrayValue?.compactMap(\.stringValue) == ["mail"],
                     "default resendIntegrationIds: \(String(describing: wire["resendIntegrationIds"]))")
        #expect(wire["trelloIntegrationIds"]?.arrayValue?.compactMap(\.stringValue) == ["board"],
                     "default trelloIntegrationIds: \(String(describing: wire["trelloIntegrationIds"]))")
        #expect(wire["awsRoleIds"]?.arrayValue?.compactMap(\.stringValue) == ["aws"])
        #expect(wire["deviceIds"]?.arrayValue?.compactMap(\.stringValue) == ["m1"])
        // A team with nothing connected yet still starts on All, so a credential added later is in.
        var empty = CredentialSelection()
        empty.selectDefaults(in: CredentialCatalog(json: .object([:])))
        #expect(!empty.isBlank, "an empty team's default is still All")
    }

    /// Unticking a row or Clear all turns that scope's All off, so the server stores the narrowed list
    /// instead of filling it back in; ticking one keeps All. A stored All reads back as All.
    private static func narrowingTurnsAllOff() {
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"m1","label":"M1","available":true}],"awsRoles":[{"roleId":"aws","accountId":"123"},{"roleId":"later","accountId":"456"}]}"#)!)
        let aws = catalog.allItems.first { $0.id == "aws" }!
        let later = catalog.allItems.first { $0.id == "later" }!
        let mac = catalog.allItems.first { $0.id == "m1" }!
        let stored = CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":["aws"],"deviceIds":["m1"],"allCredentials":true,"allDevices":true}"#)!)
        #expect(stored.json["allCredentials"] == .bool(true) && stored.json["allDevices"] == .bool(true), "a stored All is sent back as All")
        var added = stored
        added.toggle(later)
        #expect(added.json["allCredentials"] == .bool(true), "ticking one keeps All")
        var narrowed = stored
        narrowed.toggle(aws)
        #expect(narrowed.json["allCredentials"] == nil,
                     "unticking a credential turns allCredentials off: \(String(describing: narrowed.json["allCredentials"]))")
        #expect(narrowed.json["allDevices"] == .bool(true), "unticking a credential keeps allDevices")
        var noComputer = stored
        noComputer.toggle(mac)
        #expect(noComputer.json["allDevices"] == nil, "unticking a computer turns allDevices off")
        #expect(noComputer.json["allCredentials"] == .bool(true), "unticking a computer keeps allCredentials")
        var cleared = stored
        cleared.clearAll(scope: .devices)
        #expect(cleared.json["allDevices"] == nil && cleared.json["allCredentials"] == .bool(true))
        cleared.clearAll(scope: .credentials)
        #expect(cleared.json["allCredentials"] == nil)
        var none = stored
        none.clearAll()
        #expect(none.json["allCredentials"] == nil && none.json["allDevices"] == nil)
    }

    private struct LoadFailed: Error {}

    /// Nothing is ready until the first load lands; it then applies the
    /// defaults, and a later refresh keeps a deliberate empty choice.
    private static func draftWaitsForTheCatalog(_ catalog: CredentialCatalog) {
        var draft = CredentialDraft()
        let load = draft.begin()
        #expect(!draft.isReady && draft.selection.isEmpty)
        draft.finish(load, with: .success(catalog))
        #expect(draft.isReady && draft.selection.ids["awsRoleIds"] == ["aws"])
        draft.selection.clearAll()
        draft.finish(draft.begin(), with: .success(catalog))
        #expect(draft.selection.isEmpty, "A refresh must not re-tick what the user cleared")

        var failed = CredentialDraft()
        failed.finish(failed.begin(), with: .failure(LoadFailed()))
        #expect(failed.isReady && failed.catalog == nil && failed.error != nil)
    }

    /// Out-of-order completions and team switches (A -> B -> A) drop the older result.
    private static func draftDropsStaleResults(_ catalog: CredentialCatalog) {
        let other = CredentialCatalog(json: JSONValue.parse(#"{"awsRoles":[{"roleId":"other","accountId":"9"}]}"#)!)
        var draft = CredentialDraft()
        let older = draft.begin()
        let newer = draft.begin()
        draft.finish(newer, with: .success(catalog))
        draft.finish(older, with: .success(other))
        draft.finish(older, with: .failure(LoadFailed()))
        #expect(draft.catalog == catalog && draft.error == nil)

        var team = CredentialDraft()
        let teamA = team.begin()
        team.reset()
        let teamB = team.begin()
        team.reset()
        let teamAAgain = team.begin()
        team.finish(teamA, with: .success(other))
        team.finish(teamB, with: .success(other))
        #expect(!team.isReady, "Results for an earlier team must not fill this one")
        team.finish(teamAAgain, with: .success(catalog))
        #expect(team.selection.ids["awsRoleIds"] == ["aws"])
    }

    private static func aStoredSelectionSendsOnlyItsKinds() {
        let personal = CredentialCatalog(json: JSONValue.parse(#"{"personalCredentials":[{"provider":"github","login":"octocat"}]}"#)!)
        // No GitHub key: every installation. [] is none, null is unset, a string is malformed.
        var stored = CredentialSelection(json: JSONValue.parse(
            #"{"awsRoleIds":["aws"],"gitlabBindingIds":[],"notionIntegrationIds":null,"grafanaInstanceIds":"bogus"}"#)!)
        stored.toggle(personal.allItems[0])
        let sent = stored.json.objectValue ?? [:]
        // An unset kind stays unset rather than revoked as []; the empty one stays empty.
        #expect(Set(sent.keys) == ["awsRoleIds", "gitlabBindingIds", "grafanaInstanceIds", "personalCredentialIds"])
        #expect(sent["gitlabBindingIds"]?.arrayValue?.isEmpty == true)
        // Malformed fails closed: sent as none, never left out to mean "all".
        #expect(sent["grafanaInstanceIds"]?.arrayValue?.isEmpty == true)
        // Nothing stored is still stored: only what changed is sent.
        var none = CredentialSelection(json: .object([:]))
        none.toggle(personal.allItems[0])
        #expect(Set((none.json.objectValue ?? [:]).keys) == ["personalCredentialIds"])
        // A new conversation still states every kind.
        #expect(CredentialSelection().json.objectValue?["githubInstallationIds"]?.arrayValue?.isEmpty == true)
        anUnsetTeamWideKindIsShownInFull()
    }

    /// What `nuphos_ask` stores leaves GitHub unset, which the server reads as every installation (#4034).
    private static func anUnsetTeamWideKindIsShownInFull() {
        let team = CredentialCatalog(json: JSONValue.parse(
            #"{"awsRoles":[{"roleId":"aws","accountId":"1"},{"roleId":"aws2","accountId":"2"}],"githubInstallations":[{"installationId":"166","accountLogin":"o"},{"installationId":"177","accountLogin":"p"}]}"#)!)
        let github = team.allItems.filter { $0.provider.selectionKey == "githubInstallationIds" }
        let aws2 = team.allItems.first { $0.id == "aws2" }!
        let asked = CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":["aws"]}"#)!)
        var shown = asked.reaching(team)
        #expect(github.allSatisfy(shown.contains), "An unset GitHub key reaches every installation")
        #expect(!shown.contains(aws2), "Other kinds show only what is stored")
        #expect(asked.reaching(nil) == asked, "Nothing to fill before the catalog loads")
        // Only empty lists stored: GitHub is still unset, so still every installation.
        let emptyAWS = CredentialSelection(json: JSONValue.parse(#"{"awsRoleIds":[]}"#)!).reaching(team)
        #expect(github.allSatisfy(emptyAWS.contains), "An unset GitHub key beside an empty list reaches every installation")
        // Unticking one installation stores the rest as a list.
        shown.toggle(github[0])
        #expect(shown.json["githubInstallationIds"]?.arrayValue?.compactMap(\.stringValue) == ["177"])
        // An explicit empty list is none, and a new conversation keeps its own defaults.
        let none = CredentialSelection(json: JSONValue.parse(#"{"githubInstallationIds":[]}"#)!)
        #expect(!github.contains(where: none.reaching(team).contains))
        #expect(CredentialSelection().reaching(team) == CredentialSelection())
    }

    /// Monid, from the plan and from the team's own key: ticked as the server reads the selection,
    /// and an explicit empty list once turned off, since a missing key means the plan's is on.
    private static func monidIsListedAndCanBeTurnedOff() {
        let team = CredentialCatalog(json: JSONValue.parse(
            #"{"awsRoles":[{"roleId":"aws","accountId":"1"}],"managedConnectors":[{"id":"monid","label":"Monid","status":"included","includedUsd":5,"spentUsd":0.42}],"monidIntegrations":[{"integrationId":"own","label":"Acme Monid","vaultItemName":"Monid key"}]}"#)!)
        #expect(team.sections.map(\.provider.title) == ["AWS", "Monid", "Monid"])
        guard let included = team.allItems.first(where: { $0.id == "monid" }), let own = team.allItems.first(where: { $0.id == "own" }) else {
            Issue.record("Monid is missing from the credential list")
            return
        }
        #expect(included.provider.logo == "logo-monid" && own.provider.logo == "logo-monid")
        #expect(included.detail == "Included · \(0.42.formatted(.currency(code: "USD"))) / \(5.0.formatted(.currency(code: "USD")))")
        #expect(own.label == "Acme Monid" && own.detail == "Vault · Monid key")
        let spent = CredentialCatalog(json: JSONValue.parse(
            #"{"managedConnectors":[{"id":"monid","label":"Monid","status":"exhausted","includedUsd":5,"spentUsd":5}]}"#)!)
        #expect(spent.allItems.first?.detail == "Included · Limit reached")
        // A question asking for Monid takes either.
        #expect(team.answering(["monid"]).allItems.map(\.id) == ["monid", "own"])
        #expect(team.answering(["aws"]).allItems.map(\.id) == ["aws"])

        func shown(_ stored: String) -> CredentialSelection { CredentialSelection(json: JSONValue.parse(stored)!).reaching(team) }
        func sent(_ selection: CredentialSelection) -> [String]? {
            selection.json["managedConnectorIds"]?.arrayValue?.compactMap(\.stringValue)
        }
        // Only a missing key is all, and only for the plan's; null and [] are none.
        let unset = shown(#"{"awsRoleIds":["aws"]}"#)
        #expect(unset.contains(included) && !unset.contains(own))
        for none in ["null", "[]"] {
            let selection = shown(#"{"awsRoleIds":["aws"],"managedConnectorIds":\#(none)}"#)
            #expect(!selection.contains(included), "\(none) shows Monid unticked")
            #expect(sent(selection) == [], "\(none) stays none")
        }
        // Unticked or cleared, it is sent as none rather than left out.
        var unticked = unset
        unticked.toggle(included)
        #expect(sent(unticked) == [])
        var cleared = unset
        cleared.clearAll(scope: .credentials)
        #expect(sent(cleared) == [])
        // A new conversation starts with both, as on the desktop.
        var fresh = CredentialSelection()
        fresh.selectDefaults(in: team)
        #expect(sent(fresh) == ["monid"])
        #expect(fresh.json["monidIntegrationIds"]?.arrayValue?.compactMap(\.stringValue) == ["own"])
    }
}
