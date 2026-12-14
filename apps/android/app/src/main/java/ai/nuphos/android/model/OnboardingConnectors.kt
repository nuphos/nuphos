package ai.nuphos.android.model

import androidx.annotation.StringRes
import ai.nuphos.android.R

/**
 * The tools the onboarding tour offers and what the first Bot's chat does with each, in one table,
 * as iOS `OnboardingConnectors`. The tour shows only the tools the phone can finish connecting
 * ([tourGroups]), so every pick gets a Connect button in the first chat ([connectable]).
 */
object OnboardingConnectors {
    enum class Kind {
        /** The member's own account, a Personal Credential selected by its provider name. */
        Personal,

        /** A team connector, by its [ConnectorProvider.key]. */
        Team,
    }

    /**
     * [darkLogo]: whether assets/connector-logos has a dark variant. [task] and [taskZh] are what the
     * Bot offers once it is connected, for the greeting; [instruction] is the same task for its instructions;
     * [tryPrompt] asks for it when Try is tapped, in the chat's language.
     */
    class Tool(
        val key: String,
        val title: String,
        @StringRes val group: Int,
        val kind: Kind,
        val task: String,
        val taskZh: String,
        val instruction: String,
        @StringRes val tryPrompt: Int,
        val darkLogo: Boolean = false,
    )

    /** Every tool the tour can offer, in iOS's table order (Desktop's categories, personal first). */
    val tools = listOf(
        Tool("gmail", "Gmail", R.string.onboarding_tools_personal, Kind.Personal,
            "sum up your recent mail", "整理最近的信", "sum up their three most recent emails without sending anything",
            R.string.onboarding_try_prompt_gmail),
        Tool("google-drive", "Google Drive", R.string.onboarding_tools_personal, Kind.Personal,
            "find the documents you worked on recently", "找出最近編輯過的文件", "list up to three files they edited recently without changing anything",
            R.string.onboarding_try_prompt_google_drive),
        Tool("google-calendar", "Google Calendar", R.string.onboarding_tools_personal, Kind.Personal,
            "see what’s coming up on your calendar", "看看接下來的行程", "list their next three events without changing anything",
            R.string.onboarding_try_prompt_google_calendar),
        Tool("google-sheets", "Google Sheets", R.string.onboarding_tools_personal, Kind.Personal,
            "read a spreadsheet you share a link to", "讀取你貼上連結的試算表", "ask them for a link to a spreadsheet, then read its title and first rows without changing anything",
            R.string.onboarding_try_prompt_google_sheets),
        Tool("google-docs", "Google Docs", R.string.onboarding_tools_personal, Kind.Personal,
            "read a document you share a link to", "讀取你貼上連結的文件", "ask them for a link to a document, then read its title and first paragraph without changing anything",
            R.string.onboarding_try_prompt_google_docs),
        Tool("google-slides", "Google Slides", R.string.onboarding_tools_personal, Kind.Personal,
            "read a presentation you share a link to", "讀取你貼上連結的簡報", "ask them for a link to a presentation, then read its title and slide titles without changing anything",
            R.string.onboarding_try_prompt_google_slides),
        Tool("linear", "Linear", R.string.onboarding_tools_projects, Kind.Team,
            "see what’s on your to-do list", "看看手上有哪些待辦", "list up to three of their open issues",
            R.string.onboarding_try_prompt_linear),
        Tool("jira", "Jira", R.string.onboarding_tools_projects, Kind.Team,
            "see which tickets are assigned to you", "看看指派給你的工單", "list up to three tickets assigned to them",
            R.string.onboarding_try_prompt_jira),
        Tool("asana", "Asana", R.string.onboarding_tools_projects, Kind.Team,
            "see which tasks are on your plate", "看看你手上的任務", "list up to three of their open tasks",
            R.string.onboarding_try_prompt_asana),
        Tool("trello", "Trello", R.string.onboarding_tools_projects, Kind.Team,
            "sum up what’s on your boards", "整理看板上的卡片", "sum up up to three cards on their boards",
            R.string.onboarding_try_prompt_trello),
        Tool("plaud", "Plaud", R.string.onboarding_tools_docs, Kind.Team,
            "sum up your recent recordings", "整理最近的錄音", "sum up their most recent recording",
            R.string.onboarding_try_prompt_plaud),
        Tool("github", "GitHub", R.string.onboarding_tools_code, Kind.Team,
            "catch you up on recent pull requests and issues", "整理最近的 PR 和 issue",
            "list up to three recent pull requests or issues that need their attention",
            R.string.onboarding_try_prompt_github, darkLogo = true),
        Tool("sentry", "Sentry", R.string.onboarding_tools_monitoring, Kind.Team,
            "see which errors happened recently", "看看最近發生了哪些錯誤", "list up to three recent unresolved errors",
            R.string.onboarding_try_prompt_sentry),
    )

    fun tool(key: String) = tools.firstOrNull { it.key == key }

    /**
     * Whether the phone can finish connecting [tool] by itself: a team connector bound by signing in
     * (OAuth or the GitHub App) whose selection key the server answers, or the member's own account
     * (Gmail, Google Drive, Google Calendar), which [ai.nuphos.android.session.ConnectorsStore.startPersonal]
     * signs in to.
     */
    fun isConnectable(tool: Tool, connectKeys: Map<String, String> = CredentialCatalog.CONNECT_KEYS): Boolean = when (tool.kind) {
        Kind.Personal -> true
        Kind.Team -> {
            val connector = ConnectorCatalog.named(tool.key)
            connectKeys[tool.key] != null && connector != null && (connector.oauth || tool.key == "github")
        }
    }

