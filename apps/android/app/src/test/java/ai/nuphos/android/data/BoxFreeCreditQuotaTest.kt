package ai.nuphos.android.data

import kotlinx.coroutines.test.runTest
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

/** #5637: a Box's OpenCode off the gift model must not report its used-up free credit. Synthetic data only. */
class BoxFreeCreditQuotaTest {
    private val team = "507f1f77bcf86cd799439011"
    private var model = "anthropic/claude-sonnet-5"
    private val api = AgentRuntimeApi("synthetic", team, OkHttpClient.Builder().addInterceptor {
        val body = when (it.request().url.encodedPath) {
            "/teams/$team/agent-runtimes/quota" -> """{"quotas":[
                {"runtimeId":"box","available":true,"windows":[{"id":"free_credit","label":"Free credit","usedPercent":100,"resetsAt":null,"remainingUsd":0,"limitUsd":1}]},
                {"runtimeId":"cloud","available":true,"windows":[{"id":"five_hour","label":"5h","usedPercent":40}]}]}"""
            "/teams/$team/agent-runtimes/box/model-config" ->
                """{"status":"dormant","options":[{"id":"model","name":"Model","kind":"model","type":"select","currentValue":"$model","options":[]}]}"""
            else -> error("unexpected ${it.request().url}")
        }
        Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
            .body(body.toResponseBody(Http.jsonMedia)).build()
    }.build())

    @Test fun aBoxOnItsOwnModelDropsTheFreeCredit() = runTest {
        val quotas = api.quotas()
        assertEquals(emptyList<RuntimeQuota.Window>(), quotas.getValue("box").windows)
        assertEquals(listOf("5h"), quotas.getValue("cloud").windows.map { it.label })
    }

    @Test fun aBoxOnTheGiftModelKeepsTheFreeCredit() = runTest {
        model = "openrouter/deepseek/deepseek-v4.1-flash"
        assertEquals(listOf(100.0), api.quotas().getValue("box").windows.map { it.usedPercent })
    }
}
