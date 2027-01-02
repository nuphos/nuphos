package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialDraft
import ai.nuphos.android.model.CredentialSelection
import org.junit.Assert.*
import org.junit.Test
import java.util.Locale

class CredentialDraftTest {
    private fun catalog(text: String) = CredentialCatalog(JsonValue.parse(text)!!, CredentialCatalog.NEW_CONVERSATION_PROVIDERS)
    private val mixed = catalog("""{
        "awsRoles":[{"roleId":"cloud"}],
        "devices":[{"deviceId":"online","available":true},{"deviceId":"legacy"},{"deviceId":"offline","available":false}],
        "resendIntegrations":[{"integrationId":"mail"}],
        "githubInstallations":[{"installationId":"github","accountLogin":"fixture"}],
        "posthogIntegrations":[{"integrationId":"analytics"}]
    }""")
    private fun loaded(catalog: CredentialCatalog = mixed): CredentialDraft {
        val pending = CredentialDraft().begin()
        return pending.finish(pending.request, Result.success(catalog))
    }
    private fun CredentialDraft.refresh(catalog: CredentialCatalog): CredentialDraft {
        val pending = begin()
        return pending.finish(pending.request, Result.success(catalog))
    }

    @Test fun firstSuccessStartsOnAllWithEveryUsableOneAndIsReady() {
        assertFalse(CredentialDraft().isReady)
        val draft = loaded()
        assertTrue(draft.isReady)
        assertEquals(setOf("online", "legacy"), draft.selection.ids["deviceIds"])
        assertEquals(setOf("cloud"), draft.selection.ids["awsRoleIds"])
        assertEquals(setOf("github"), draft.selection.ids["githubInstallationIds"])
        assertEquals(setOf("analytics"), draft.selection.ids["posthogIntegrationIds"])
        // All, as the desktop's defaultCredentialAccess (#4940): Resend included, and both flags on the wire.
        assertEquals(setOf("mail"), draft.selection.ids["resendIntegrationIds"])
        assertEquals(JsonValue.Bool(true), draft.selection.json["allCredentials"])
        assertEquals(JsonValue.Bool(true), draft.selection.json["allDevices"])
    }

    @Test fun removedProviderKeysFromAnOlderServerAndSelectionAreIgnored() {
        val old = catalog("""{"zeaburProviders":[{"zeaburId":"z","name":"Old","kind":"user"}],"awsRoles":[{"roleId":"cloud"}]}""")
        assertEquals(listOf("cloud"), old.allItems.map { it.id })
        // Left out of what is sent, so the server keeps it as stored.
        val sent = CredentialSelection(JsonValue.parse("""{"zeaburIds":["z"],"awsRoleIds":["cloud"]}""")!!).json
        assertNull(sent["zeaburIds"])
        assertEquals(JsonValue.arr(JsonValue.Str("cloud")), sent["awsRoleIds"])
    }

    @Test fun everyIosProviderIsSelectedAndSerializedUsingItsOwnIdentifierKey() {
        val providers = CredentialCatalog.NEW_CONVERSATION_PROVIDERS
        val all = CredentialCatalog(JsonValue.Obj(providers.associate {
            it.optionsKey to JsonValue.arr(JsonValue.obj(it.idKey to JsonValue.Str("id-${it.optionsKey}")))
        }), providers)
        val selection = loaded(all).selection
        assertEquals(38, providers.size)
        providers.forEach {
            // Every kind, Resend, Trello and the member's own credentials included, as on the desktop (#4028, #4940).
            assertEquals(setOf("id-${it.optionsKey}"), selection.ids[it.selectionKey])
            assertEquals(selection.ids[it.selectionKey].orEmpty().sorted(), selection.json[it.selectionKey]!!.arrayValue!!.map { value -> value.stringValue })
        }
    }

