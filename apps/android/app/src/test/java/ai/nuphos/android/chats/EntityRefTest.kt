package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.EntityRef.Kind
import ai.nuphos.android.model.ResolvedEntity
import ai.nuphos.android.model.ResolvedEntity.Line
import ai.nuphos.android.model.ResolvedEntity.Tone
import ai.nuphos.android.session.ChannelSession
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale

/** #6602: the Nuphos objects a post names, read as cards and chips. */
class EntityRefTest {
    private fun part(vararg fields: Pair<String, String>) = JsonValue.obj(*fields.map { it.first to JsonValue.Str(it.second) }.toTypedArray())

    @Test fun readsEntityRefParts() {
        assertEquals(EntityRef(Kind.todo, "t1"), EntityRef.from(part("type" to "entity-ref", "kind" to "todo", "id" to "t1")))
        assertNull(EntityRef.from(part("type" to "entity-ref", "kind" to "board", "id" to "b1")))
        assertNull(EntityRef.from(part("type" to "text", "kind" to "todo", "id" to "t1")))
    }

    @Test fun readsChipLinks() {
        assertEquals(EntityRef(Kind.decision, "call_42"), EntityRef.from("nuphos://decision/call_42"))
        assertEquals("nuphos://trigger/abc", EntityRef(Kind.trigger, "abc").url)
        // Not an object: a sign-in hand-off, another kind, a path, an id resolve refuses.
        for (link in listOf("nuphos://open?url=x", "nuphos://board/b1", "nuphos://todo/a/b", "nuphos://todo/", "https://todo/t1")) {
            assertNull(link, EntityRef.from(link))
        }
    }

    @Test fun findsLinkedObjectsOnceWithTheirFirstWords() {
        val text = "Ship [notes](nuphos://todo/t1), ask [Ops](nuphos://thread/s-1) and [later](nuphos://todo/t1). `[x](nuphos://board/b)`"
        assertEquals(mapOf(EntityRef(Kind.todo, "t1") to "notes", EntityRef(Kind.thread, "s-1") to "Ops"), EntityRef.links(text))
        assertEquals(listOf(EntityRef(Kind.todo, "t1"), EntityRef(Kind.thread, "s-1")), EntityRef.linked(text))
        assertTrue(EntityRef.linked("no links").isEmpty())
    }

    @Test fun decodesWhatResolveSays() {
        val read = JsonValue.parse("""[{"kind":"thread","id":"s1","accessible":true,"title":"Ops","status":"running","bot":true,"target":{"sessionId":"s1"}},
            {"kind":"todo","id":"t9","accessible":false},{"kind":"board","id":"b1","accessible":true}]""")!!.arrayValue!!.mapNotNull(ResolvedEntity::from)
        assertEquals(2, read.size)
        assertTrue(read[0].title == "Ops" && read[0].bot && read[0].sessionId == "s1")
        assertEquals(ResolvedEntity.unavailable(EntityRef(Kind.todo, "t9")), read[1])
    }

    @Test fun linesSayKindAndState() {
        val now = Instant.parse("2026-11-03T09:00:00Z")
        fun line(kind: Kind, status: String, edit: (ResolvedEntity) -> ResolvedEntity = { it }) =
            edit(ResolvedEntity(EntityRef(kind, "x"), true, "X", status)).line(now, ZoneOffset.UTC, Locale.US)
        assertEquals(Line("Todo"), line(Kind.todo, "open"))
        val overdue = line(Kind.todo, "open") { it.copy(dueAt = Instant.parse("2026-11-01T09:00:00Z")) }
        assertEquals(Line("Todo", "Overdue · Nov 1", Tone.Attention), overdue)
        assertEquals(Tone.Success, line(Kind.todo, "done").tone)
        assertEquals(Line("Schedule", "Every day at 9:00 · Paused", Tone.Warning), line(Kind.trigger, "paused") { it.copy(scheduleLabel = "Every day at 9:00") })
        assertEquals(Line("Schedule", "Ended"), line(Kind.trigger, "ended"))
        assertEquals(Line("Inbox", "Needs your reply", Tone.Attention), line(Kind.decision, "pending"))
        assertEquals(Line("Inbox", "Withdrawn", struck = true), line(Kind.decision, "withdrawn"))
        assertEquals(Line("Bot", "Running", Tone.Success), line(Kind.thread, "running") { it.copy(bot = true) })
        assertEquals(Line("Bot"), line(Kind.thread, "idle") { it.copy(bot = true) })
        assertEquals(Line("Task", "Done"), line(Kind.thread, "idle"))
    }

