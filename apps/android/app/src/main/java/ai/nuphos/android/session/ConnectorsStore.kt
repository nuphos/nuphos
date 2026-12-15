package ai.nuphos.android.session

import ai.nuphos.android.R
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import ai.nuphos.android.data.ConnectorHttpFailure
import ai.nuphos.android.data.ConnectorTransport
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.PersonalCredentialTransport
import ai.nuphos.android.model.*
import kotlinx.coroutines.CancellationException
import java.security.SecureRandom
import java.time.Instant

interface ConnectorPendingStorage {
    fun read(): ConnectorPending?
    fun write(pending: ConnectorPending?)
}
/** The member's own sign-in waiting for its `nuphos://personal-credential` return, kept as [ConnectorPending]. */
data class PersonalPending(val teamId: String, val provider: String, val state: String, val expiresAt: Long)
interface PersonalPendingStorage {
    fun read(): PersonalPending?
    fun write(pending: PersonalPending?)
}
/** How the member's own sign-in for [provider] from [teamId] ended, until the onboarding chat takes it. */
data class PersonalOutcome(val teamId: String, val provider: String, val result: PersonalSignIn)
private val unavailablePersonal = PersonalCredentialTransport { _, _, _, _ -> throw ConnectorHttpFailure(503) }
/** A refused sign-in reads as cancelled; any other error code as unconfirmed. */
private fun personalErrorText(error: String) =
    if (error == "access_denied") R.string.storetext_connectors_auth_canceled else R.string.storetext_connectors_auth_unconfirmed