    @Test fun huaweiCloudAccountsAreListedAndSelectedLikeIos() {
        val provider = CredentialCatalog.NEW_CONVERSATION_PROVIDERS.single { it.optionsKey == "huaweiAccounts" }
        assertEquals("huaweiAccountIds", provider.selectionKey)
        assertEquals("Huawei Cloud", provider.title)
        assertEquals("accountId", provider.idKey)
        assertEquals(listOf("label"), provider.labelKeys)
        assertEquals(listOf("domainId"), provider.detailKeys)
        assertEquals(provider.selectionKey, CredentialCatalog.CONNECT_KEYS["huawei"])
        val huawei = catalog("""{"huaweiAccounts":[{"accountId":"hw","label":"ken","domainId":"d1"}]}""")
        assertEquals("Huawei Cloud", huawei.sections.single().provider.title)
        assertEquals(setOf("hw"), loaded(huawei).selection.ids["huaweiAccountIds"])
    }

    @Test fun refreshPrunesRemovedCredentialsButNeverAddsNewOrDeselectedOnes() {
        val initial = loaded()
        val cloud = mixed.allItems.first { it.id == "cloud" }
        val edited = initial.copy(selection = initial.selection.toggle(cloud))
        val fresh = catalog("""{"awsRoles":[{"roleId":"cloud"},{"roleId":"added"}],"devices":[{"deviceId":"online"}]}""")
        val refreshed = edited.refresh(fresh)
        assertTrue(refreshed.selection.ids["awsRoleIds"]!!.isEmpty())
        assertEquals(setOf("online"), refreshed.selection.ids["deviceIds"])
        assertTrue(refreshed.selection.ids["githubInstallationIds"]!!.isEmpty())
    }

    @Test fun manualDeselectionDuringAnInFlightRefreshIsNotOverwritten() {
        val pending = loaded().begin()
        val edited = pending.copy(selection = CredentialSelection(newConversation = true))
        assertTrue(edited.finish(pending.request, Result.success(mixed)).selection.isEmpty)
    }

    @Test fun selectedDeviceGoingOfflineStaysSelectedForExplicitRemoval() {
        val refreshed = loaded().refresh(catalog("""{"devices":[{"deviceId":"online","available":false},{"deviceId":"offline","available":true}]}"""))
        assertEquals(setOf("online"), refreshed.selection.ids["deviceIds"])
        assertTrue(refreshed.catalog!!.allItems.first { it.id == "online" }.unavailable)
    }

    @Test fun resendOptOutSurvivesRefreshButNotAnotherTeamOrLaunch() {
        val initial = loaded()
        val mail = mixed.allItems.first { it.id == "mail" }
        val edited = initial.copy(selection = initial.selection.toggle(mail))
        assertTrue(edited.refresh(mixed).selection.ids["resendIntegrationIds"]!!.isEmpty())
        assertEquals(setOf("mail"), edited.reset().refresh(mixed).selection.ids["resendIntegrationIds"])
        assertEquals(setOf("mail"), loaded().selection.ids["resendIntegrationIds"])
    }

    @Test fun anEmptyTeamStillStartsOnAllSoLaterCredentialsAreIn() {
        val wire = loaded(CredentialCatalog(emptyList())).selection.json
        assertEquals(JsonValue.Bool(true), wire["allCredentials"])
        assertEquals(JsonValue.Bool(true), wire["allDevices"])
    }

    @Test fun narrowingTurnsThatScopesAllOffAndAddingKeepsIt() {
        val stored = CredentialSelection(JsonValue.parse(
            """{"awsRoleIds":["cloud"],"deviceIds":["online"],"allCredentials":true,"allDevices":true}""")!!)
        // A stored All is sent back as All.
        assertEquals(JsonValue.Bool(true), stored.json["allCredentials"])
        assertEquals(JsonValue.Bool(true), stored.json["allDevices"])
        val cloud = mixed.allItems.single { it.id == "cloud" }
        val online = mixed.allItems.single { it.id == "online" }
        val mail = mixed.allItems.single { it.id == "mail" }
        assertEquals(JsonValue.Bool(true), stored.toggle(mail).json["allCredentials"])
        val narrowed = stored.toggle(cloud).json
        assertNull(narrowed["allCredentials"])
        assertEquals(JsonValue.Bool(true), narrowed["allDevices"])
        val noComputer = stored.toggle(online).json
        assertNull(noComputer["allDevices"])
        assertEquals(JsonValue.Bool(true), noComputer["allCredentials"])
        assertNull(stored.clearComputers().json["allDevices"])
        assertEquals(JsonValue.Bool(true), stored.clearComputers().json["allCredentials"])
        assertEquals(JsonValue.Bool(true), stored.selectAllComputers(mixed).json["allDevices"])
    }