    /** The tools the tour offers, grouped in order. Only ones the phone can connect are listed. */
    fun tourGroups(connectKeys: Map<String, String> = CredentialCatalog.CONNECT_KEYS): List<Pair<Int, List<Tool>>> {
        val groups = mutableListOf<Pair<Int, MutableList<Tool>>>()
        for (tool in tools.filter { isConnectable(it, connectKeys) }) {
            if (groups.lastOrNull()?.first == tool.group) groups.last().second.add(tool)
            else groups.add(tool.group to mutableListOf(tool))
        }
        return groups
    }

    /** The picked keys the first chat offers a Connect button for, in the table's order. */
    fun connectable(picks: List<String>, connectKeys: Map<String, String> = CredentialCatalog.CONNECT_KEYS): List<Tool> =
        tools.filter { it.key in picks && isConnectable(it, connectKeys) }

    /** Names as a sentence would list them: "A", "A and B", "A, B, and C" (zh-Hant: 「A、B 和 C」). */
    fun list(names: List<String>, traditionalChinese: Boolean): String {
        if (names.size <= 1) return names.firstOrNull().orEmpty()
        val head = names.dropLast(1)
        val last = names.last()
        if (traditionalChinese) return "${head.joinToString("、")} 和 $last"
        return if (names.size == 2) "${head[0]} and $last" else "${head.joinToString(", ")}, and $last"
    }

    /**
     * The first message: who the Bot is, that the computer is a trial, then what to do first. Every
     * picked tool is named with its button; one pick says what the Bot will do with it.
     */
    fun greeting(traditionalChinese: Boolean, connectors: List<Tool>): String {
        val introduction = if (traditionalChinese)
            "歡迎！這是 Nuphos 送你的第一台雲端電腦。它附有免費 AI 試用額度，讓你先交給我一件小事，看看 Bot 能怎麼幫你。"
        else "Welcome! This is your first computer from Nuphos, running in the cloud. It comes with free AI trial credit, so you can give me a small task and see what a Bot can do."
        val trial = if (traditionalChinese) "這台雲端電腦是暫時給你試用的。等你想繼續使用，我再帶你連接自己的 AI 訂閱或電腦。"
        else "This computer is for a limited trial. When you’re ready to keep going, I can help you connect your own AI subscription or computer."
        return listOf(introduction, trial, invitation(traditionalChinese, connectors)).joinToString("\n\n")
    }

    private fun invitation(zh: Boolean, connectors: List<Tool>): String {
        // No buttons to point at: nothing picked, so ask instead.
        val first = connectors.firstOrNull() ?: return if (zh) "想先試哪件小事？" else "What would you like to try first?"
        val google = connectors.any { it.kind == Kind.Personal }
        if (connectors.size == 1) {
            val title = first.title
            if (zh) {
                val signIn = if (google) "用你自己的 Google 帳號登入，" else ""
                return "你剛才選了 $title。點下方的「連接 $title」，${signIn}我就能用試用額度幫你${first.taskZh}。"
            }
            return if (google) "You picked $title. Tap Connect $title below, sign in with your own Google account, and I can use your trial credit to ${first.task}."
            else "You picked $title. Tap Connect $title below to try using your trial credit to ${first.task}."
        }
        val names = list(connectors.map { it.title }, zh)
        val googleNote = if (!google) "" else if (zh) "Google 的工具會用你自己的 Google 帳號登入。" else " Google tools sign in with your own Google account."
        return if (zh) "你剛才選了 $names。點下方任一個「連接」按鈕，就能用試用額度一起跑一個小任務，例如${first.taskZh}。$googleNote"
        else "You picked $names. Tap any Connect button below and we can try a small task with your trial credit, like having me ${first.task}.$googleNote"
    }

    /** The onboarding part of the Bot's instructions, after its language and the template's own. */
    fun instructions(connectors: List<Tool>): String {
        val selected = connectors.joinToString(", ") { "${it.title} (${it.key})" }
        val lines = mutableListOf(
            "Android onboarding:",
            "The user has a temporary free computer with free AI trial credit. Do not quote a dollar amount or push them to connect their own subscription or computer before trying it.",
            "Connector interests: ${selected.ifEmpty { "none selected" }}.",
            "These are interests only. The Android onboarding chat offers buttons that start authorization and give this Bot access. If they ask to connect an onboarding connector, point them to its button and wait for confirmation. Never claim access until verified.",
        )
        if (connectors.isEmpty()) {
            lines += "No connector was selected, so offer a small task first, and mention they can connect tools such as their email, calendar or issue tracker later if they want."
        } else {
            lines += "They picked these during onboarding, so open by offering to connect one of them with its button, even when their first message is only a greeting. Keep offering until one is connected or they say no."
            lines += "Small read-only first tasks for what they picked: ${connectors.joinToString("; ") { "${it.title}: ${it.instruction}" }}."
            val google = connectors.filter { it.kind == Kind.Personal }.map { it.title }
            if (google.isNotEmpty()) lines += "${google.joinToString(", ")} use their own Google account (a Personal Credential, not a team connector)."
            lines += "Once a connector is connected and selected, start with a small read-only task, and never send, delete or change anything in it without their explicit confirmation."
        }
        lines += "Bring up their own subscription or computer when they want to continue beyond the trial. Use the Bot’s current name."
        return lines.joinToString("\n")
    }
}
