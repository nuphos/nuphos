package ai.nuphos.android.session

import androidx.annotation.StringRes
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.model.Words

/** Removing a runtime from Computers & runtimes, matching Desktop's `runtimeRemoval.ts` and `runtimePresentation.ts`. */
object RuntimeRemoval {
    data class Copy(@StringRes val resId: Int, val args: List<String> = emptyList()) {
        fun format(): String = Words(resId, *args.toTypedArray())
    }

    /** Providers whose default runtime on a personal computer links to the user's own CLI sign-in (#6501). */
    private val linkedLogin = setOf("claude-code", "codex")

    /** Desktop's `localRemovalId`: an added runtime by its instance id, a computer's own by its provider. */
    fun localRemovalId(runtime: AgentRuntime): String? {
        val local = runtime.local ?: return null
        return local.instanceId?.takeIf { it.isNotBlank() } ?: runtime.provider.takeIf { it.isNotBlank() }
    }

    /**
     * Desktop's `editsRuntime(instance, managesRuntime(instance, device, isAdmin))`:
     * anyone who manages a computer can remove its runtimes (online or offline);
     * team runtimes require an administrator; development or deleting runtimes are never removable.
     */
    fun canRemove(runtime: AgentRuntime, device: RuntimeDevice?, administrator: Boolean): Boolean {
        if (runtime.kind == "development" || runtime.deleting) return false
        val local = runtime.local ?: return administrator
        return !local.deviceId.isNullOrBlank() && localRemovalId(runtime) != null && device?.canManage == true
    }

    /** Desktop passes `force=true` when `local.online == false` so the backend queues removal until the computer reconnects. */
    fun shouldForce(runtime: AgentRuntime): Boolean = runtime.local?.online == false

    /** Desktop's `runtimeRemovalDescription`: what removing this runtime takes with it. */
    fun description(runtime: AgentRuntime, isBox: Boolean = false): Copy {
        val local = runtime.local ?: return Copy(
            if (runtime.kind == "managed") R.string.agent_remove_managed_body else R.string.agent_remove_body
        )
        val device = local.deviceLabel?.takeIf { it.isNotBlank() } ?: "Computer"
        val hasInstance = !local.instanceId.isNullOrBlank()
        val onBox = isBox || local.box
        if (!hasInstance && !onBox && runtime.provider in linkedLogin) {
            return Copy(R.string.agent_remove_local_linked_body, listOf(runtime.label, device, device))
        }
        if (local.online == false) {
            return Copy(R.string.agent_remove_local_offline_body, listOf(device, device))
        }
        if (hasInstance || !onBox) {
            return Copy(R.string.agent_remove_local_body, listOf(device))
        }
        return Copy(
            if (runtime.provider == "codex") R.string.agent_remove_box_codex_body else R.string.agent_remove_box_body,
            listOf(runtime.label, device)
        )
    }
}