    @Test fun onlyWhatCanOpenOpens() {
        val trigger = ResolvedEntity(EntityRef(Kind.trigger, "tr"), accessible = true)
        assertFalse(trigger.opens)
        assertTrue(trigger.copy(sessionId = "bot").opens)
        assertTrue(ResolvedEntity(EntityRef(Kind.todo, "t"), accessible = true).opens)
        assertFalse(ResolvedEntity.unavailable(EntityRef(Kind.thread, "s")).opens)
    }

    private class Transport : ChannelSession.Transport {
        var fail = false
        var reads = 0
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString(
            """{"kind":"channel","title":"Launch","transcriptUpdatedAt":"t1","messageCount":2,"messages":[
            {"id":"m1","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"a1","displayName":"Ops"},"sentAt":"2026-11-03T09:20:00Z"},
             "parts":[{"type":"entity-ref","kind":"trigger","id":"tr1"},{"type":"entity-ref","kind":"decision","id":"d1"}]},
            {"id":"m2","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"u1","displayName":"Ann"},"sentAt":"2026-11-03T09:21:00Z"},
             "parts":[{"type":"text","text":"See [the notes](nuphos://todo/t1)."}]}]}""")
        override suspend fun agents(): List<ChannelAgent> = emptyList()
        override suspend fun attachment(groupId: String) = TransferDownloadGroup(groupId, "2099-01-01T00:00:00Z", emptyList())
        override suspend fun upload(attachments: List<ComposerAttachment>) = "group"
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) {}
        override suspend fun resolve(refs: List<EntityRef>): List<ResolvedEntity> {
            reads++
            if (fail) error("offline")
            return refs.filter { it.kind != Kind.decision }.map { ResolvedEntity(it, true, title = it.id, status = "active") }
        }
    }

    @Test fun aPostWithOnlyRefsIsAPostAndEveryNamedObjectIsRead() = runTest {
        val transport = Transport()
        val session = ChannelSession("team", "chat", "Launch", transport)
        session.refresh(force = true)
        assertEquals(listOf(EntityRef(Kind.trigger, "tr1"), EntityRef(Kind.decision, "d1")), session.stored.first().refs)
        assertEquals("", session.stored.first().text)

        // A first read that fails shows each as unavailable, and is read again only after 30 s.
        transport.fail = true
        session.resolveEntities(now = 100_000)
        assertEquals(ResolvedEntity.unavailable(EntityRef(Kind.todo, "t1")), session.entities[EntityRef(Kind.todo, "t1")])
        session.resolveEntities(now = 110_000)
        assertEquals(1, transport.reads)

        transport.fail = false
        session.resolveEntities(now = 130_000)
        assertEquals(setOf("tr1", "d1", "t1"), session.entities.keys.map { it.id }.toSet())
        // One the answer leaves out reads as unavailable, saying nothing about why.
        assertEquals(ResolvedEntity.unavailable(EntityRef(Kind.decision, "d1")), session.entities[EntityRef(Kind.decision, "d1")])

        // A failed read keeps what was read.
        transport.fail = true
        session.resolveEntities(now = 160_000)
        assertEquals(3, transport.reads)
        assertEquals("t1", session.entities[EntityRef(Kind.todo, "t1")]?.title)
    }
}
