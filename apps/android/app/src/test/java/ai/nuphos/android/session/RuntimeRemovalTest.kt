package ai.nuphos.android.session

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.AgentRuntimeApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeHost
import ai.nuphos.android.data.RuntimeHttpFailure
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class RuntimeRemovalTest {
    private val teamId = "507f1f77bcf86cd799439011"

    @Test fun catalogDecodesInstanceIdAndBox() = runTest {
        val body = """{"runtimes":[
            {"id":"local_u1_box1_codex_inst1","provider":"codex","label":"Codex 2 in Computer 1","status":"active","kind":"local",
             "local":{"deviceId":"box1","deviceLabel":"Computer 1","agentLabel":"Codex 2","instanceId":"11111111-1111-4111-8111-111111111111","online":false,"signedIn":true,"box":{"provider":"instabox"}}},
            {"id":"local_u1_mac1_claude","provider":"claude-code","label":"Claude Code in MacBook","status":"active","kind":"local",
             "local":{"deviceId":"mac1","deviceLabel":"MacBook","online":true,"signedIn":true,"box":null}}
        ]}"""
        val api = AgentRuntimeApi("synthetic", teamId, OkHttpClient.Builder().addInterceptor {
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(200).message("ok")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())

        val catalog = api.catalog()
        assertEquals(2, catalog.size)
        assertEquals("11111111-1111-4111-8111-111111111111", catalog[0].local?.instanceId)
        assertTrue(catalog[0].local?.box == true)
        assertEquals(false, catalog[0].local?.online)
        assertNull(catalog[1].local?.instanceId)
        assertFalse(catalog[1].local?.box == true)
        assertEquals(true, catalog[1].local?.online)
    }

    @Test fun removeLocalBuildsDesktopDeleteRequestAndPropagatesErrors() = runTest {
        val requests = mutableListOf<Request>()
        var status = 204
        var body = ""
        val api = AgentRuntimeApi("synthetic", teamId, OkHttpClient.Builder().addInterceptor {
            requests += it.request()
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())

        api.removeLocal("a/b", "11111111-1111-4111-8111-111111111111", force = false)
        assertEquals("DELETE", requests.last().method)
        assertEquals("/agent/devices/a%2Fb/agents/11111111-1111-4111-8111-111111111111", requests.last().url.encodedPath)
        assertEquals(teamId, requests.last().url.queryParameter("teamId"))
        assertNull(requests.last().url.queryParameter("force"))

        api.removeLocal("travel-laptop", "claude-code", force = true)
        assertEquals("DELETE", requests.last().method)
        assertEquals("/agent/devices/travel-laptop/agents/claude-code", requests.last().url.encodedPath)
        assertEquals(teamId, requests.last().url.queryParameter("teamId"))
        assertEquals("true", requests.last().url.queryParameter("force"))

        status = 500
        body = """{"error":{"code":"device_unreachable","message":"Could not reach the computer."}}"""
        try {
            api.removeLocal("travel-laptop", "codex")
            fail("Expected RuntimeHttpFailure")
        } catch (e: RuntimeHttpFailure) {
            assertEquals(500, e.status)
            assertEquals("device_unreachable", e.errorCode)
            assertEquals("Could not reach the computer.", e.serverMessage)
        }

        status = 401
        body = "{}"
        try {
            api.removeLocal("travel-laptop", "codex")
            fail("Expected Unauthorized")
        } catch (_: NuphosApi.Failure.Unauthorized) {}
    }

    @Test fun localRemovalIdUsesInstanceIdOrProvider() {
        val defaultCodex = local("codex", id = "local_u_mac_codex")
        val addedCodex = local("codex", id = "local_u_mac_codex_1", instanceId = "11111111-1111-4111-8111-111111111111")
        val blankInstance = local("claude-code", id = "local_u_mac_claude", instanceId = "   ")
        val cloud = teamRuntime(kind = "managed")

        assertEquals("codex", RuntimeRemoval.localRemovalId(defaultCodex))
        assertEquals("11111111-1111-4111-8111-111111111111", RuntimeRemoval.localRemovalId(addedCodex))
        assertEquals("claude-code", RuntimeRemoval.localRemovalId(blankInstance))
        assertNull(RuntimeRemoval.localRemovalId(cloud))
    }

    @Test fun permissionGatingMatchesDesktopAndFailClosedAccess() {
        val runtime = local("codex", id = "r1", deviceId = "mac")

        assertTrue(RuntimeRemoval.canRemove(runtime, device(access = "owner", online = true), administrator = false))
        assertTrue(RuntimeRemoval.canRemove(runtime, device(access = "manage", online = true), administrator = false))
        // Offline computers are still removable (queued on backend with force=true).
        assertTrue(RuntimeRemoval.canRemove(runtime, device(access = "owner", online = false), administrator = false))
        assertTrue(RuntimeRemoval.canRemove(runtime, device(access = "manage", online = false), administrator = false))
        // Use-only, missing access, and unlisted devices cannot remove even for team administrators.
        assertFalse(RuntimeRemoval.canRemove(runtime, device(access = "use", online = true), administrator = true))
        assertFalse(RuntimeRemoval.canRemove(runtime, device(access = null, online = true), administrator = true))
        assertFalse(RuntimeRemoval.canRemove(runtime, device = null, administrator = true))
        // Already deleting runtimes are never removable.
        assertFalse(RuntimeRemoval.canRemove(runtime.copy(deleting = true), device(access = "owner", online = true), administrator = true))

        // Cloud runtimes belong to team administrators; development runtimes are never removable.
        assertTrue(RuntimeRemoval.canRemove(teamRuntime("managed"), device = null, administrator = true))
        assertFalse(RuntimeRemoval.canRemove(teamRuntime("managed"), device = null, administrator = false))
        assertFalse(RuntimeRemoval.canRemove(teamRuntime("development"), device = null, administrator = true))
    }

    @Test fun shouldForceMatchesOfflineLocalRuntimes() {
        assertTrue(RuntimeRemoval.shouldForce(local("claude-code", online = false)))
        assertFalse(RuntimeRemoval.shouldForce(local("claude-code", online = true)))
        assertFalse(RuntimeRemoval.shouldForce(local("claude-code", online = null)))
        assertFalse(RuntimeRemoval.shouldForce(teamRuntime("managed")))
    }

    @Test fun confirmationCopyMatchesDesktopBranches() {
        val linkedDefault = local("codex", label = "Codex", deviceLabel = "MacBook Air", online = true)
        assertEquals(
            "This removes Codex and its settings from MacBook Air. The CLI sign-in on MacBook Air is yours and stays.",
            RuntimeRemoval.description(linkedDefault).format(),
        )

        val nonLinkedDefault = local("grok", label = "Grok Build", deviceLabel = "MacBook Air", online = true)
        assertEquals(
            "This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.",
            RuntimeRemoval.description(nonLinkedDefault).format(),
        )

        val offlineAdded = local("codex", label = "Codex 2", deviceLabel = "MacBook Air", instanceId = "inst-1", online = false)
        assertEquals(
            "MacBook Air is offline. The runtime leaves this team now, and MacBook Air deletes it and its sign-in the next time it connects.",
            RuntimeRemoval.description(offlineAdded).format(),
        )

        val onlineAdded = local("codex", label = "Codex 2", deviceLabel = "MacBook Air", instanceId = "inst-1", online = true)
        assertEquals(
            "This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.",
            RuntimeRemoval.description(onlineAdded).format(),
        )

        val boxCodex = local("codex", label = "Codex", deviceLabel = "Computer 1", online = true, box = true)
        assertEquals(
            "This signs Codex out on Computer 1 and deletes its settings there. Tasks on it stop working; their history stays in Nuphos.",
            RuntimeRemoval.description(boxCodex).format(),
        )

        val boxClaude = local("claude-code", label = "Claude Code", deviceLabel = "Computer 1", online = true)
        assertEquals(
            "This signs Claude Code out on Computer 1 and deletes its CLI history and settings there. Tasks on it stop working; their history stays in Nuphos.",
            RuntimeRemoval.description(boxClaude, isBox = true).format(),
        )

        assertEquals(
            "This stops the runtime and permanently deletes its files and sign-in. Your task history stays in Nuphos.",
            RuntimeRemoval.description(teamRuntime("managed")).format(),
        )
        assertEquals(
            "This disconnects the runtime. Your tasks stay in Nuphos.",
            RuntimeRemoval.description(teamRuntime("external")).format(),
        )
    }

    @Test fun removalStringsPresentAndKeepArgumentsInEveryLocale() {
        val valuesDir = File(System.getProperty("nuphos.strings")!!)
        val resDir = valuesDir.parentFile!!
        val expectedArgs = mapOf(
            "agent_remove_failed" to 0,
            "agent_remove_local_linked_body" to 3,
            "agent_remove_local_offline_body" to 2,
            "agent_remove_local_body" to 1,
            "agent_remove_box_codex_body" to 2,
            "agent_remove_box_body" to 2,
        )
        val folders = listOf("values", "values-es", "values-fr", "values-in", "values-ja", "values-ko", "values-th", "values-zh-rCN", "values-zh-rTW")
        val entry = Regex("""<string name="([^"]+)">(.*?)</string>""")
        for (folder in folders) {
            val file = File(resDir, "$folder/strings_agent.xml")
            assertTrue("Missing $folder/strings_agent.xml", file.exists())
            val strings = entry.findAll(file.readText()).associate { it.groupValues[1] to it.groupValues[2] }
            for ((key, count) in expectedArgs) {
                val value = strings[key]
                assertNotNull("Missing $key in $folder/strings_agent.xml", value)
                assertTrue("Empty $key in $folder/strings_agent.xml", value!!.isNotBlank())
                for (i in 1..count) {
                    assertTrue("$folder/$key missing %$i\$s", value.contains("%$i\$s"))
                }
            }
        }
    }

    private fun local(
        provider: String,
        id: String = "local_u1_mac_$provider",
        label: String = "Runtime",
        deviceId: String = "mac",
        deviceLabel: String = "Mac",
        instanceId: String? = null,
        online: Boolean? = true,
        box: Boolean = false,
    ) = AgentRuntime(
        id = id,
        provider = provider,
        label = label,
        status = "active",
        kind = "local",
        signedIn = true,
        local = RuntimeHost(deviceId = deviceId, deviceLabel = deviceLabel, online = online, instanceId = instanceId, box = box),
    )

    private fun teamRuntime(kind: String) = AgentRuntime(
        id = "team-$kind",
        provider = "codex",
        label = "Team Codex",
        status = "active",
        kind = kind,
    )

    private fun device(access: String?, online: Boolean) = RuntimeDevice(
        id = "mac",
        label = "Mac",
        online = online,
        box = null,
        metricsStatus = "offline",
        cpuPercent = null,
        memory = null,
        disk = null,
        access = access,
    )
}