    // Robinhood needs an explicit choice, as on the desktop and the server: with All on, the server takes a
    // listed one as chosen by hand, so no default, All or unset kind may add it.
    private val own = catalog("""{"personalCredentials":[{"provider":"github","login":"octocat"},{"provider":"robinhood","login":"trader-demo"}]}""")
    private fun sentOwn(selection: CredentialSelection) =
        selection.json["personalCredentialIds"]?.arrayValue?.mapNotNull { it.stringValue }

    @Test fun aNewChatsDefaultsLeaveRobinhoodOut() {
        assertEquals(listOf("github"), sentOwn(loaded(own).selection))
    }

    @Test fun theAllSwitchLeavesRobinhoodOut() {
        assertEquals(listOf("github"), sentOwn(CredentialSelection(newConversation = true).setAll(true, own, devices = false)))
    }

    @Test fun aStoredAllOrUnsetKindDoesNotShowRobinhoodTicked() {
        fun shown(stored: String) = CredentialSelection(JsonValue.parse(stored)!!).reaching(own).ids["personalCredentialIds"]
        assertEquals(setOf("github"), shown("""{"allCredentials":true}"""))
        assertEquals(setOf("github"), shown("""{"awsRoleIds":[]}"""))
    }

    @Test fun robinhoodTickedByHandIsSentAndStaysThroughAllAndAReload() {
        val robinhood = own.allItems.single { it.id == "robinhood" }
        val ticked = CredentialSelection(newConversation = true).toggle(robinhood)
            .setAll(true, own, devices = false).setAll(false, own, devices = false).setAll(true, own, devices = false)
        assertEquals(listOf("github", "robinhood"), sentOwn(ticked))
        assertEquals(JsonValue.Bool(true), ticked.json["allCredentials"])
        assertEquals(setOf("github", "robinhood"), CredentialSelection(ticked.json).reaching(own).ids["personalCredentialIds"])
        assertEquals(listOf("github"), sentOwn(ticked.toggle(robinhood)))
    }

    @Test fun clearAllDoesNotReapplyDefaultsOnRefresh() {
        assertTrue(loaded().copy(selection = CredentialSelection()).refresh(mixed).selection.isEmpty)
    }

    @Test fun deselectedAndAbsentNewProvidersStayExplicitlyEmptyOnTheWire() {
        val draft = loaded().copy(selection = CredentialSelection(newConversation = true))
        val wire = draft.refresh(mixed).selection.json
        assertEquals(CredentialCatalog.NEW_CONVERSATION_PROVIDERS.map { it.selectionKey }.toSet(), wire.objectValue!!.keys)
        assertTrue(wire.objectValue!!.values.all { it.arrayValue!!.isEmpty() })
        assertNull(wire["allCredentials"])
    }

    @Test fun successfulEmptyCatalogIsReadyAndLaterRefreshOnlyPrunes() {
        val empty = loaded(CredentialCatalog(emptyList()))
        assertTrue(empty.isReady)
        assertTrue(empty.refresh(mixed).selection.isEmpty)
    }

    @Test fun firstFailureAllowsSendAndRetrySuccessStillAppliesDefaults() {
        val pending = CredentialDraft().begin()
        val failed = pending.finish(pending.request, Result.failure(IllegalStateException("synthetic failure")))
        assertTrue(failed.isReady)
        assertEquals("synthetic failure", failed.error)
        assertNull(failed.catalog)
        val retried = failed.refresh(mixed)
        assertNull(retried.error)
        assertEquals(loaded().selection, retried.selection)
    }

    @Test fun failedRefreshPreservesLastSuccessfulCatalogAndManualSelection() {
        val selected = loaded().copy(selection = CredentialSelection())
        val pending = selected.begin()
        val failed = pending.finish(pending.request, Result.failure(IllegalStateException()))
        assertEquals(selected.catalog, failed.catalog)
        assertEquals(selected.selection, failed.selection)
        assertTrue(failed.isReady)
        assertNotNull(failed.error)
    }

