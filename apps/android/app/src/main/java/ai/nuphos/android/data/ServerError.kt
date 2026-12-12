package ai.nuphos.android.data

/** The server's error code on a failed call, such as `invitation_not_found`, or null. */
internal fun Throwable.serverCode(): String? = (this as? AgentChatApi.Conflict.Other)?.code

/** The HTTP status of a failed call the server answered, or null. */
internal fun Throwable.serverStatus(): Int? = (this as? AgentChatApi.Conflict.Other)?.status
