package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue

/** A server document and the monotonic time at which it was observed. */
data class RuntimeObservation(val snapshot: JsonValue, val observedAt: Double) {
    val epoch get() = snapshot["epoch"]?.stringValue
    val revision get() = snapshot["revision"]?.numberValue
    val mayAcceptLater get() = snapshot["schemaVersion"]?.numberValue == 2.0 || snapshot["state"]?.stringValue == "disconnected"
    val phase get() = snapshot["phase"]?.stringValue
    fun fresh(now: Double) = now >= observedAt && now - observedAt < 12.0
    fun allows(action: String, now: Double) = fresh(now) && snapshot["schemaVersion"]?.numberValue == 2.0 && snapshot["actions"]?.get(action)?.boolValue == true
    fun accepts(next: RuntimeObservation): Boolean {
        if (epoch != null && epoch == next.epoch && revision != null && next.revision != null && next.revision!! < revision!!) return false
        if (next.observedAt < observedAt && (epoch != next.epoch || revision == next.revision)) return false
        return true
    }
    fun status(now: Double): String? {
        if (!fresh(now) || snapshot["state"]?.stringValue == "disconnected") return "Runtime status unavailable — reconnecting"
        if (snapshot["schemaVersion"]?.numberValue != 2.0) return "Runtime status unavailable — runtime update required"
        if (phase in setOf("idle", "dormant", "cancelled")) return null
        return snapshot["label"]?.stringValue
    }
    companion object {
        /** A run's `startedAt`, as Desktop's `runStartedAt` reads it: always a string, an ISO time or the shared run store's epoch milliseconds. */
        fun runStart(raw: String?): java.time.Instant? {
            val text = raw?.trim().orEmpty()
            val at = text.toLongOrNull()?.let(java.time.Instant::ofEpochMilli) ?: runCatching { java.time.Instant.parse(text) }.getOrNull()
            return at?.takeIf { it.toEpochMilli() > 0 }
        }

        /** A user-visible turn, including a queued or running automatic continuation. */
        fun turnActive(snapshot: JsonValue?): Boolean =
            snapshot?.get("state")?.stringValue == "active" &&
                snapshot["phase"]?.stringValue != "resume_disconnected"

        /** True when the active turn explicitly targets one or more specific chats. */
        fun hasChannelTargets(snapshot: JsonValue?): Boolean =
            snapshot?.get("channelIds")?.arrayValue?.isNotEmpty() == true

        /**
         * Desktop's `runtimeTypingIn`: the agent's turn answers this chat, because the chat's posts
         * started it or were steered into it. A snapshot that names no chats, as from an older
         * backend, shows nothing rather than a reply that never comes.
         */
        fun typingIn(snapshot: JsonValue?, channelId: String): Boolean =
            turnActive(snapshot) &&
                snapshot?.get("channelIds")?.arrayValue?.any { it.stringValue == channelId } == true

        /** A turn held on a question, a tool approval or any other request runs no step: its card answers it. */
        fun holdsRequest(snapshot: JsonValue?): Boolean = snapshot?.get("requests")?.arrayValue?.isNotEmpty() == true

        /**
         * What a chat's line can say the agent is doing in its own words, as Desktop's `stepOf` ranks
         * it: the words on the call it is running, then a command or a tool's own name (which the line
         * never says, so null), then its plan entry. Null when it said nothing.
         */
        fun ownWords(snapshot: JsonValue?): String? {
            val tools = snapshot?.get("tools")?.arrayValue.orEmpty().asReversed()
            fun running(tool: JsonValue) = tool["status"]?.stringValue in RUNNING
            fun has(value: JsonValue?) = !value?.stringValue.isNullOrEmpty()
            tools.firstOrNull { running(it) && has(it["description"]) }?.let { return oneLine(it["description"]?.stringValue.orEmpty()) }
            // A command says what runs, not why; a tool's name is no sentence either.
            val shell = tools.any { it["terminal"]?.get("status")?.stringValue == "running" && has(it["terminal"]?.get("command")) }
            if (shell || tools.any { running(it) && has(it["title"]) }) return null
            if (snapshot?.get("phase")?.stringValue == "plan" && has(snapshot["label"])) return oneLine(snapshot["label"]?.stringValue.orEmpty())
            return null
        }

        /**
         * Desktop's `heldWords`: the words the running step put on itself, or the last words while a
         * step describes none, so one line stands through the work. A closed line forgets, so the next
         * turn never opens on the last one's words.
         */
        fun heldWords(previous: String, snapshot: JsonValue?, open: Boolean): String =
            if (!open) "" else ownWords(snapshot) ?: previous

        private val RUNNING = setOf("running", "in_progress", "pending")
        private fun oneLine(text: String) = text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        fun now(): Double = System.nanoTime() / 1_000_000_000.0
        fun frameObservedAt(received: Double, wallMillis: Double, emittedMillis: Double?): Double =
            if (emittedMillis == null) Double.NEGATIVE_INFINITY else received - maxOf(0.0, wallMillis - emittedMillis) / 1000.0
    }
}

data class SessionPermissions(
    val loaded: Boolean, val loadError: String?, val readOnly: Boolean,
    val isOwner: Boolean, val canCancelRun: Boolean, val canRespondToRun: Boolean,
) {
    val writable get() = loaded && loadError == null && !readOnly
    val manage get() = writable && isOwner
    val cancel get() = writable && (isOwner || canCancelRun)
    val reply get() = writable && canRespondToRun
}

/** Stored JSON frames advance the cursor even when they have no display content. */
class RuntimeFrameCursor(initial: Int = 0) {
    var value = initial
        private set
    fun reset() { value = 0 }
    fun decoded(@Suppress("UNUSED_PARAMETER") frame: JsonValue): Int { value += 1; return value }
}
