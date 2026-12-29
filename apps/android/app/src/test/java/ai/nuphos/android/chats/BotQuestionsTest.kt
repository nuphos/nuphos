package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.AgentConversationsPage
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.BotQuestions
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.FormEntry
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.session.PersonalSignIn
import ai.nuphos.android.ui.chats.cardReplies
import ai.nuphos.android.ui.chats.isLongBody
import ai.nuphos.android.ui.chats.ownCredentialName
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class BotQuestionsTest {
    @Test fun anOwnCredentialCardNamesTheProviderNotItsId() {
        // The names the onboarding tour shows, as iOS `OnboardingConnectors`; an id the table lacks stays as sent.
        assertEquals(listOf("GitHub", "Linear", "Gmail", "Google Drive", "Google Calendar", "future-provider"),
            listOf("github", "linear", "gmail", "google-drive", "google-calendar", "future-provider").map(::ownCredentialName))
    }

    @Test fun setupPreferencesStayInChat() {
        val bot = AgentConversation(sessionId = "setup", title = "Setup", isOwner = true, botOnboarding = "active",
            inputRequests = listOf(InputRequest("purpose", "preference", "What should I own?", null, null)))
        assertTrue(BotQuestions.open(listOf(bot)).isEmpty())
        assertEquals(1, BotQuestions.under("setup", listOf(bot)).size)
        assertEquals(1, BotQuestions.open(listOf(bot.copy(botOnboarding = "completed"))).size)
    }

    private fun row(id: String, parent: String? = null, owner: Boolean = true, vararg asks: Pair<String, String>) =
        AgentConversation(sessionId = id, title = id, isOwner = owner, parentSessionId = parent,
            inputRequests = asks.map { (requestId, at) -> InputRequest(requestId, "approval", "Ship?", listOf("Yes", "No"), at) }
                .ifEmpty { null })

    // The pending listing: rows that ask, then every parent above them, which ask nothing.
    private val listing = listOf(
        row("canary", "rollout", true, "q-canary" to "2026-11-09T03:03:00Z"),
        row("docs", "bot-1", true, "q-docs" to "2026-11-09T03:01:00Z"),
        row("bot-1", null, true, "q-bot" to "2026-11-09T03:02:00Z"),
        row("rollout", "bot-1"),
    )

    @Test fun listsTheBotsQuestionsAtAnyDepthOldestFirst() {
        val questions = BotQuestions.under("bot-1", listing)
        assertEquals(listOf("q-docs", "q-bot", "q-canary"), questions.map { it.request.id })
        assertEquals(listOf("docs", "bot-1", "canary"), questions.map { it.sessionId })
        assertEquals("https://nuphos.ai/teams/t1/agent/canary", questions.last().link("t1"))
    }

    @Test fun aQuestionKeepsItsTasksRuntime() {
        // A Task has no face, so its question card shows this runtime's mark (#3988).
        val task = row("docs", "bot-1", true, "q-docs" to "a").copy(agentRuntime = "claude-code")
        assertEquals("claude-code", BotQuestions.under("bot-1", listOf(row("bot-1"), task)).single().runtime)
    }

    @Test fun leavesOutOtherBotsTeammatesAndLoops() {
        val rows = listOf(
            row("elsewhere", "other-bot", true, "q-1" to "a"),
            row("theirs", "bot-1", false, "q-2" to "b"),
            row("orphan", "unlisted", true, "q-3" to "c"),
            row("loop-a", "loop-b", true, "q-4" to "d"), row("loop-b", "loop-a"),
        )
        assertTrue(BotQuestions.under("bot-1", rows).isEmpty())
    }

    @Test fun inboxGroupsBySourceAndOrdersByNewestQuestion() {
        val bot = row("bot", null, true, "old" to "2026-11-09T03:01:00Z").copy(avatar = "05-rembrandt")
        val nested = row("nested", "parent", true, "new" to "2026-11-09T03:04:00Z")
        val parent = row("parent", "bot")
        val task = row("task", null, true, "middle" to "2026-11-09T03:03:00Z")
        val groups = BotQuestions.grouped(BotQuestions.open(listOf(nested, task, parent, bot)))

        assertEquals(listOf("bot", "task"), groups.map { it.first().sourceId })
        assertEquals(listOf(listOf("old", "new"), listOf("middle")), groups.map { group -> group.map { it.request.id } })
        assertNull(groups.last().single().sourceBot)
    }

    @Test fun inboxFallsBackToTheAskingTaskForCyclesAndParentsInAnotherTeam() {
        val cycle = row("cycle", "cycle-parent", true, "cycle-q" to "2026-11-09T03:01:00Z").copy(teamId = "here")
        val cycleParent = row("cycle-parent", "cycle").copy(teamId = "here")
        val foreignBot = row("foreign-bot").copy(teamId = "elsewhere", avatar = "05-rembrandt")
        val task = row("task", "foreign-bot", true, "task-q" to "2026-11-09T03:02:00Z").copy(teamId = "here")
        val groups = BotQuestions.grouped(BotQuestions.open(listOf(cycle, cycleParent, task, foreignBot)))

        assertEquals(listOf("task", "cycle"), groups.map { it.single().sourceId })
        assertTrue(groups.flatten().all { it.sourceBot == null })
    }

    @Test fun inboxInitialLoadFailureClearsAfterARefreshSucceeds() = runTest {
        val task = row("task", null, true, "q" to "2026-11-09T03:01:00Z")
        var unavailable = true
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            override suspend fun pending(): List<AgentConversation> {
                if (unavailable) error("Synthetic listing failure")
                return listOf(task)
            }
        })

        inbox.refresh()
        assertFalse(inbox.loaded)
        assertNotNull(inbox.loadFailure)

        unavailable = false
        inbox.refresh()
        assertTrue(inbox.loaded)
        assertNull(inbox.loadFailure)
        assertEquals("task:q", inbox.list.single().id)
    }

    @Test fun keepsTheBodyTheAgentWroteToDecideFrom() {
        val request = Http.json.decodeFromString(InputRequest.serializer(),
            """{"id":"q","question":"Direction OK?","body":"**Why:** see [#412](https://example.com/412)","status":"open"}""")
        assertEquals("**Why:** see [#412](https://example.com/412)", request.body)
        assertNull(Http.json.decodeFromString(InputRequest.serializer(), """{"id":"q","question":"Ship?"}""").body)
        // Up to four short lines show whole, as #2879 cuts the body; more collapses behind "Show more".
        assertFalse(isLongBody("One finding.\nA second.\nA third.\nA fourth."))
        assertTrue(isLongBody("1\n2\n3\n4\n5"))
        assertTrue(isLongBody("x".repeat(241)))
    }

    @Test fun decodesTheOpenRequestsOfAListRowAndAsksForThem() {
        val page = Http.json.decodeFromString(AgentConversationsPage.serializer(), """
            {"conversations":[{"sessionId":"canary","parentSessionId":"rollout","isOwner":true,
              "inputRequests":[{"id":"q-canary","category":"approval","question":"Ship?","options":["Yes"],
              "askedAt":"2026-11-09T03:03:00Z","status":"open"}]}],
             "parents":[{"sessionId":"rollout","parentSessionId":"bot-1","isOwner":true}],"nextCursor":null,"hasMore":false}
        """)
        assertEquals(listOf("canary:q-canary"), BotQuestions.under("bot-1", page.rows).map { it.id })
        val query = NuphosApi.conversationQuery("team", pendingDecision = true).toMap()
        assertEquals("true", query["pendingDecision"])
        assertNull(NuphosApi.conversationQuery("team").toMap()["pendingDecision"])
    }

    private class FakeTransport : ChannelSession.Transport {
        var pending = listOf<AgentConversation>()
        /** (session, what was said, request), and the body each answer sent. */
        val answers = mutableListOf<Triple<String, String, String>>()
        val bodies = mutableListOf<JsonValue>()
        var failAnswer = false
        var faces = """[{"id":"bot-1","name":"Release Lead","agent":{"avatar":"05"}}]"""
        var group = false
        /** What the backend names when it asks this Bot's questions here. */
        var questionsBot: String? = "bot-1"
        override suspend fun detail(tail: Int): AgentConversationDetail {
            val asked = questionsBot?.let { ""","questionsBotId":"$it"""" }.orEmpty()
            return Http.json.decodeFromString("""{"kind":"channel","title":"Release Lead","faces":$faces,"group":$group$asked,"messages":[]}""")
        }
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String) = TransferDownloadGroup(groupId, "2099-01-01T00:00:00Z", emptyList())
        override suspend fun upload(attachments: List<ComposerAttachment>) = "group"
        val posted = mutableListOf<Pair<String, String?>>()
        var failPost = false
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) {
            posted += text to replyTo
            if (failPost) throw NuphosApi.Failure.Http(500, "Synthetic post failure")
        }
        override suspend fun pending() = pending
        override suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) {
            val fields = (answer as JsonValue.Obj).value
            val said = (fields["choices"] as? JsonValue.Arr)?.value?.firstOrNull() ?: fields["text"]
            answers += Triple(sessionId, (said as? JsonValue.Str)?.value.orEmpty(), requestId)
            bodies += answer
            if (failAnswer) throw NuphosApi.Failure.Http(500, "Synthetic answer failure")
        }
    }

    @Test fun anAnswerGoesToTheAskingConversationAndHidesTheCard() = runTest {
        val transport = FakeTransport().apply { pending = listing }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        val canary = session.questions.single { it.sessionId == "canary" }
        session.answer(canary, "Yes", this)
        assertFalse(session.questions.any { it.id == canary.id })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(Triple("canary", "Yes", "q-canary")), transport.answers)
        // An option is sent as the choice; no message is posted.
        assertEquals(JsonValue.obj("choices" to JsonValue.Arr(listOf(JsonValue.Str("Yes")))), transport.bodies.single())
        assertTrue(transport.posted.isEmpty())
        // Until the listing drops it, an answered question stays hidden.
        session.refreshQuestions()
        assertFalse(session.questions.any { it.id == canary.id })
        transport.pending = listing.filter { it.sessionId != "canary" }
        session.refreshQuestions()
        assertEquals(listOf("q-docs", "q-bot"), session.questions.map { it.request.id })
    }

    @Test fun anIntegrationIsAnsweredByTheConversationsWholeSelection() = runTest {
        val saved = mutableListOf<Pair<String, JsonValue>>()
        var failSave = false
        val source = object : OpenQuestions.Source {
            override suspend fun credentials(sessionId: String) = JsonValue.parse(
                """{"githubInstallationIds":["166"],"awsRoleIds":["r1"],"futureIds":["kept-by-the-server"]}""")
            override suspend fun saveCredentials(sessionId: String, access: JsonValue) {
                if (failSave) throw NuphosApi.Failure.Http(403, "Not yours")
                saved += sessionId to access
            }
        }
        val inbox = OpenQuestions(source)
        val ask = BotQuestion("agent-ops", "Release ops", InputRequest("q-gh", "integration", "Select your GitHub", null))
        val stored = requireNotNull(inbox.storedSelection(ask))
        // As the store loads it for the picker.
        val catalog = CredentialCatalog(JsonValue.parse("""{"personalCredentials":[{"provider":"github","login":"octocat"}]}""")!!,
            CredentialCatalog.NEW_CONVERSATION_PROVIDERS)
        inbox.select(stored.toggle(catalog.allItems.single()), ask)
        // Everything it had, plus the member's own GitHub; a key this build does not know is left to the server.
        val sent = saved.single().second
        assertEquals("agent-ops", saved.single().first)
        assertEquals(listOf("166"), sent["githubInstallationIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertEquals(listOf("r1"), sent["awsRoleIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertEquals(listOf("github"), sent["personalCredentialIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertNull(sent["futureIds"])
        // Refused, say why on the card.
        failSave = true
        inbox.select(stored, ask)
        assertNotNull(inbox.failures[ask.id])
        // A new chat starts with the member's own credentials, as on the desktop (#4028).
        assertEquals(setOf("github"), CredentialSelection().selectDefaults(catalog).ids["personalCredentialIds"])
    }

    @Test fun aQuestionNamingTheMembersOwnGithubIsAnsweredByThatAlone() = runTest {
        fun ask(json: String) = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(json))
        val own = ask("""{"id":"q-own","category":"integration","question":"Your GitHub","credentials":[{"provider":"personal","id":"github"}]}""")
        assertEquals(listOf("github"), own.personalCredentials)
        assertTrue(own.connectable)
        // Any access answers plain providers; a mix, or a team credential named, gets no card here.
        assertTrue(ask("""{"id":"q","category":"integration","question":"GitHub","providers":["github"]}""").connectable)
        assertFalse(ask("""{"id":"q","category":"integration","question":"?","providers":["github"],"credentials":[{"provider":"personal","id":"github"}]}""").connectable)
        assertFalse(ask("""{"id":"q","category":"integration","question":"?","credentials":[{"provider":"github","id":"166"}]}""").connectable)

        val saved = mutableListOf<JsonValue>()
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            override suspend fun credentials(sessionId: String) = JsonValue.parse("""{"githubInstallationIds":["166"]}""")
            override suspend fun saveCredentials(sessionId: String, access: JsonValue) { saved += access }
        })
        // Credentials unreadable: said on the card, nothing saved.
        inbox.useOwn(listOf("github"), own, connected = null, signIn = noSignIn)
        assertTrue(saved.isEmpty())
        assertEquals("Couldn't load your credentials. Try again.", inbox.failures[own.id])
        // Connected: the conversation keeps its installation and gains the member's own GitHub, nothing else.
        inbox.useOwn(listOf("github"), own, connected = setOf("github"), signIn = noSignIn)
        assertEquals(listOf("166"), saved.single()["githubInstallationIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertEquals(listOf("github"), saved.single()["personalCredentialIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertNull(inbox.failures[own.id])
    }

    private val noSignIn: suspend (String) -> PersonalSignIn = { error("no sign-in expected for $it") }

    /** #5900: the member's own Gmail not connected yet is signed in to from the card, then the card is answered. */
    @Test fun anOwnCredentialNotConnectedYetIsSignedInToFromTheCard() = runTest {
        val own = BotQuestion("agent-mail", "Mail Helper", Http.json.decodeFromString<InputRequest>(
            """{"id":"q-gmail","category":"integration","question":"Your Gmail","credentials":[{"provider":"personal","id":"gmail"}]}"""))
        val saved = mutableListOf<JsonValue>()
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            override suspend fun credentials(sessionId: String) = JsonValue.parse("""{"gcpServiceAccountIds":["sa"]}""")
            override suspend fun saveCredentials(sessionId: String, access: JsonValue) { saved += access }
        })
        val signIns = mutableListOf<String>()

        // Closed without finishing: nothing saved, nothing said, the card stays to try again.
        inbox.useOwn(listOf("gmail"), own, connected = emptySet()) { signIns += it; PersonalSignIn.Cancelled }
        assertTrue(saved.isEmpty())
        assertNull(inbox.failures[own.id])
        // Refused: nothing saved, the card says why.
        inbox.useOwn(listOf("gmail"), own, connected = emptySet()) { signIns += it; PersonalSignIn.Failed("Sign-in was not confirmed.") }
        assertTrue(saved.isEmpty())
        assertEquals("Sign-in was not confirmed.", inbox.failures[own.id])
        // Signed in: the conversation keeps what it had and gains the member's own Gmail.
        inbox.useOwn(listOf("gmail"), own, connected = emptySet()) { signIns += it; PersonalSignIn.Saved }
        assertEquals(listOf("gmail", "gmail", "gmail"), signIns)
        assertEquals(listOf("sa"), saved.single()["gcpServiceAccountIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertEquals(listOf("gmail"), saved.single()["personalCredentialIds"]?.arrayValue?.mapNotNull { it.stringValue })
        assertNull(inbox.failures[own.id])
    }

    /** The server refuses an answer to a question that signs in to a custom MCP server, so the card offers none (#7519). */
    @Test fun aCustomMcpSignInTakesNoAnswerOnThePhone() {
        fun ask(rest: String, category: String = "integration") = BotQuestion("agent-docs", "Docs Bot", Http.json.decodeFromString<InputRequest>(
            """{"id":"q","category":"$category","question":"Sign in to Acme Docs"$rest}"""))
        val mcp = ""","credentials":[{"provider":"mcp","id":"64b000000000000000007519"}]"""
        val mixed = ""","credentials":[{"provider":"personal","id":"github"},{"provider":"mcp","id":"64b000000000000000007519"}]"""
        for (rest in listOf(mcp, mixed, mcp + ""","options":["Signed in","Not now"]""",
            mcp + ""","options":["A","B"],"multiSelect":true""",
            mcp + ""","questions":[{"question":"A?","options":["1","2"]}]""")) {
            val question = ask(rest)
            assertFalse("a text box shows for $rest", question.typed)
            assertNull("option buttons show for $rest", cardReplies(question))
            assertNull("a form shows for $rest", question.form)
            assertFalse("a credential picker shows for $rest", question.connectable)
        }
        // Only an integration question is refused: any other category keeps its words.
        assertTrue(ask(mcp, category = "preference").typed)
    }

    @Test fun anIntegrationNamingNoProviderTakesWordsAndItsPickerOffersOnlyWhatAnswersIt() = runTest {
        fun ask(json: String) = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(json))
        // Naming no provider, it is answered in words, never by a picker no selection can answer it from.
        val unnamed = ask("""{"id":"q","category":"integration","question":"Play Console?"}""")
        assertFalse(unnamed.connectable)
        assertTrue(unnamed.typed)
        assertEquals(emptyList<Pair<String, String>>(), cardReplies(unnamed))
        assertFalse(ask("""{"id":"q","category":"integration","question":"?","providers":[]}""").connectable)
        val gcp = ask("""{"id":"q-gcp","category":"integration","question":"GCP?","providers":["gcp"]}""")
        assertFalse(gcp.typed)
        // The picker: the providers' kinds and the member's own of that name, nothing else.
        val team = CredentialCatalog(JsonValue.parse(
            """{"awsRoles":[{"roleId":"aws","accountId":"1"}],"gcpServiceAccounts":[{"serviceAccountId":"sa","projectId":"p"}],""" +
                """"githubInstallations":[{"installationId":"166","accountLogin":"o"}],"personalCredentials":[{"provider":"github","login":"octocat"}]}""")!!,
            CredentialCatalog.NEW_CONVERSATION_PROVIDERS)
        assertEquals(listOf("sa"), team.answering(listOf("gcp")).allItems.map { it.id })
        assertEquals(setOf("166", "github"), team.answering(listOf("github")).allItems.map { it.id }.toSet())
        assertTrue(team.answering(listOf("play-console")).isEmpty)
        assertEquals(4, team.answering(null).allItems.size)
        // A save the server does not answer it with says so on the card.
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            override suspend fun pending() = listOf(AgentConversation(sessionId = "agent-ops", title = "Release ops",
                isOwner = true, inputRequests = listOf(gcp.request)))
        })
        inbox.select(CredentialSelection(), gcp)
        assertEquals("The selection adds no credential this question asks for.", inbox.failures[gcp.id])
    }

    @Test fun aSecretQuestionCarriesItsSecureInputCardsPart() {
        val key = BotQuestion("agent-ops", "Release ops", InputRequest("q-key", "credential", "Paste the key", secretName = "API_KEY"))
        assertEquals("API_KEY", key.secretPart?.secretRequest?.name)
        assertEquals("q-key", key.secretPart?.decisionRequestId)
        // A sign-in status card names no secret: answered with its options instead.
        assertNull(BotQuestion("s", "t", InputRequest("q", "credential", "Signed in?", listOf("Signed in"))).secretPart)
    }

    @Test fun aSecretSealedForAConnectorKeepsItOnItsCard() {
        fun ask(json: String) = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(json))
        val sealed = ask("""{"id":"q","category":"credential","question":"Connecting the MCP server needs its API key.","secretName":"MCP_API_KEY","forConnector":true}""")
        assertEquals(true, sealed.secretPart?.secretRequest?.forConnector)
        assertEquals(false, ask("""{"id":"q","category":"credential","question":"Paste the key","secretName":"API_KEY"}""").secretPart?.secretRequest?.forConnector)
    }

    @Test fun aFormRequestCarriesItsFieldsAndSite() {
        val form = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(
            """{"id":"q","category":"credential","question":"The lookup needs these.","secretName":"CLINIC_LOOKUP",
               "fields":[{"name":"NATIONAL_ID","label":"ID number"},{"name":"BIRTH_DATE","label":"Date of birth"}],
               "site":"www.clinic.example"}"""))
        val secret = form.secretPart?.secretRequest
        assertEquals(listOf("NATIONAL_ID", "BIRTH_DATE"), secret?.fields?.map { it.name })
        assertEquals(listOf("ID number", "Date of birth"), secret?.fields?.map { it.label })
        assertEquals("www.clinic.example", secret?.site)
    }

    @Test fun everyOpenQuestionIsAnsweredOnItsCard() {
        fun ask(json: String) = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(json))
        // A sign-in status card: a credential with options and no secret is answered with them, or in words (#4029).
        val signedIn = ask("""{"id":"q","category":"credential","question":"Sign in?","options":["Signed in","Not now"]}""")
        assertEquals(listOf("Signed in", "Not now"), cardReplies(signedIn)?.map { it.first })
        assertTrue(signedIn.typed)
        // Without options a credential asks for the value itself, which is never typed; nor is a secret.
        assertFalse(ask("""{"id":"q","category":"credential","question":"Key?"}""").typed)
        assertFalse(ask("""{"id":"q","category":"credential","question":"Key?","secretName":"API_KEY"}""").typed)
        // An integration naming no provider keeps its options and its words.
        val play = ask("""{"id":"q","category":"integration","question":"Play review?","options":["I check","Wait"]}""")
        assertEquals(listOf("I check", "Wait"), cardReplies(play)?.map { it.first })
        assertTrue(play.typed)
        // A question with a markdown body and no options is answered in words.
        val repo = ask("""{"id":"q","category":"preference","question":"Which repo?","body":"**Done**: `x`"}""")
        assertEquals(emptyList<Pair<String, String>>(), cardReplies(repo))
        assertTrue(repo.typed)
        // Only a secret or a connection is answered in its own card, never by "answer it in the task".
        assertNull(cardReplies(ask("""{"id":"q","category":"credential","question":"Key?","secretName":"API_KEY"}""")))
        assertNull(cardReplies(ask("""{"id":"q","category":"integration","question":"GCP?","providers":["gcp"]}""")))
        for (question in listOf(signedIn, play, repo)) {
            assertTrue(question.request.question.isNotEmpty())
            assertTrue(question.typed || cardReplies(question).orEmpty().isNotEmpty())
        }
    }

    @Test fun anInboxSaveSendsOnlyTheKindsTheConversationHad() = runTest {
        val own = BotQuestion("agent-ops", "Release ops", Http.json.decodeFromString<InputRequest>(
            """{"id":"q-own","category":"integration","question":"?","credentials":[{"provider":"personal","id":"github"}]}"""))
        val saved = mutableListOf<JsonValue>()
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            // No GitHub key: every installation. [] is none, null is unset, a string is malformed.
            override suspend fun credentials(sessionId: String) = JsonValue.parse(
                """{"awsRoleIds":["aws"],"gitlabBindingIds":[],"notionIntegrationIds":null,"grafanaInstanceIds":"bogus"}""")
            override suspend fun saveCredentials(sessionId: String, access: JsonValue) { saved += access }
        })
        inbox.useOwn(listOf("github"), own, connected = setOf("github"), signIn = noSignIn)
        val sent = (saved.single() as JsonValue.Obj).value
        // An unset kind stays unset rather than revoked as []; the empty one stays empty.
        assertEquals(setOf("awsRoleIds", "gitlabBindingIds", "grafanaInstanceIds", "personalCredentialIds"), sent.keys)
        assertEquals(emptyList<JsonValue>(), sent["gitlabBindingIds"]?.arrayValue)
        // Malformed fails closed: sent as none, never left out to mean "all".
        assertEquals(emptyList<JsonValue>(), sent["grafanaInstanceIds"]?.arrayValue)
        // A new conversation still states every kind.
        assertNotNull(CredentialSelection(newConversation = true).json["githubInstallationIds"])
    }

    @Test fun aPlanOrASecretIsNeverAnsweredInWords() {
        fun ask(category: String, planId: String? = null) =
            BotQuestion("s", "Agent", InputRequest("r", category, "Go?", listOf("Approve", "Reject"), planId = planId))
        assertTrue(ask("preference").typed)
        assertFalse(ask("approval", planId = "p1").typed)
        // A credential question with options is a choice like any other; its secret card takes no words (#4029).
        assertTrue(ask("credential").typed)
        assertFalse(BotQuestion("s", "Agent", ask("credential").request.copy(secretName = "API_KEY")).typed)
        // An integration question naming nothing to select, e.g. a service with no connector, takes words.
        assertTrue(ask("integration").typed)
        assertEquals("p1", Http.json.decodeFromString<InputRequest>("""{"id":"r","question":"Approve?","planId":"p1"}""").planId)
    }

    @Test fun theBotsOwnQuestionIsAnsweredThroughTheServerNotByAPost() = runTest {
        val transport = FakeTransport().apply { pending = listing }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        val own = session.questions.single { it.sessionId == "bot-1" }
        session.answer(own, "Done.", this)
        assertFalse(session.questions.any { it.id == own.id })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(Triple("bot-1", "Done.", "q-bot")), transport.answers)
        // Words that are not an option are sent as text.
        assertEquals(JsonValue.obj("text" to JsonValue.Str("Done.")), transport.bodies.single())
        assertTrue(transport.posted.isEmpty())
    }

    @Test fun aBotsChatChoosesAnIntegrationsCredentialsAsTheInboxDoesAndKeepsOnlyItsQuestions() = runTest {
        val gcp = AgentConversation(sessionId = "docs", title = "docs", isOwner = true, parentSessionId = "bot-1",
            inputRequests = listOf(InputRequest("q-gcp", "integration", "Select a GCP project", null, providers = listOf("gcp"))))
        val elsewhere = row("other", null, true, "q-other" to "2026-11-09T03:04:00Z")
        val saved = mutableListOf<String>()
        val source = object : OpenQuestions.Source {
            var rows = listOf(gcp, row("bot-1"), elsewhere)
            override suspend fun pending() = rows
            override suspend fun credentials(sessionId: String) = JsonValue.parse("""{"gcpServiceAccountIds":[]}""")
            override suspend fun saveCredentials(sessionId: String, access: JsonValue) { saved += sessionId }
        }
        val chat = OpenQuestions(source)
        chat.refresh { BotQuestions.under("bot-1", it) }
        val ask = chat.list.single()
        assertTrue(ask.connectable)
        // The server has not answered it yet: the card stays, says why, and the chat still lists only the Bot's.
        chat.select(requireNotNull(chat.storedSelection(ask)), ask)
        assertEquals(listOf("docs"), saved)
        assertEquals(listOf("q-gcp"), chat.list.map { it.request.id })
        assertNotNull(chat.failures[ask.id])
    }

    @Test fun aFailedAnswerBringsTheCardBack() = runTest {
        val transport = FakeTransport().apply { pending = listing; failAnswer = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        val docs = session.questions.single { it.sessionId == "docs" }
        session.answer(docs, "No", this)
        testScheduler.advanceUntilIdle()
        assertTrue(session.questions.any { it.id == docs.id })
        // Shown on the card, not as a dialog.
        assertNotNull(session.answerFailure(docs))
        assertNull(session.sendError)
        // Answering again clears it.
        transport.failAnswer = false
        session.answer(docs, "Yes", this)
        assertNull(session.answerFailure(docs))
    }

    @Test fun aChatThatIsNotABotsHasNoQuestions() = runTest {
        // A group chat: two people, no Bot.
        val transport = FakeTransport().apply {
            pending = listing
            faces = """[{"id":"u2","name":"Sam"},{"id":"u3","name":"Kim"}]"""
            questionsBot = null
        }
        val session = ChannelSession("team", "chat-group", "Group", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        assertTrue(session.questions.isEmpty())
    }

    @Test fun aGroupChatWithOnlyABotIsNotTheBotsChat() = runTest {
        val transport = FakeTransport().apply { pending = listing; group = true; questionsBot = null }
        val session = ChannelSession("team", "chat-group", "Group", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        assertNull(session.botId)
        assertTrue(session.questions.isEmpty())
    }

    /** #5969: the backend asks a Bot's questions in its owner's named chat with it, so they show there. */
    @Test fun aNamedChatTheBackendAsksABotsQuestionsInShowsThem() = runTest {
        val transport = FakeTransport().apply { pending = listing; group = true }
        val session = ChannelSession("team", "chat-cto", "CTO", transport)
        session.refresh(force = true)
        session.refreshQuestions()
        assertNull(session.botId)
        assertEquals(listOf("q-docs", "q-canary", "q-bot").sorted(), session.questions.map { it.request.id }.sorted())
    }

    @Test fun theInboxListsEveryOwnQuestionOnceAndAnswersIt() = runTest {
        val rows = listOf(
            row("deploy", "bot-1", true, "q-2" to "2026-11-09T03:02:00Z", "q-1" to "2026-11-09T03:01:00Z"),
            row("bot-1", null, true, "q-3" to "2026-11-09T03:03:00Z"),
            // Also listed as a parent: read once.
            row("deploy", "bot-1", true, "q-2" to "2026-11-09T03:02:00Z"),
            row("theirs", null, false, "q-4" to "2026-11-09T03:04:00Z"),
        )
        assertEquals(listOf("q-1", "q-2", "q-3"), BotQuestions.open(rows).map { it.request.id })

        val transport = FakeTransport().apply { pending = rows }
        val inbox = OpenQuestions(transport)
        inbox.refresh()
        assertTrue(inbox.loaded)
        val first = inbox.list.first()
        inbox.answer(first, "Ship it", this)
        assertFalse(inbox.list.any { it.id == first.id })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(Triple("deploy", "Ship it", "q-1")), transport.answers)
        assertTrue(inbox.failures.isEmpty())
    }

    // Several questions in one card, as the backend sends them: `body` ends with the questions written out.
    private val twoQuestions = Http.json.decodeFromString(InputRequest.serializer(), """
        {"id":"q-form","category":"preference","question":"Two things to settle",
         "body":"Context first.\n\n---\n\n**1. Send the draft?**\n- Send\n- Hold\n\n**2. Which regions?** (any number)\n- us\n- eu",
         "questions":[{"question":"Send the draft?","options":["Send","Hold"]},
                      {"question":"Which regions?","options":["us","eu"],"multiSelect":true}]}
    """)

    @Test fun aSeveralQuestionCardIsAFormWithoutTheWrittenOutList() {
        val question = BotQuestion("s", "Support", twoQuestions)
        assertEquals(listOf("Send the draft?", "Which regions?"), question.form?.map { it.question })
        assertEquals(true, question.form?.last()?.multiSelect)
        // The list the backend writes for clients without forms is dropped; the agent's own text stays.
        assertEquals("Context first.", question.ownBody)
    }

    @Test fun aMultiSelectQuestionIsAFormAndASingleChoiceKeepsItsOneTapOptions() {
        val many = InputRequest("q", "preference", "Which?", listOf("a", "b"), multiSelect = true)
        assertEquals(listOf(DecisionQuestion("Which?", listOf("a", "b"), true)), BotQuestion("s", "t", many).form)
        assertNull(BotQuestion("s", "t", InputRequest("q", "preference", "Which?", listOf("a", "b"))).form)
        // Never for a question only a connection or a plan answers.
        assertNull(BotQuestion("s", "t", many.copy(category = "integration", providers = listOf("gcp"))).form)
        assertNull(BotQuestion("s", "t", many.copy(planId = "p")).form)
    }

    @Test fun anAgentsOwnSeparatorStaysInTheBody() {
        val request = twoQuestions.copy(body = "Mine\n\n---\n\nStill mine")
        assertEquals("Mine\n\n---\n\nStill mine", BotQuestion("s", "t", request).ownBody)
    }

    @Test fun theFormSendsOneAnswerPerQuestionAsDesktopDoes() {
        val answer = BotQuestion.formAnswer(listOf(FormEntry(listOf("Send")), FormEntry(listOf("us", "eu"))))
        assertEquals("""{"questions":[{"choices":["Send"]},{"choices":["us","eu"]}]}""", answer.compact)
        // Other's words, trimmed, never beside choices; one question is answered on its own.
        assertEquals("""{"questions":[{"text":"Hold until Monday"},{"choices":["eu"]}]}""",
            BotQuestion.formAnswer(listOf(FormEntry(other = true, words = " Hold until Monday "), FormEntry(listOf("eu")))).compact)
        assertEquals("""{"choices":["a","b"]}""", BotQuestion.formAnswer(listOf(FormEntry(listOf("a", "b")))).compact)
        // Words kept from an Other picked and then unpicked are not sent.
        assertEquals("""{"choices":["a"]}""", BotQuestion.formAnswer(listOf(FormEntry(listOf("a"), words = "kept"))).compact)
    }

    @Test fun otherIsExclusiveWithTheOptionsMultiSelectToo() {
        val many = FormEntry(listOf("us", "eu"))
        val other = many.toggleOther()
        assertEquals(FormEntry(other = true), other)
        // Picking an option unpicks Other, keeping its words for when it is picked again.
        val typed = other.copy(words = "Only ap")
        assertEquals(FormEntry(listOf("us"), words = "Only ap"), typed.toggle("us", multiSelect = true))
        assertEquals(FormEntry(listOf("Send"), words = "Only ap"), typed.toggle("Send", multiSelect = false))
        // Picking Other again unpicks it; its words come back with it.
        assertEquals(FormEntry(words = "Only ap"), typed.toggleOther())
        assertEquals(typed, typed.toggleOther().toggleOther())
        // Options as before: any number for a multi-select, one for a single choice, a second tap unpicks.
        assertEquals(listOf("us", "eu", "ap"), many.toggle("ap", multiSelect = true).picked)
        assertEquals(listOf("eu"), many.toggle("us", multiSelect = true).picked)
        assertEquals(listOf("Hold"), FormEntry(listOf("Send")).toggle("Hold", multiSelect = false).picked)
        assertEquals(emptyList<String>(), FormEntry(listOf("Send")).toggle("Send", multiSelect = false).picked)
    }

    @Test fun eachQuestionKeepsItsOwnWords() {
        val entries = mutableListOf(FormEntry(), FormEntry())
        entries[0] = entries[0].toggleOther().copy(words = "Hold until Monday")
        // Other on the second question opens its own field, empty, and leaves the first's words alone.
        entries[1] = entries[1].toggleOther()
        assertEquals(FormEntry(other = true, words = "Hold until Monday"), entries[0])
        assertEquals(FormEntry(other = true), entries[1])
        entries[1] = entries[1].copy(words = "Only eu")
        assertEquals("""{"questions":[{"text":"Hold until Monday"},{"text":"Only eu"}]}""", BotQuestion.formAnswer(entries).compact)
    }

    @Test fun answerNMoreCountsTheUnansweredQuestions() {
        val questions = twoQuestions.questions!! + DecisionQuestion("Anything else?", emptyList())
        val start = questions.map { FormEntry.start(it) }
        // A question without options starts with its field open, unanswered until words are typed.
        assertEquals(listOf(false, false, true), start.map { it.other })
        assertEquals(3, BotQuestion.unanswered(start))
        val picked = listOf(start[0].toggle("Send", false), start[1].toggle("eu", true), start[2])
        assertEquals(1, BotQuestion.unanswered(picked))
        // Other picked, blank words: still unanswered.
        assertEquals(2, BotQuestion.unanswered(listOf(picked[0].toggleOther().copy(words = "  "), picked[1], picked[2])))
        assertEquals(0, BotQuestion.unanswered(listOf(picked[0], picked[1], picked[2].copy(words = "No"))))
    }

    @Test fun aFormAnswerIsSentAsBuiltAndHidesTheCard() = runTest {
        val transport = FakeTransport().apply {
            pending = listOf(AgentConversation(sessionId = "s", title = "Support", isOwner = true, inputRequests = listOf(twoQuestions)))
        }
        val inbox = OpenQuestions(transport)
        inbox.refresh()
        val card = inbox.list.single()
        val body = BotQuestion.formAnswer(listOf(FormEntry(listOf("Hold")), FormEntry(listOf("us"))))
        inbox.answer(card, body, this)
        assertTrue(inbox.list.isEmpty())
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(body), transport.bodies)
        assertTrue(inbox.failures.isEmpty())
    }

    @Test fun anInboxAnswerSaysItWasGivenInTheInbox() = runTest {
        val transport = FakeTransport().apply {
            pending = listOf(
                row("deploy", null, true, "q-1" to "2026-11-09T03:01:00Z"),
                AgentConversation(sessionId = "s", title = "Support", isOwner = true, inputRequests = listOf(twoQuestions)),
            )
        }
        val inbox = OpenQuestions(transport)
        inbox.refresh()
        val (card, form) = inbox.list.partition { it.request.id == "q-1" }.let { it.first.single() to it.second.single() }
        inbox.answer(card, "Yes", this, inInbox = true)
        val body = BotQuestion.formAnswer(listOf(FormEntry(listOf("Hold")), FormEntry(listOf("us"))))
        inbox.answer(form, body, this, inInbox = true)
        testScheduler.advanceUntilIdle()
        assertEquals(
            listOf("""{"choices":["Yes"],"answeredIn":"inbox"}""",
                """{"questions":[{"choices":["Hold"]},{"choices":["us"]}],"answeredIn":"inbox"}"""),
            transport.bodies.map { it.compact },
        )
    }
}