class ConnectorsStore(
    private val transport: ConnectorTransport,
    private val storage: ConnectorPendingStorage? = null,
    private val now: () -> Long = System::currentTimeMillis,
    /** The routes outside `/teams/:id`; a transport without them answers every request as unavailable. */
    private val personal: PersonalCredentialTransport = transport as? PersonalCredentialTransport ?: unavailablePersonal,
    private val personalStorage: PersonalPendingStorage? = null,
) {
    enum class Phase { Idle, Loading, Loaded, Failed }
    /** The member's own sign-in away in the browser ([startPersonal]); it outlives the Activity, as [pending]. */
    var personalPending: PersonalPending? by mutableStateOf(personalStorage?.read()); private set
    /** The last personal sign-in's end, until [consumePersonalOutcome]. */
    var personalOutcome: PersonalOutcome? by mutableStateOf(null); private set
    /** An unrelated return arrived since [startPersonal]: the sign-in is still up in the browser, not abandoned. */
    private var personalReturnIgnored = false
    private var personalStarting: String? by mutableStateOf(null)
    private var personalCompleting: String? by mutableStateOf(null)
    /** The provider whose personal sign-in is underway, one at a time as iOS. */
    val connectingPersonal: String? get() = personalStarting ?: personalPending?.provider ?: personalCompleting
    var team: Team? by mutableStateOf(null); private set
    var inventory by mutableStateOf(ConnectorInventory()); private set
    var phase by mutableStateOf(Phase.Idle); private set
    var loadError: String? by mutableStateOf(null); private set
    /**
     * [inventory] when it is this team's fetched list: once loaded, and while a refresh reloads one
     * that had rows. Null before the first load and after a failed one, where the empty list says nothing.
     */
    val loadedInventory: ConnectorInventory? get() = inventory.takeIf { phase == Phase.Loaded || (phase == Phase.Loading && it.rows.isNotEmpty()) }
    var actionError: String? by mutableStateOf(null); private set
    var notice: String? by mutableStateOf(null); private set
    var busy by mutableStateOf(false); private set
    var uncertain by mutableStateOf(false); private set
    var pending: ConnectorPending? by mutableStateOf(storage?.read()); private set
    private val retiredStates = linkedSetOf<String>()
    private var generation = 0
    private var refreshGeneration = 0
    val canAdd get() = team?.isAdministrator == true && !busy && pending == null && !uncertain
    /** Whether this store reaches `/personal-credentials`; a team-only transport lists no own accounts. */
    val personalAvailable get() = personal !== unavailablePersonal
    /** The member's own accounts from [refreshPersonal]; null until read, or when they cannot be read. */
    var personalCredentials: List<PersonalCredential>? by mutableStateOf(null); private set
    /** The team has neither a Google OAuth client nor Composio, so a Google account cannot connect yet. */
    var googleClientMissing by mutableStateOf(false); private set
    /** The own account being disconnected ([disconnectPersonal]), one at a time. */
    var disconnectingPersonal: String? by mutableStateOf(null); private set

    suspend fun select(selected: Team?) {
        if (team?.id == selected?.id) { team = selected; return }
        generation++
        refreshGeneration++
        val old = pending
        team = selected
        inventory = ConnectorInventory()
        phase = Phase.Idle
        busy = false
        uncertain = false
        actionError = null
        notice = null
        googleClientMissing = false
        if (old != null && selected != null && old.teamId != selected.id) {
            clearPending()
            cleanup(old)
        }
        if (selected != null) refresh()
    }
    suspend fun refresh(): Boolean {
        val selected = team ?: return false
        val generation = generation
        val request = ++refreshGeneration
        phase = Phase.Loading
        return try {
            val result = fetch(selected.id)
            if (generation != this.generation || request != refreshGeneration) false else {
                inventory = result
                phase = Phase.Loaded
                loadError = null
                true
            }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (generation == this.generation && request == refreshGeneration) {
                phase = Phase.Failed
                loadError = Words(R.string.storetext_connectors_load_failed)
            }
            false
        }
    }
    /**
     * Reads the member's own accounts and whether this team can connect Google ones, as Desktop's
     * `usePersonalCredentials`. Status only decorates My connections: an account list that cannot be
     * read is null and every service still offers Connect. The Google client is read on its own.
     */
    suspend fun refreshPersonal() {
        val selected = team ?: return
        if (!personalAvailable) return
        val operation = generation
        val accounts = try { PersonalCredential.decode(personal.request("GET", "personal-credentials", null, emptyMap())) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        val client = try { transport.request("GET", selected.id, "google-oauth-client", null, emptyMap()) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        if (!same(selected, operation)) return
        personalCredentials = accounts
        googleClientMissing = client?.get("clientId")?.isNull == true && client["composio"]?.boolValue != true
    }
    /**
     * Disconnects one of the member's own accounts, as Desktop's `PersonalAccountManager`: any member
     * may, since the account is theirs. Google and Microsoft accounts name the team they belong to.
     */
    suspend fun disconnectPersonal(credential: PersonalCredential): Boolean {
        val selected = team ?: return false
        if (disconnectingPersonal != null) return false
        val name = PersonalConnectors.named(credential.provider)?.title ?: credential.provider
        disconnectingPersonal = credential.id
        actionError = null
        notice = null
        val operation = generation
        val query = buildMap {
            if (PersonalConnectors.isTeamScoped(credential.provider)) put("teamId", selected.id)
            put("connectionId", credential.id)
        }
        return try {
            personal.request("DELETE", "personal-credentials/${credential.provider}", null, query)
            true
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (same(selected, operation)) actionError = Words(R.string.connectors_personal_disconnect_failed, name)
            false
        } finally {
            disconnectingPersonal = null
            refreshPersonal()
        }
    }
    private suspend fun fetch(teamId: String) = ConnectorInventory.decode(transport.request("GET", teamId, "connectors", null, emptyMap()))
    private fun same(selected: Team, operation: Int) = generation == operation && team?.id == selected.id
    private fun clearPending() {
        pending?.state?.let { retiredStates.add(it) }
        while (retiredStates.size > 32) retiredStates.remove(retiredStates.first())
        pending = null
        storage?.write(null)
    }
    private fun rememberPending(value: ConnectorPending) { pending = value; storage?.write(value) }
    private suspend fun cleanup(value: ConnectorPending) {
        val provider = ConnectorCatalog.named(value.provider) ?: return
        if (!provider.oauth) return
        try { transport.request("DELETE", value.teamId, "${provider.path}/start-oauth/${value.state}", null, emptyMap()) }
        catch (e: CancellationException) { throw e } catch (_: Exception) { /* best effort; readback is separate */ }
    }
    suspend fun bind(provider: ConnectorProvider, values: Map<String, String>): Boolean {
        val selected = team ?: return false
        if (!canAdd || provider.fields.isEmpty() || ConnectorCatalog.named(provider.key) != provider) return false
        val validation = provider.validate(values)
        if (!validation.valid) { actionError = Words(R.string.storetext_connectors_check_fields); return false }
        busy = true
        actionError = null
        notice = null
        val operation = generation
        return try {
            val result = transport.request("POST", selected.id, provider.path!!, JsonValue.Obj(validation.body.mapValues { JsonValue.Str(it.value) }), emptyMap())
            val ids = ConnectorInventory.createdIds(result)
            val refreshed = fetch(selected.id)
            if (!same(selected, operation)) false else {
                inventory = refreshed
                phase = Phase.Loaded
                val confirmed = ids.isNotEmpty() && refreshed.rows.any { it.provider == provider.key && it.bindingId in ids }
                if (confirmed) { notice = Words(R.string.storetext_connectors_saved); true } else {
                    uncertain = true
                    actionError = Words(R.string.storetext_connectors_save_unverified)
                    false
                }
            }
        } catch (e: CancellationException) {
            if (same(selected, operation)) {
                uncertain = true
                actionError = Words(R.string.storetext_connectors_save_interrupted)
            }
            throw e
        } catch (failure: Exception) {
            // A lost response may have saved the connector. Do not enable an automatic duplicate POST.
            val readback = runCatching { fetch(selected.id) }.getOrNull()
            if (same(selected, operation)) {
                if (readback != null) { inventory = readback; phase = Phase.Loaded }
                uncertain = failure !is ConnectorHttpFailure || failure.code >= 500 || failure.code in setOf(408, 409)
                actionError = if (uncertain) Words(R.string.storetext_connectors_save_unconfirmed) else Words(R.string.storetext_connectors_save_rejected, (failure as ConnectorHttpFailure).code)
            }
            false
        } finally { if (same(selected, operation)) busy = false }
    }
    fun closeForm() {
        if (!busy) { uncertain = false; actionError = null }
    }
    suspend fun start(provider: ConnectorProvider): String? {
        val selected = team ?: return null
        if (!canAdd || !(provider.oauth || provider.key == "github") || ConnectorCatalog.named(provider.key) != provider) return null
        busy = true
        actionError = null
        notice = null
        val operation = generation
        var started: ConnectorPending? = null
        return try {
            val githubState = if (provider.key == "github") ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 255) } else null
            val response = transport.request(if (provider.oauth) "POST" else "GET", selected.id, if (provider.oauth) "${provider.path}/start-oauth" else "${provider.path}/install-url", null, githubState?.let { mapOf("state" to it) } ?: emptyMap())
            val state = githubState ?: response["state"]?.stringValue ?: error("Invalid response")
            if (!Regex("^[0-9a-fA-F]{1,128}$").matches(state)) error("Invalid response")
            val expires = if (provider.oauth) Instant.parse(response["expiresAt"]?.stringValue).toEpochMilli() else now() + 600_000
            started = ConnectorPending(selected.id, provider.key, state, expires)
            val url = response[if (provider.oauth) "authorizeUrl" else "url"]?.stringValue ?: error("Invalid response")
            if (!validHttpUrl(url) || expires <= now()) error("Invalid response")
            if (!same(selected, operation)) { cleanup(started); null } else { rememberPending(started); url }
        } catch (e: CancellationException) { started?.let { cleanup(it) }; throw e } catch (_: Exception) {
            started?.let { cleanup(it) }
            if (same(selected, operation)) actionError = Words(R.string.storetext_connectors_start_failed)
            null
        } finally { if (same(selected, operation)) busy = false }
    }
    /**
     * Starts the member's own sign-in for [provider] (e.g. "gmail"), as iOS
     * `ConnectorsStore.connectPersonal` and the desktop's Connectors page: `start` names the team whose
     * Google OAuth client it uses and returns the authorize URL to open, or null with the failure in
     * [personalOutcome]. The sign-in stays pending, stored as a team sign-in is, until its
     * `nuphos://personal-credential` return reaches [handlePersonalCallback], [cancelPersonal] or
     * [expire]. Any member may do this, unlike a team connector. Both routes need step-up, which
     * [ai.nuphos.android.data.StepUpInterceptor] asks for.
     */
    suspend fun startPersonal(provider: String, teamId: String): String? {
        if (connectingPersonal != null) return null
        personalOutcome = null
        personalReturnIgnored = false
        personalStarting = provider
        try {
            val response = try {
                personal.request("POST", "personal-credentials/$provider/start", JsonValue.obj("teamId" to JsonValue.Str(teamId)), emptyMap())
            } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            val url = response?.get("authorizeUrl")?.stringValue?.takeIf(::validHttpUrl)
            val state = response?.get("state")?.stringValue?.takeIf(String::isNotEmpty)
            if (url == null || state == null) return failStart(teamId, provider)
            PersonalPending(teamId, provider, state, now() + 600_000).let { personalPending = it; personalStorage?.write(it) }
            return url
        } finally {
            personalStarting = null
        }
    }
    private fun failStart(teamId: String, provider: String): String? {
        personalOutcome = PersonalOutcome(teamId, provider, PersonalSignIn.Failed(Words(R.string.storetext_connectors_start_failed)))
        return null
    }
    private fun clearPersonal(): PersonalPending? {
        val value = personalPending ?: return null
        personalPending = null
        personalStorage?.write(null)
        return value
    }
    /** Ends the pending personal sign-in: quietly when [message] is null (closed without a return), as iOS. */
    fun cancelPersonal(message: String? = null) {
        val value = clearPersonal() ?: return
        personalOutcome = PersonalOutcome(value.teamId, value.provider, message?.let(PersonalSignIn::Failed) ?: PersonalSignIn.Cancelled)
    }
    /** Back from the browser: a sign-in still pending once its return had time to arrive was closed without one, unless an unrelated return was ignored meanwhile. */
    suspend fun settlePersonal() {
        if (withTimeoutOrNull(1500) { snapshotFlow { personalPending == null }.first { it } } == null && !personalReturnIgnored) cancelPersonal()
    }
    fun consumePersonalOutcome() { personalOutcome = null }
    /**
     * The member's own sign-in from start to end, as iOS `ConnectorsStore.connectPersonal`, for a
     * question's card. [open] shows the authorize URL and returns once the app is in front again; a
     * sign-in still pending a moment later was closed without a return and ends quietly.
     */
    suspend fun connectPersonal(provider: String, teamId: String, open: suspend (String) -> Unit): PersonalSignIn {
        val url = startPersonal(provider, teamId)
        if (url != null) {
            try { open(url) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                cancelPersonal(Words(R.string.connectors_browser_failed))
            }
            settlePersonal()
            // A return is cleared before its claim ends; its outcome comes after.
            snapshotFlow { connectingPersonal }.first { it == null }
        }
        val outcome = personalOutcome?.takeIf { it.provider == provider && it.teamId == teamId } ?: return PersonalSignIn.Cancelled
        consumePersonalOutcome()
        return outcome.result
    }
    /**
     * The personal sign-in's return, from the Activity whichever screen is up: a return that does not
     * name the pending provider and state is ignored and leaves the sign-in pending; a matching one
     * ends it, and `complete` claims the staged grant with its one-time code.
     */
    suspend fun handlePersonalCallback(uri: String) {
        if (!PersonalCredentialCallback.isUri(uri)) return
        val query = PersonalCredentialCallback.query(uri) ?: return
        val pending = personalPending ?: return
        if (query["provider"] != pending.provider || query["state"] != pending.state) { personalReturnIgnored = true; return }
        // Consume once before `complete`; a replayed return finds nothing pending.
        val value = clearPersonal() ?: return
        fun end(result: PersonalSignIn) { personalOutcome = PersonalOutcome(value.teamId, value.provider, result) }
        // The provider's refusal, or the callback's own error code, in the app's words.
        query["error"]?.let { return end(PersonalSignIn.Failed(Words(personalErrorText(it)))) }
        val code = query["code"]?.takeIf(String::isNotEmpty) ?: return end(PersonalSignIn.Failed(Words(R.string.storetext_personal_credential_no_code)))
        personalCompleting = value.provider
        try {
            personal.request("POST", "personal-credentials/${value.provider}/complete", JsonValue.obj("state" to JsonValue.Str(value.state), "code" to JsonValue.Str(code)), emptyMap())
            end(PersonalSignIn.Saved)
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            end(PersonalSignIn.Failed(Words(R.string.storetext_connectors_auth_unconfirmed)))
        } finally {
            personalCompleting = null
        }
    }
    suspend fun cancel(message: String = Words(R.string.storetext_connectors_auth_canceled)) {
        val value = pending ?: return
        clearPending() // Invalidate before any suspension; late callbacks cannot bind.
        val operation = ++generation
        busy = false
        cleanup(value)
        if (generation == operation && team?.id == value.teamId) {
            refresh()
            if (generation == operation) notice = message
        }
    }
    suspend fun expire() {
        if (personalPending?.expiresAt?.let { now() >= it } == true) cancelPersonal(Words(R.string.storetext_connectors_auth_expired))
        if (pending?.expiresAt?.let { now() >= it } == true) cancel(Words(R.string.storetext_connectors_auth_expired))
    }
    suspend fun handleCallback(uri: String) {
        if (!ConnectorCallback.isConnectorUri(uri)) return
        if (ConnectorCallback.state(uri) in retiredStates) return
        val value = pending
        if (value == null) {
            if (ConnectorCallback.state(uri) in retiredStates) return
            if (team != null) refresh()
            notice = Words(R.string.storetext_connectors_no_pending)
            return
        }
        if (team?.id != value.teamId || team?.isAdministrator != true) { cancel(Words(R.string.storetext_connectors_auth_other_team)); return }
        if (ConnectorCallback.state(uri) != value.state) return
        val result = ConnectorCallback.validate(uri, value, now())
        if (result is ConnectorReturn.Invalid) { cancel(result.message); return }
        // Consume once before POST/readback. Replay must not trigger another GitHub bind.
        clearPending()
        val selected = team!!
        val operation = generation
        busy = true
        actionError = null
        try {
            var expectedId: String? = null
            var oauthId = (result as? ConnectorReturn.OAuth)?.bindingId
            if (result is ConnectorReturn.Deferred) {
                val response = transport.request("POST", value.teamId, "connector-oauth/${value.state}/complete", JsonValue.obj("code" to JsonValue.Str(result.code)), emptyMap())
                oauthId = response["binding_id"]?.stringValue
            }
            if (result is ConnectorReturn.Github) {
                try {
                    val response = transport.request("POST", value.teamId, "github-installations", JsonValue.obj("installationId" to JsonValue.Number(result.installationId.toDouble())), emptyMap())
                    expectedId = ConnectorInventory.bindingId(response)
                } catch (failure: ConnectorHttpFailure) {
                    if (failure.code != 409) throw failure
                }
            }
            val refreshed = fetch(value.teamId)
            if (same(selected, operation)) {
                inventory = refreshed
                phase = Phase.Loaded
                val confirmed = when (result) {
                    is ConnectorReturn.OAuth, is ConnectorReturn.Deferred -> oauthId?.let { refreshed.contains(value.provider, it) } == true
                    is ConnectorReturn.Github -> refreshed.rows.any { it.provider == "github" && it.installationId == result.installationId && (expectedId == null || it.bindingId == expectedId) }
                    else -> false
                }
                if (confirmed) notice = Words(R.string.storetext_connectors_saved) else actionError = Words(R.string.storetext_connectors_auth_missing)
            }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (same(selected, operation)) {
                uncertain = true
                actionError = Words(R.string.storetext_connectors_auth_unconfirmed)
                refresh()
            }
        } finally { if (same(selected, operation)) busy = false }
    }
}
