package ai.nuphos.android

import androidx.compose.ui.semantics.getOrNull

import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Actual Compose controls with synthetic sessions, blocked HTTP, and deferred acknowledgements. */
@RunWith(AndroidJUnit4::class)
class RuntimeControlFixtureDeviceTest {
    @Volatile private var failCancel = false
    @Volatile private var chatRefused = false
    @Volatile private var runtimeUnreachable = false
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private data class Recorded(val method: String, val path: String, val body: JsonValue)
    private val requests = CopyOnWriteArrayList<Recorded>()
    private lateinit var session: ChatSession
    private var savedAccess: Any? = null
    private val fixtureToken = "synthetic-no-credentials"
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private val assistant = ChatMessage(id = "ui-assistant", role = ChatMessage.Role.Assistant,
        parts = listOf(ChatPart.Text(text = "Synthetic runtime history")))
    private val chats get() = requests.filter { it.path == "/agent/chat" && it.method == "POST" }

    @Before fun blockNetwork() {
        compose.runOnIdle {
            savedAccess = accessState().value
            AiAccess.activate(fixtureToken)
            AiAccess.grant(fixtureToken)
        }
        val mock = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val buffer = okio.Buffer()
            request.body?.writeTo(buffer)
            requests += Recorded(request.method, request.url.encodedPath, JsonValue.parse(buffer.readUtf8()) ?: JsonValue.Null)
            val chat = request.url.encodedPath == "/agent/chat"
            val cancel = request.url.encodedPath.endsWith("/cancel-runtime")
            val media = if (chat) "text/event-stream".toMediaType() else Http.jsonMedia
            val text = when {
                chat && chatRefused -> "{\"error\":{\"code\":\"conversation_read_only\",\"message\":\"This conversation is read-only.\"}}"
                chat -> listOf(
                    "{\"type\":\"start\",\"messageId\":\"ui-response\"}",
                    "{\"type\":\"atlas-turn-complete\"}",
                    "{\"type\":\"atlas-stream-done\"}"
                ).joinToString("") { "data: $it\n\n" }
                cancel -> "{\"ok\":true,\"status\":\"${if (runtimeUnreachable) "runtime_unreachable" else "requested"}\"}"
                else -> "{\"error\":{\"message\":\"Fixture polling unavailable\"}}"
            }
            // Failed synthetic reads keep the explicitly seeded status from being refreshed by polling.
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (chat && chatRefused) 403 else if (cancel && failCancel) 503 else if (chat || cancel) 200 else 503)
                .message("fixture").header("Content-Type", media.toString()).body(text.toResponseBody(media)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, mock)
        }
    }
    @After fun restoreNetwork() {
        compose.runOnIdle {
            compose.activity.setContent { }
            accessState().value = savedAccess
            if (::session.isInitialized) {
                (ChatSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope).cancel()
            }
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }
    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }
        (field.get(target) as MutableState<Any?>).value = value
    }
    private fun snapshot(phase: String = "running", label: String = "Running fixture", schema: Int = 2,
        send: Boolean = false, reply: Boolean = false, steer: Boolean = false, cancel: Boolean = false): JsonValue = JsonValue.parse(
        """{"schemaVersion":$schema,"epoch":"ui-epoch","revision":1,"state":"$phase","phase":"$phase","label":"$label","actions":{"send":$send,"reply":$reply,"steer":$steer,"cancel":$cancel},"requests":[{"waitId":"ui-wait","toolCallId":"ui-tool"}]}"""
    )!!
    private fun metadata(snapshot: JsonValue?, native: Boolean = true, readOnly: Boolean = false,
        owner: Boolean = false, actor: Boolean = true, observedAt: Double = RuntimeObservation.now()) {
        val detail = AgentConversationDetail(agentRuntime = if (native) "openab" else null,
            readOnly = readOnly, isOwner = owner, canCancelRun = actor, canRespondToRun = actor, runtimeState = snapshot)
        // A fresh session has watch revision 0, matching RuntimeSheetFixtureDeviceTest.
        ChatSession::class.java.getDeclaredMethod("refreshMetadata", AgentConversationDetail::class.java, Double::class.javaPrimitiveType, Long::class.javaPrimitiveType)
            .also { it.isAccessible = true }.invoke(session, detail, observedAt, 0L)
    }
    private fun render(snapshot: JsonValue? = snapshot(send = true), native: Boolean = true,
        readOnly: Boolean = false, parts: List<ChatPart> = assistant.parts,
        transfers: AttachmentTransfers = AttachmentTransfers(),
        steer: suspend (String, String, String, String) -> String = RuntimeApi::steer,
        retained: ComposerSubmission? = null, seededMessages: List<ChatMessage>? = null) {
        // Drafts are saved per conversation, so one test's text would otherwise reach the next.
        val shares = (compose.activity.application as NuphosApplication).incomingShares
        kotlinx.coroutines.runBlocking {
            shares.identityReset()
            shares.awaitIdle()
            shares.bindAccount("runtime-fixture")
        }
        val store = AgentStore("synthetic-no-credentials", compose.activity)
        session = ChatSession("synthetic-no-credentials", "ui-team", "fixture", transfers = transfers, steerRuntime = steer)
        compose.runOnIdle {
            state(store, "selectedTeam", Team("ui-team", "UI fixture"))
            state(session, "loaded", true)
            state(session, "messages", seededMessages ?: listOf(assistant.copy(parts = parts)))
            metadata(snapshot, native, readOnly)
            if (retained != null) {
                state(session, "uploadDraft", retained)
                state(session, "uploadError", "Fixture upload failed. Retry the retained message.")
            }
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(store) as MutableMap<Any, ChatSession>
            val keyType = Class.forName("ai.nuphos.android.session.AgentStore\$SessionKey")
            val key = keyType.getDeclaredConstructor(String::class.java, String::class.java).also { it.isAccessible = true }.newInstance("ui-team", "fixture")
            sessions[key] = session
            val app = compose.activity.application as NuphosApplication
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, fixtureToken)
            state(auth, "state", AuthSession.State.SignedIn(NuphosUser("runtime-fixture", "runtime@example.invalid", "Runtime fixture")))
            // The composer only accepts drafts once incoming shares are bound to the signed-in account.
            auth.composerDrafts.onIdentity("runtime-fixture")
            auth.composerDrafts.clear()
            compose.activity.setContent {
                NuphosTheme {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        ConversationScreen("fixture", false, {}, rememberNavController())
                    }
                }
            }
        }
        compose.waitUntil(10_000) { (compose.activity.application as NuphosApplication).incomingShares.isBound("runtime-fixture") }
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.chat_back)).assertIsDisplayed()
    }
    private fun submit(text: String) {
        compose.onNodeWithContentDescription("Ask Nuphos anything").performTextInput(text)
        compose.onNodeWithContentDescription("Send").assertIsEnabled().performClick()
        // Send saves the draft off the main thread; wait for the accepted text to leave the field
        // so the next message is typed into an empty composer, as a person would.
        compose.waitUntil(10_000) {
            compose.onNodeWithContentDescription("Ask Nuphos anything").fetchSemanticsNode().config
                .getOrNull(androidx.compose.ui.semantics.SemanticsProperties.EditableText)?.text.isNullOrEmpty()
        }
    }
    private fun assertNoMutations() = Assert.assertTrue(requests.none { it.method != "GET" })

    private fun failedMessages(reason: String = "error"): List<ChatMessage> = listOf(
        ChatMessage("failed-prompt", ChatMessage.Role.User, listOf(ChatPart.Text(text = "Retry this original prompt")),
            metadata = JsonValue.parse("""{"sender":{"id":"runtime-fixture"}}""")),
        ChatMessage("failed-reply", parts = listOf(ChatPart.Other(JsonValue.parse(
            """{"type":"turn-interrupted","id":"failure","reason":"$reason","message":"Synthetic provider failure","createdAt":"2026-11-19T03:00:00Z"}""")!!))),
    )

    private fun failureShot(name: String) {
        compose.waitForIdle()
        val inst = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        val image = inst.uiAutomation.takeScreenshot() ?: error("No screenshot")
        val dir = java.io.File(inst.targetContext.getExternalFilesDir(null), "review-failed-turn").apply { mkdirs() }
        java.io.File(dir, "$name.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    @Test fun failedTurnCopiesReportAndRetriesOriginalPromptOnce() {
        render(snapshot = null, native = false, seededMessages = failedMessages())
        val copy = compose.onNodeWithTag("failed-turn-copy:interrupted.failed-reply.failure")
        val retry = compose.onNodeWithTag("failed-turn-retry:interrupted.failed-reply.failure")
        retry.assertIsDisplayed(); copy.assertIsDisplayed()
        failureShot("01-actions")
        copy.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.failed_turn_copied)).assertExists()
        var report: String? = null
        compose.runOnIdle {
            val clipboard = compose.activity.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            report = clipboard.primaryClip?.getItemAt(0)?.text?.toString()
        }
        Assert.assertEquals(compose.activity.getString(R.string.failed_turn_failed) + "\nSynthetic provider failure\n2026-11-19T03:00:00Z", report)
        assertNoMutations()
        failureShot("02-copied")
        retry.performClick()
        compose.waitUntil(10_000) { chats.isNotEmpty() }
        Assert.assertEquals(1, chats.size)
        val sent = chats.single().body["messages"]?.arrayValue.orEmpty().last()
        Assert.assertEquals("Retry this original prompt", sent["parts"]?.arrayValue?.single()?.get("text")?.stringValue)
        compose.onNodeWithTag("failed-turn-retry:interrupted.failed-reply.failure").assertDoesNotExist()
    }

    @Test fun readOnlyAndCancelledTurnsNeverOfferRetryAndRevocationStopsCopy() {
        render(snapshot = null, native = false, readOnly = true, seededMessages = failedMessages())
        compose.onNodeWithTag("failed-turn-retry:interrupted.failed-reply.failure").assertDoesNotExist()
        compose.onNodeWithTag("failed-turn-copy:interrupted.failed-reply.failure").assertExists()
        compose.runOnIdle { state(session, "messages", failedMessages("cancelled")) }
        compose.onNodeWithTag("failed-turn-copy:interrupted.failed-reply.failure").assertDoesNotExist()
        compose.onNodeWithTag("failed-turn-retry:interrupted.failed-reply.failure").assertDoesNotExist()
        compose.runOnIdle { state(session, "messages", failedMessages()); AiAccess.revoke() }
        compose.onNodeWithTag("failed-turn-copy:interrupted.failed-reply.failure").assertDoesNotExist()
        compose.onNodeWithTag("failed-turn-retry:interrupted.failed-reply.failure").assertDoesNotExist()
        assertNoMutations()
    }

    /** Named "Queue message" while the runtime takes steering, "Send" otherwise. */
    private fun sendButton() = compose.onNode(hasContentDescription("Send") or hasContentDescription("Queue message"))
    @Test fun nativeStatusAndFreshnessControlTheActualComposer() {
        render(snapshot(phase = "idle", label = "Must not show idle", send = true))
        compose.onNodeWithContentDescription("Ask Nuphos anything").performTextInput("Keep runtime draft")
        sendButton().assertIsEnabled()
        compose.onNodeWithText("Must not show idle").assertDoesNotExist()
        compose.runOnIdle { metadata(snapshot(cancel = true)) }
        compose.onNodeWithText("Running fixture").assertIsDisplayed()
        compose.onNodeWithContentDescription("Stop").assertIsDisplayed()
        // A running turn that can't take steering still accepts messages into the server queue.
        compose.onNodeWithContentDescription("Queue message").assertIsEnabled()
        compose.runOnIdle { metadata(snapshot(phase = "awaiting-input", label = "Waiting for fixture input", reply = true)) }
        compose.onNodeWithText("Waiting for fixture input").assertIsDisplayed()
        sendButton().assertIsEnabled()
        compose.runOnIdle { metadata(snapshot(phase = "completed", label = "Fixture completed", send = true)) }
        compose.onNodeWithText("Fixture completed").assertIsDisplayed()
        sendButton().assertIsEnabled()
        compose.runOnIdle {
            state(session, "runtimeObservation", RuntimeObservation(snapshot(send = true, reply = true, cancel = true), RuntimeObservation.now() - 20))
            state(session, "observationClock", RuntimeObservation.now())
        }
        compose.onNodeWithText("Runtime status unavailable — reconnecting").assertIsDisplayed()
        // A supported runtime may accept it later, so the message can still wait in the server queue.
        compose.onNodeWithContentDescription("Queue message").assertIsEnabled()
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.runOnIdle { metadata(snapshot(schema = 99, send = true, reply = true, cancel = true)) }
        compose.onNodeWithText("Runtime status unavailable — runtime update required").assertIsDisplayed()
        sendButton().assertIsNotEnabled()
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.runOnIdle { metadata(snapshot(reply = true, steer = true, cancel = true), actor = false) }
        compose.onNodeWithText("Running fixture").assertIsDisplayed()
        // Without respond rights the message can't steer, but it can wait in the queue. iOS does the same.
        compose.onNodeWithContentDescription("Queue message").assertIsEnabled()
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.onNodeWithText("Keep runtime draft").assertExists()
        assertNoMutations()
    }
    @Test fun readOnlyNativeStatusRemainsVisibleWithoutActions() {
        render(snapshot(reply = true, steer = true, cancel = true), readOnly = true)
        compose.onNodeWithText("Running fixture").assertIsDisplayed()
        // As on iOS, no line above the composer says so: a read-only conversation only stops taking messages.
        compose.onNodeWithText("Read-only task").assertDoesNotExist()
        // Read-only conversations disable drafting entirely (checkpoint behavior), so nothing can be typed or sent.
        // Nothing can be queued here, so nothing says it can.
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Queue a message").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Queue message").assertDoesNotExist()
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        assertNoMutations()
    }
    private fun approvalTool() = ChatPart.Tool("ui-tool", "terminal", false, ChatPart.Tool.State.ApprovalRequested,
        input = JsonValue.obj("command" to JsonValue.Str("printf UI_FIXTURE")),
        title = "Fixture approval", approval = ChatPart.Tool.Approval("ui-approval", source = "openab"))
    @Test fun staleAndUnsupportedApprovalControlsSendNoDecision() {
        render(snapshot(phase = "awaiting-input", label = "Waiting for approval", reply = true), parts = listOf(approvalTool()))
        compose.runOnIdle {
            state(session, "runtimeObservation", RuntimeObservation(snapshot(reply = true), RuntimeObservation.now() - 20))
            state(session, "observationClock", RuntimeObservation.now())
        }
        compose.onNodeWithText("Approve once").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Deny").assertIsNotEnabled()
        compose.runOnIdle { metadata(snapshot(schema = 99, reply = true)) }
        compose.onNodeWithText("Approve once").assertIsNotEnabled()
        compose.onNodeWithText("Deny").assertIsNotEnabled()
        assertNoMutations()
    }
    private fun approval(approved: Boolean) {
        render(snapshot(phase = "awaiting-input", label = "Waiting for approval", reply = true), parts = listOf(approvalTool()))
        compose.onNodeWithText(if (approved) "Approve once" else "Deny").performScrollTo().performClick()
        compose.waitUntil(10_000) { chats.isNotEmpty() && !session.isStreaming }
        val body = chats.single().body
        Assert.assertEquals("fixture", body["id"]?.stringValue)
        Assert.assertEquals("ui-team", body["teamId"]?.stringValue)
        Assert.assertEquals("approval-decision", body["resumeReason"]?.stringValue)
        val wireTool = body["messages"]!!.arrayValue!!.flatMap { it["parts"]!!.arrayValue!! }.single { it["toolCallId"]?.stringValue == "ui-tool" }
        Assert.assertEquals("approval-responded", wireTool["state"]?.stringValue)
        Assert.assertEquals("ui-approval", wireTool["approval"]?.get("id")?.stringValue)
        Assert.assertEquals(approved, wireTool["approval"]?.get("approved")?.boolValue)
        Assert.assertFalse(requests.any { it.method == "PUT" || (it.method != "GET" && (it.path.contains("policy") || it.path.contains("approve-for-session"))) })
    }
    @Test fun exactApprovalTargetCannotApproveAnotherPendingTool() {
        val safe = approvalTool().copy(toolCallId = "safe-first", input = JsonValue.obj("command" to JsonValue.Str("ls ./uploads")))
        val unsafe = approvalTool().copy(toolCallId = "unsafe-last", toolName = "Write",
            input = JsonValue.obj("file_path" to JsonValue.Str("./uploads/fixture.txt"), "content" to JsonValue.Str("must never write")))
        render(snapshot(phase = "awaiting-input", reply = true), parts = listOf(safe, unsafe))
        Assert.assertTrue(ScopedFileReadApproval.permits(safe, "ui-team", emptySet(), emptySet()))
        val target = listOf(safe, unsafe).firstOrNull { tool ->
            compose.onAllNodes(hasTestTag("approve-once:${tool.toolCallId}") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        Assert.assertEquals("Only the actual current UI tool can be selected", unsafe.toolCallId, target?.toolCallId)
        Assert.assertFalse(ScopedFileReadApproval.permits(target!!, "ui-team", emptySet(), emptySet()))
        compose.onNodeWithTag("approve-once:safe-first").assertDoesNotExist()
        assertNoMutations()
    }
    @Test fun approveOnceButtonSendsOnlyItsScopedDecision() = approval(true)
    @Test fun denyButtonSendsOnlyItsScopedDecision() = approval(false)

    @Test fun nativeReplyComposerUsesRuntimeReplyWire() {
        render(snapshot(phase = "awaiting-input", label = "Waiting for reply", reply = true))
        submit("UI fixture runtime reply")
        compose.waitUntil(10_000) { chats.isNotEmpty() && !session.isStreaming }
        Assert.assertEquals("runtime-reply", chats.single().body["resumeReason"]?.stringValue)
        Assert.assertTrue(chats.single().body.compact.contains("UI fixture runtime reply"))
        Assert.assertFalse(requests.any { it.method == "PUT" })
    }
    @Test fun cancelRunButtonKeepsAcknowledgementSeparateFromStopped() {
        render(snapshot(cancel = true))
        compose.onNodeWithContentDescription("Stop").performClick()
        compose.waitUntil(10_000) { requests.any { it.path.endsWith("/cancel-runtime") } }
        compose.onNodeWithText("Cancellation requested").assertIsDisplayed()
        compose.onNodeWithText("Running fixture").assertIsDisplayed()
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.onNodeWithText("Stopped", substring = true).assertDoesNotExist()
        Assert.assertFalse(session.stoppedByUser)
        Assert.assertEquals(1, requests.count { it.path.endsWith("/cancel-runtime") })
        Assert.assertTrue(chats.isEmpty())
    }
    @Test fun stopTheRuntimeNeverHeardSaysTheTurnWasStoppedHere() {
        runtimeUnreachable = true
        render(snapshot(cancel = true))
        compose.onNodeWithContentDescription("Stop").performClick()
        val notice = "The runtime didn't respond; the turn was stopped here."
        compose.waitUntil(10_000) { compose.onAllNodesWithText(notice).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(notice).assertIsDisplayed()
        compose.onNodeWithText("Cancellation requested").assertDoesNotExist()
        Assert.assertFalse(session.cancelRequested)
    }
    @Test fun steeringComposerQueuesInOrderAndRemovesOnlyUnsentTail() {
        val first = CompletableDeferred<String>()
        val second = CompletableDeferred<String>()
        val calls = CopyOnWriteArrayList<String>()
        render(snapshot(steer = true), steer = { _, _, _, text ->
            calls += text
            if (text == "first") first.await() else second.await()
        })
        submit("first")
        compose.waitUntil(10_000) { calls.size == 1 }
        submit("next")
        submit("tail")
        Assert.assertEquals(listOf("first", "next", "tail"), session.queued)
        compose.onNodeWithText("first").assertIsDisplayed()
        compose.onNodeWithText("next").assertIsDisplayed()
        // The message already on its way holds still: it can be neither taken back nor edited.
        compose.onNodeWithTag("queued-remove:local.0").assertIsNotEnabled().performClick()
        compose.onNodeWithTag("queued-edit:local.0").assertIsNotEnabled()
        Assert.assertEquals(listOf("first", "next", "tail"), session.queued)
        compose.onAllNodesWithContentDescription("Take back").assertCountEquals(3)
        // On a short screen with the keyboard up the third row may be below the fold of the queue.
        compose.onNodeWithTag("queued-remove:local.2").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("tail").assertDoesNotExist()
        Assert.assertEquals(listOf("first", "next"), session.queued)
        Assert.assertEquals(listOf("first"), calls.toList())
        first.complete("ui-receipt-first")
        compose.waitUntil(10_000) { calls.size == 2 && session.queued == listOf("next") }
        second.complete("ui-receipt-second")
        compose.waitUntil(10_000) { session.queued.isEmpty() }
        Assert.assertEquals(listOf("first", "next"), calls.toList())
        val receipts = session.messages.flatMap { it.parts }.filterIsInstance<ChatPart.Data>().filter { it.name == "steering" }
        Assert.assertEquals(listOf("ui-receipt-first", "ui-receipt-second"), receipts.map { it.data["id"]?.stringValue })
        Assert.assertEquals(listOf("first", "next"), receipts.map { it.data["text"]?.stringValue })
        Assert.assertTrue(chats.isEmpty())
    }
    @Test fun legacyComposerStillSendsThroughChat() {
        render(snapshot = null, native = false)
        submit("Legacy UI fixture")
        compose.waitUntil(10_000) { chats.isNotEmpty() && !session.isStreaming }
        Assert.assertTrue(chats.single().body.compact.contains("Legacy UI fixture"))
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
    }

    private fun retained() = ComposerSubmission("Read the retained fixture", listOf(ComposerAttachment(
        name = "marker.txt", kind = ComposerAttachment.Kind.File("secret-file-marker".toByteArray(), "text/plain"))))
    @Test fun retainedUploadProgressFailureAndRetryUseActualButtons() {
        val transport = ByteTransferFixture()
        val draft = retained()
        render(transfers = AttachmentTransfers(transport), retained = draft)
        compose.onNodeWithText("Read the retained fixture").assertIsDisplayed()
        compose.onNodeWithText("marker.txt").assertIsDisplayed()
        compose.onNodeWithText("Retry attachment message").performClick()
        compose.waitUntil(10_000) { transport.puts == 1 }
        compose.onNodeWithText("Uploading 5 bytes of 18 bytes").assertIsDisplayed()
        compose.onNodeWithText("Cancel upload").assertIsDisplayed()
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        transport.release.complete(Unit)
        compose.waitUntil(10_000) { session.uploadError != null && !session.uploadBusy }
        compose.onNodeWithText("Some attachments are not ready. Retry the retained batch.").assertIsDisplayed()
        compose.onNodeWithText("Read the retained fixture").assertIsDisplayed()
        compose.onNodeWithText("marker.txt").assertIsDisplayed()
        Assert.assertEquals(draft, session.uploadDraft)
        Assert.assertTrue(chats.isEmpty())
        transport.ready = true
        compose.onNodeWithText("Retry attachment message").assertIsEnabled().performClick()
        compose.waitUntil(10_000) { chats.isNotEmpty() && !session.isStreaming }
        Assert.assertEquals(1, transport.intents)
        Assert.assertEquals(1, transport.puts)
        Assert.assertEquals(listOf(transport.group), transport.groups.toList())
        Assert.assertEquals(1, chats.size)
        Assert.assertEquals("fixture", chats.single().body["id"]?.stringValue)
        Assert.assertEquals("ui-team", chats.single().body["teamId"]?.stringValue)
        val wire = chats.single().body.compact
        // A runtime gets the transfer-upload part, not the built-in agent's instruction (#2081).
        Assert.assertTrue(wire.contains(transport.group) && wire.contains("transfer-upload"))
        Assert.assertFalse(wire.contains("transfer-pull.sh"))
        Assert.assertTrue(wire.contains("Read the retained fixture"))
        Assert.assertFalse(wire.contains("secret-file-marker"))
        Assert.assertNull(session.uploadDraft)
    }
    @Test fun cancelUploadRetainsDraftAndRemoveButtonDiscardsIt() {
        val transport = ByteTransferFixture()
        val draft = retained()
        render(transfers = AttachmentTransfers(transport), retained = draft)
        compose.onNodeWithText("Retry attachment message").performClick()
        compose.waitUntil(10_000) { transport.puts == 1 }
        compose.onNodeWithText("Uploading 5 bytes of 18 bytes").assertIsDisplayed()
        compose.onNodeWithText("Cancel upload").performClick()
        compose.onNodeWithText("Upload cancelled. Your message and files are retained.").assertIsDisplayed()
        compose.onNodeWithText("Read the retained fixture").assertIsDisplayed()
        compose.onNodeWithText("marker.txt").assertIsDisplayed()
        compose.onNodeWithText("Files ready").assertDoesNotExist()
        Assert.assertEquals(draft, session.uploadDraft)
        Assert.assertFalse(session.uploadBusy)
        transport.release.complete(Unit)
        compose.waitForIdle()
        Assert.assertTrue(chats.isEmpty())
        compose.onNodeWithText("Remove attachment message").performClick()
        compose.onNodeWithText("Read the retained fixture").assertDoesNotExist()
        compose.onNodeWithText("marker.txt").assertDoesNotExist()
        compose.onNodeWithText("Retry attachment message").assertDoesNotExist()
        Assert.assertNull(session.uploadDraft)
        Assert.assertTrue(chats.isEmpty())
    }
    private class ByteTransferFixture : AttachmentTransfers.Transport {
        val group = "0123456789abcdef01234567"
        val groups = CopyOnWriteArrayList<String>()
        val release = CompletableDeferred<Unit>()
        @Volatile var ready = false
        @Volatile var intents = 0
        @Volatile var puts = 0
        override suspend fun api(method: String, path: String, token: String, body: JsonValue?): String {
            if (path.endsWith("file-transfers")) {
                intents++
                groups += group
                return """{"groupId":"$group","direction":"upload","status":"pending","expiresAt":"2099-01-01T00:00:00Z","files":[{"id":"f","fileName":"marker.txt","relPath":"1-marker.txt","uploadUrl":"https://storage.example/file","expiresAt":"2099-01-01T00:00:00Z"}]}"""
            }
            Assert.assertTrue(path.contains(group))
            return """{"groupId":"$group","direction":"upload","status":"${if (ready) "ready" else "partial"}","expiresAt":"2099-01-01T00:00:00Z","files":[{"id":"f","fileName":"marker.txt","relPath":"1-marker.txt","status":"ready","size":18}]}"""
        }
        override suspend fun put(url: String, mime: String, bytes: ByteArray, pending: AttachmentTransfers.Pending, progress: (Long) -> Unit) {
            puts++
            Assert.assertEquals("secret-file-marker", bytes.toString(Charsets.UTF_8))
            progress(5)
            release.await()
            progress(bytes.size.toLong())
        }
    }

    private val longParts = (1..30).map { ChatPart.Text(text = "Fixture line $it\nSecond line\nThird line") }
    private fun readOlder() {
        compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown(); swipeDown() }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Scroll to latest").fetchSemanticsNodes().isNotEmpty() }
    }
    @Test fun theStatusIsATranscriptRowThatScrollsAway() {
        render(snapshot(cancel = true), parts = longParts)
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Running fixture").fetchSemanticsNodes().isNotEmpty() }
        val bar = compose.onNodeWithTag("transcript-list").fetchSemanticsNode().boundsInRoot
        val row = compose.onNodeWithText("Running fixture", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        Assert.assertTrue("It's inside the list", row.top >= bar.top && row.bottom <= bar.bottom)
        readOlder()
        compose.onAllNodesWithText("Running fixture").assertCountEquals(0)
    }
    @Test fun stopWorksWhileReadingOlderMessagesAndReportsNoStoppedState() {
        render(snapshot(cancel = true), parts = longParts)
        readOlder()
        val before = compose.onNodeWithContentDescription("Scroll to latest").fetchSemanticsNode().boundsInRoot
        compose.onNodeWithContentDescription("Stop").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { requests.any { it.path.endsWith("/cancel-runtime") } }
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.onNodeWithContentDescription("Scroll to latest").assertExists()
        Assert.assertEquals(before, compose.onNodeWithContentDescription("Scroll to latest").fetchSemanticsNode().boundsInRoot)
        Assert.assertTrue(session.cancelRequested)
        Assert.assertFalse(session.stoppedByUser)
    }
    @Test fun aRefusedStopComesBackAndShowsWhy() {
        render(snapshot(cancel = true), parts = longParts)
        readOlder()
        failCancel = true
        compose.onNodeWithContentDescription("Stop").performClick()
        compose.waitUntil(10_000) { session.error != null && !session.cancelRequested }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Scroll to latest").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText(session.error!!, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Stop").assertIsDisplayed().assertIsEnabled()
    }
    @Test fun aDraftKeepsSendBesideStop() {
        render(snapshot(cancel = true, steer = true, reply = true))
        compose.onNodeWithContentDescription("Ask Nuphos anything").performTextInput("Steer this")
        compose.onNodeWithContentDescription("Stop").assertIsDisplayed()
        val stop = compose.onNodeWithContentDescription("Stop").fetchSemanticsNode().boundsInRoot
        val send = compose.onNodeWithContentDescription("Send").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        Assert.assertTrue("Stop is on the left, as on iOS", stop.right <= send.left)
    }
    /** A running turn accepts messages into the queue, but the server can still refuse one. */
    @Test fun aRefusedQueuedMessageSaysSoAndKeepsTheDraft() {
        render(snapshot(cancel = true))
        chatRefused = true
        compose.onNodeWithContentDescription("Queue a message").performTextInput("Keep this refused draft")
        compose.onNodeWithContentDescription("Queue message").performClick()
        compose.waitUntil(10_000) { chats.isNotEmpty() && !session.isStreaming && session.error != null }
        compose.waitForIdle()
        compose.onNodeWithText("This conversation is read-only.", substring = true).assertExists()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Keep this refused draft").fetchSemanticsNodes().isNotEmpty() }
        Assert.assertEquals("It wasn't queued", 0, session.queuedSends)
        Assert.assertTrue(session.queued.isEmpty())
    }
    @Test fun aDraftComesBackAfterTheComposerIsDisabled() {
        render(snapshot(send = true))
        compose.onNodeWithContentDescription("Ask Nuphos anything").performTextInput("Keep me across read-only")
        compose.waitForIdle()
        compose.runOnIdle { metadata(snapshot(send = true), readOnly = true) }
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertIsNotEnabled()
        compose.runOnIdle { metadata(snapshot(send = true), readOnly = false) }
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertIsEnabled()
        compose.onNodeWithText("Keep me across read-only").assertExists()
        Assert.assertTrue(chats.isEmpty())
    }
}
