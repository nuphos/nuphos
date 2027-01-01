package ai.nuphos.android.session

import androidx.annotation.StringRes
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice

/** Removing a computer (`local`) runtime from Computers & runtimes, matching Desktop's `runtimeRemoval.ts` and `runtimePresentation.ts`. */
object RuntimeRemoval {
    data class Copy(@StringRes val resId: Int, val args: List<String> = emptyList())

    /** Providers whose default runtime on a personal computer links to the user's own CLI sign-in (#6501). */
    private val linkedLogin = setOf("claude-code", "codex")

    /** Desktop's `localRemovalId`: an added runtime by its instance id, a computer's own by its provider. */
    fun localRemovalId(runtime: AgentRuntime): String? {
        val local = runtime.local ?: return null
        return local.instanceId?.takeIf { it.isNotBlank() } ?: runtime.provider.takeIf { it.isNotBlank() }
    }

    /**
     * Anyone the computer is listed for can remove its `local` runtimes (online or offline), unless
     * already deleting. Team (cloud/external) runtimes are handled separately in `RuntimeDetailPage`,
     * and development runtimes are never removable. A Custom ACP runtime is its computer owner's to remove.
     */
    fun canRemove(runtime: AgentRuntime, device: RuntimeDevice?): Boolean {
        if (runtime.kind == "development" || runtime.deleting) return false
        val local = runtime.local ?: return false
        if (runtime.provider == "custom" && device?.access != "owner") return false
        return !local.deviceId.isNullOrBlank() && localRemovalId(runtime) != null && device != null
    }

    /** Desktop passes `force=true` when `local.online == false` so the backend queues removal until the computer reconnects. */
    fun shouldForce(runtime: AgentRuntime): Boolean = runtime.local?.online == false

    /** Desktop's `runtimeRemovalDescription` for computer (`local`) runtimes: what removing this runtime takes with it. */
    fun description(runtime: AgentRuntime): Copy? {
        val local = runtime.local ?: return null
        val device = local.deviceLabel?.takeIf { it.isNotBlank() } ?: "Computer"
        val hasInstance = !local.instanceId.isNullOrBlank()
        if (!hasInstance && !local.box && runtime.provider in linkedLogin) {
            return Copy(R.string.agent_remove_local_linked_body, listOf(runtime.label, device, device))
        }
        if (local.online == false && local.probeError == null) {
            return Copy(R.string.agent_remove_local_offline_body, listOf(device, device))
        }
        if (hasInstance || !local.box) {
            return Copy(R.string.agent_remove_local_body, listOf(device))
        }
        return Copy(
            if (runtime.provider == "codex") R.string.agent_remove_box_codex_body else R.string.agent_remove_box_body,
            listOf(runtime.label, device)
        )
    }
}