    @Test fun reboundConnectorReplacesTheStaleIdWithoutAutoSelectingIt() {
        val before = catalog("""{"githubInstallations":[{"installationId":"install-a","accountLogin":"fixture"}],"devices":[{"deviceId":"online"}]}""")
        val after = catalog("""{"githubInstallations":[{"installationId":"install-b","accountLogin":"fixture"}],"devices":[{"deviceId":"online"}]}""")
        val initial = loaded(before)
        assertEquals(setOf("install-a"), initial.selection.ids["githubInstallationIds"])
        val pending = initial.begin()
        // The cached list and selection stay visible while the refresh is in flight.
        assertSame(initial.catalog, pending.catalog)
        assertEquals(initial.selection, pending.selection)
        val refreshed = pending.finish(pending.request, Result.success(after))
        assertEquals(listOf("install-b"), refreshed.catalog!!.allItems.filter { it.provider.optionsKey == "githubInstallations" }.map { it.id })
        assertTrue(refreshed.selection.ids["githubInstallationIds"]!!.isEmpty())
        assertEquals(setOf("online"), refreshed.selection.ids["deviceIds"])
        val replacement = after.allItems.first { it.id == "install-b" }
        assertEquals(setOf("install-b"), refreshed.selection.toggle(replacement).ids["githubInstallationIds"])
    }

    @Test fun failedForcedRefreshKeepsCachedListAndReopeningRecovers() {
        val after = catalog("""{"githubInstallations":[{"installationId":"install-b","accountLogin":"fixture"}]}""")
        val initial = loaded(catalog("""{"githubInstallations":[{"installationId":"install-a","accountLogin":"fixture"}]}"""))
        val pending = initial.begin()
        val failed = pending.finish(pending.request, Result.failure(IllegalStateException("unavailable")))
        assertSame(initial.catalog, failed.catalog)
        assertEquals(initial.selection, failed.selection)
        val reopened = failed.refresh(after)
        assertNull(reopened.error)
        assertEquals(setOf("install-b"), reopened.catalog!!.allItems.map { it.id }.toSet())
        assertTrue(reopened.selection.ids["githubInstallationIds"]!!.isEmpty())
    }

    @Test fun anEarlierResultShowsWhenANewerRequestNeverFinishes() {
        // #2580: the newer request is cancelled (the sheet closed, or its caller left the screen),
        // so the earlier one's result is the only one that will ever arrive.
        val first = CredentialDraft().begin()
        val second = first.begin()
        assertTrue(second.finish(first.request, Result.success(mixed)).isReady)
        assertTrue(second.finish(first.request, Result.failure(IllegalStateException("unavailable"))).isReady)
    }

    @Test fun anOlderResultNeverReplacesANewerOne() {
        val first = CredentialDraft().begin()
        val second = first.begin()
        val fresh = second.finish(second.request, Result.success(mixed))
        assertTrue(fresh.isReady)
        assertSame(fresh, fresh.finish(first.request, Result.success(catalog("""{"devices":[]}"""))))
        assertSame(fresh, fresh.finish(first.request, Result.failure(IllegalStateException("stale"))))
    }

    @Test fun resetOrphansRequestsAcrossTeamSwitchIncludingAwayAndBack() {
        val pending = loaded().begin()
        val reset = pending.reset().reset()
        assertFalse(reset.isReady)
        assertTrue(reset.selection.isEmpty)
        assertNull(reset.catalog)
        assertNull(reset.error)
        assertSame(reset, reset.finish(pending.request, Result.success(mixed)))
        assertSame(reset, reset.finish(pending.request, Result.failure(IllegalStateException("stale"))))
        assertEquals(loaded().selection, reset.refresh(mixed).selection)
    }

    @Test fun existingConversationWireKeysAndSelectionAreUnchangedByNewDraftLoads() {
        val existing = CredentialSelection(JsonValue.parse("""{"awsRoleIds":["stored"],"deviceIds":["offline"],"resendIntegrationIds":["mail"]}""")!!)
        val before = existing.json
        loaded().refresh(mixed).reset()
        assertEquals(before, existing.json)
        // Only the kinds it had: an unset GitHub stays unset, meaning every installation.
        assertEquals(setOf("awsRoleIds", "deviceIds", "resendIntegrationIds"), before.objectValue!!.keys)
        assertNull(before["githubInstallationIds"])
        assertEquals(setOf("mail"), existing.ids["resendIntegrationIds"])
    }

    @Test fun anExistingConversationKeepsAndChangesTheNewerKinds() {
        val existing = CredentialSelection(JsonValue.parse("""{"awsRoleIds":["stored"],"githubInstallationIds":["github"]}""")!!)
        // Read, not dropped: its GitHub installation shows ticked in the picker.
        assertEquals(setOf("github"), existing.ids["githubInstallationIds"])
        val github = mixed.allItems.single { it.id == "github" }
        val cleared = existing.toggle(github)
        assertEquals(emptyList<JsonValue>(), cleared.json["githubInstallationIds"]?.arrayValue)
        assertEquals(setOf("awsRoleIds", "githubInstallationIds"), cleared.json.objectValue!!.keys)
        // One that never set PostHog gains it as an explicit list, and nothing else unset is sent.
        val posthog = CredentialSelection(JsonValue.Obj(emptyMap())).toggle(mixed.allItems.single { it.id == "analytics" })
        assertEquals(setOf("posthogIntegrationIds"), posthog.json.objectValue!!.keys)
    }

    private val monid = catalog("""{
        "awsRoles":[{"roleId":"cloud"}],
        "managedConnectors":[{"id":"monid","label":"Monid","status":"included","includedUsd":5,"spentUsd":0.42}],
        "monidIntegrations":[{"integrationId":"own","label":"Acme Monid","vaultItemName":"Monid key"}]
    }""")
    private fun shownMonid(stored: String) = CredentialSelection(JsonValue.parse(stored)!!).reaching(monid)
    private fun sentMonid(selection: CredentialSelection) =
        selection.json["managedConnectorIds"]?.arrayValue?.map { it.stringValue }

    @Test fun monidIsListedWithItsBudgetAndItsVaultKey() {
        assertEquals(listOf("cloud" to "AWS", "monid" to "Monid", "own" to "Monid"), monid.allItems.map { it.id to it.provider.title })
        val locale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            val rows = catalog("""{
                "managedConnectors":[{"id":"monid","label":"Monid","status":"included","includedUsd":5,"spentUsd":0.42},
                    {"id":"spent","label":"Monid","status":"exhausted","includedUsd":5,"spentUsd":5}],
                "monidIntegrations":[{"integrationId":"own","label":"Acme Monid","vaultItemName":"Monid key"}]
            }""").allItems
            assertEquals(listOf("Included · $0.42 / $5.00", "Included · Limit reached", "Vault · Monid key"), rows.map { it.detail })
        } finally { Locale.setDefault(locale) }
    }

    @Test fun aMonidQuestionTakesTheIncludedOneOrTheTeamsOwnKey() {
        assertEquals(listOf("monid", "own"), monid.answering(listOf("monid")).allItems.map { it.id })
        assertEquals(listOf("cloud"), monid.answering(listOf("aws")).allItems.map { it.id })
    }

    @Test fun onlyAMissingManagedConnectorKeyShowsMonidTicked() {
        val unset = shownMonid("""{"awsRoleIds":["cloud"]}""")
        assertEquals(setOf("monid"), unset.ids["managedConnectorIds"])
        assertNull("The team's own key is never on by itself", unset.ids["monidIntegrationIds"])
        for (none in listOf("null", "[]")) {
            val selection = shownMonid("""{"awsRoleIds":["cloud"],"managedConnectorIds":$none}""")
            assertTrue("$none shows Monid unticked", selection.ids["managedConnectorIds"].orEmpty().isEmpty())
            assertEquals("$none stays none", emptyList<String>(), sentMonid(selection))
        }
    }

    @Test fun untickingMonidSendsNoneAndANewChatStartsWithBoth() {
        val unset = shownMonid("""{"awsRoleIds":["cloud"]}""")
        assertEquals(listOf("cloud", "monid", "own"), monid.allItems.map { it.id })
        assertEquals(emptyList<String>(), sentMonid(unset.toggle(monid.allItems.single { it.id == "monid" })))
        val fresh = loaded(monid).selection
        assertEquals(listOf("monid"), sentMonid(fresh))
        assertEquals(setOf("own"), fresh.ids["monidIntegrationIds"])
    }
}
