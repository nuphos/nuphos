package ai.nuphos.android.model

import androidx.annotation.StringRes
import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import kotlinx.serialization.Serializable
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Currency

data class CredentialCatalog(
    val sections: List<Section>,
) {
    data class Provider(
        val optionsKey: String,
        val selectionKey: String,
        val title: String,
        val idKey: String,
        val labelKeys: List<String>,
        val detailKeys: List<String>,
    )

    data class Item(
        val provider: Provider,
        val id: String,
        val label: String,
        val detail: String?,
        // A computer that is offline or has local exec off; listed only while selected, so it can be unticked.
        val unavailable: Boolean = false,
        // The member's own account its provider now refuses, until they sign in to it again.
        val refused: Boolean = false,
    ) {
        /** One of [EXPLICIT_OPT_IN_PERSONAL_PROVIDERS]: it can be ticked, but only by hand. */
        val explicitOptIn: Boolean
            get() = provider.selectionKey == "personalCredentialIds" && id in EXPLICIT_OPT_IN_PERSONAL_PROVIDERS

        /** Picked by All and the defaults, as iOS `Item.selectable`: online, and not left to an explicit choice. */
        val selectable: Boolean get() = !unavailable && !explicitOptIn
    }

    data class Section(val provider: Provider, val items: List<Item>)

    val isEmpty: Boolean get() = sections.isEmpty()
    val allItems: List<Item> get() = sections.flatMap { it.items }

    /** The member's own providers with an account that still works. */
    val connectedPersonal: Set<String>
        get() = allItems.filter { it.provider.selectionKey == "personalCredentialIds" && !it.refused }.map { it.id }.toSet()

    /**
     * Only what answers a question asking for [providers], as the server decides: a credential of that
     * kind, or the member's own one of that name. The team's own Monid key answers for Monid as the
     * included one does. Null keeps everything.
     */
    fun answering(providers: List<String>?): CredentialCatalog {
        if (providers == null) return this
        val keys = providers.mapNotNull { CONNECT_KEYS[it] }.toMutableSet()
        if ("managedConnectorIds" in keys) keys += "monidIntegrationIds"
        return CredentialCatalog(sections.mapNotNull { section ->
            val items = section.items.filter {
                it.provider.selectionKey in keys || (it.provider.selectionKey == "personalCredentialIds" && it.id in providers)
            }
            if (items.isEmpty()) null else Section(section.provider, items)
        })
    }

    constructor(json: JsonValue, providers: List<Provider> = PROVIDERS) : this(
        providers.mapNotNull { provider ->
            val rows = json[provider.optionsKey]?.arrayValue ?: emptyList()
            val items = rows.mapNotNull { row ->
                val id = row[provider.idKey]?.stringValue ?: return@mapNotNull null
                val label = provider.labelKeys.firstNotNullOfOrNull { row[it]?.stringValue?.takeIf { v -> v.isNotEmpty() } } ?: id
                val detail = provider.detailKeys.firstNotNullOfOrNull {
                    row[it]?.stringValue?.takeIf { v -> v.isNotEmpty() && v != label }
                }
                val unavailable = provider.optionsKey == "devices" && row["available"]?.boolValue == false
                Item(provider, id, label, when (provider.optionsKey) {
                    "devices" -> computerDetail(detail, unavailable)
                    "managedConnectors" -> includedUsage(row)
                    "monidIntegrations" -> detail?.let { Words(R.string.storetext_credentials_vault, it) }
                    else -> detail
                }, unavailable, refused = row["status"]?.stringValue == "reconnect_required")
            }
            if (items.isEmpty()) null else Section(provider, items)
        },
    )

    companion object {
        /**
         * The member's own credentials "All" never covers, as the backend's `EXPLICIT_OPT_IN_PERSONAL_PROVIDERS`.
         * With All on, the server takes one listed in the selection as chosen by hand, so it must not be added here.
         */
        val EXPLICIT_OPT_IN_PERSONAL_PROVIDERS = setOf("robinhood")

        /** The backend's `CONNECTABLE_PROVIDERS`: the selection key an integration question's provider is answered by. */
        val CONNECT_KEYS = mapOf(
            "github" to "githubInstallationIds", "gitlab" to "gitlabBindingIds", "linear" to "linearWorkspaceIds",
            "jira" to "jiraSiteIds", "asana" to "asanaAccountIds", "sentry" to "sentryAccountIds",
            "posthog" to "posthogIntegrationIds", "plaud" to "plaudAccountIds", "grafana" to "grafanaInstanceIds",
            "sonarqube" to "sonarqubeIntegrationIds", "notion" to "notionIntegrationIds", "upstash" to "upstashAccountIds",
            "resend" to "resendIntegrationIds", "trello" to "trelloIntegrationIds", "figma" to "figmaIntegrationIds", "supabase" to "supabaseIntegrationIds", "vercel" to "vercelIntegrationIds", "canva" to "canvaIntegrationIds", "cloudflare" to "cloudflareAccountIds",
            "betterstack" to "betterStackIntegrationIds", "uptime-kuma" to "uptimeKumaInstanceIds",
            "tailscale" to "tailscaleClientIds", "zeabur" to "zeaburIds", "vanta" to "vantaIntegrationIds",
            "secureframe" to "secureframeIntegrationIds", "aws" to "awsRoleIds", "gcp" to "gcpServiceAccountIds",
            "azure" to "azureAccountIds", "linode" to "linodeAccountIds", "hetzner" to "hetznerAccountIds",
            "tencent" to "tencentAccountIds", "aliyun" to "aliyunAccountIds", "volcengine" to "volcengineAccountIds",
            "huawei" to "huaweiAccountIds", "onprem-k8s" to "onpremClusterIds", "monid" to "managedConnectorIds",
        )

        /** What a connector included with the plan has used this month, as the desktop's `managedPickerSublabel`. */
        private fun includedUsage(row: JsonValue): String? {
            if (row["status"]?.stringValue == "exhausted") return Words(R.string.storetext_credentials_included_limit)
            val spent = row["spentUsd"]?.numberValue ?: return null
            val included = row["includedUsd"]?.numberValue ?: return null
            val dollars = NumberFormat.getCurrencyInstance().apply {
                currency = Currency.getInstance("USD")
                minimumFractionDigits = 2
                maximumFractionDigits = 2
                roundingMode = RoundingMode.HALF_UP
            }
            return Words(R.string.storetext_credentials_included_usage,
                dollars.format(maxOf(0.0, spent)), dollars.format(maxOf(0.0, included)))
        }

        private fun computerDetail(platform: String?, unavailable: Boolean): String? {
            val name = platform?.let(::platformName)
            return if (unavailable) listOfNotNull(name, Words(R.string.storetext_credentials_unavailable)).joinToString(" · ") else name
        }

        private fun platformName(platform: String) = when (platform) {
            "darwin" -> "macOS"
            "win32" -> "Windows"
            "linux" -> "Linux"
            else -> platform
        }

        val PROVIDERS = listOf(
            Provider("devices", "deviceIds", "Computers", "deviceId", listOf("label"), listOf("platform")),
            Provider("awsRoles", "awsRoleIds", "AWS", "roleId", listOf("accountAlias", "accountId"), listOf("roleArn")),
            Provider("gcpServiceAccounts", "gcpServiceAccountIds", "Google Cloud / Firebase", "serviceAccountId", listOf("projectId"), listOf("serviceAccountEmail")),
            Provider("azureAccounts", "azureAccountIds", "Azure", "accountId", listOf("label"), listOf("subscriptionId")),
            Provider("linodeAccounts", "linodeAccountIds", "Linode", "accountId", listOf("label"), emptyList()),
            Provider("hetznerAccounts", "hetznerAccountIds", "Hetzner", "accountId", listOf("label"), emptyList()),
            Provider("tencentAccounts", "tencentAccountIds", "Tencent Cloud", "accountId", listOf("label"), listOf("roleArn")),
            Provider("aliyunAccounts", "aliyunAccountIds", "Alibaba Cloud", "accountId", listOf("label"), listOf("roleArn")),
            Provider("volcengineAccounts", "volcengineAccountIds", "Volcengine", "accountId", listOf("label"), listOf("roleTrn")),
            Provider("huaweiAccounts", "huaweiAccountIds", "Huawei Cloud", "accountId", listOf("label"), listOf("domainId")),
            Provider("zeaburProviders", "zeaburIds", "Zeabur", "zeaburId", listOf("name"), listOf("kind")),
            Provider("onpremClusters", "onpremClusterIds", "Clusters", "clusterId", listOf("label"), listOf("contextName")),
            Provider("tailscaleClients", "tailscaleClientIds", "Tailscale", "clientId", listOf("label"), listOf("oauthClientId")),
            Provider("betterStackIntegrations", "betterStackIntegrationIds", "Better Stack", "integrationId", listOf("label"), emptyList()),
            Provider("uptimeKumaInstances", "uptimeKumaInstanceIds", "Uptime Kuma", "instanceId", listOf("label"), listOf("baseUrl")),
            Provider("sentryAccounts", "sentryAccountIds", "Sentry", "accountId", listOf("label"), listOf("userEmail")),
            Provider("linearWorkspaces", "linearWorkspaceIds", "Linear", "workspaceId", listOf("label", "workspaceName"), listOf("workspaceName")),
            Provider("jiraSites", "jiraSiteIds", "Jira", "siteId", listOf("label"), listOf("siteUrl")),
            Provider("trelloIntegrations", "trelloIntegrationIds", "Trello", "integrationId", listOf("label"), listOf("username")),
            Provider("figmaIntegrations", "figmaIntegrationIds", "Figma", "integrationId", listOf("label"), listOf("handle")),
            Provider("supabaseIntegrations", "supabaseIntegrationIds", "Supabase", "integrationId", listOf("label"), listOf("handle")),
            Provider("vercelIntegrations", "vercelIntegrationIds", "Vercel", "integrationId", listOf("label"), listOf("handle")),
            Provider("canvaIntegrations", "canvaIntegrationIds", "Canva", "integrationId", listOf("label"), listOf("handle")),
            Provider("asanaAccounts", "asanaAccountIds", "Asana", "accountId", listOf("label"), listOf("accountEmail")),
            Provider("plaudAccounts", "plaudAccountIds", "Plaud", "bindingId", listOf("label"), emptyList()),
            Provider("vantaIntegrations", "vantaIntegrationIds", "Vanta", "integrationId", listOf("label"), emptyList()),
            Provider("secureframeIntegrations", "secureframeIntegrationIds", "Secureframe", "integrationId", listOf("label"), listOf("region")),
            Provider("resendIntegrations", "resendIntegrationIds", "Resend", "integrationId", listOf("label"), listOf("permission")),
        )

        // New-composer catalog parity with iOS. Stored conversation parsing and its
        // existing wire keys keep using PROVIDERS, so opening a chat cannot expand access.
        val NEW_CONVERSATION_PROVIDERS = PROVIDERS + listOf(
            Provider("posthogIntegrations", "posthogIntegrationIds", "PostHog", "integrationId", listOf("label"), listOf("apiBaseUrl")),
            Provider("githubInstallations", "githubInstallationIds", "GitHub", "installationId", listOf("accountLogin"), listOf("accountType")),
            Provider("gitlabBindings", "gitlabBindingIds", "GitLab", "bindingId", listOf("username"), listOf("hostUrl")),
            Provider("grafanaInstances", "grafanaInstanceIds", "Grafana", "instanceId", listOf("name"), listOf("grafanaUrl")),
            Provider("sonarqubeIntegrations", "sonarqubeIntegrationIds", "SonarQube", "integrationId", listOf("label"), listOf("baseUrl")),
            Provider("notionIntegrations", "notionIntegrationIds", "Notion", "integrationId", listOf("label"), listOf("workspaceName")),
            Provider("upstashAccounts", "upstashAccountIds", "Upstash", "accountId", listOf("label"), listOf("email")),
            Provider("cloudflareAccounts", "cloudflareAccountIds", "Cloudflare", "accountId", listOf("accountName"), listOf("accountId")),
            // Monid from the team's included budget, then the team's own keys kept in the Vault.
            Provider("managedConnectors", "managedConnectorIds", "Monid", "id", listOf("label"), emptyList()),
            Provider("monidIntegrations", "monidIntegrationIds", "Monid", "integrationId", listOf("label"), listOf("vaultItemName")),
            // The member's own GitHub / Linear, where the team has no binding of it; its id is the provider.
            Provider("personalCredentials", "personalCredentialIds", "Personal Credentials", "provider", listOf("login"), listOf("provider")),
        )
    }
}

@Serializable
data class CredentialSelection(
    val ids: Map<String, Set<String>> = emptyMap(),
    @kotlinx.serialization.Transient val newConversation: Boolean = false,
    /**
     * The kinds a stored selection had, an explicit empty one included; null for one not read from storage.
     * Such a selection sends only these and the kinds changed here: for several kinds a missing key
     * means "all", which an empty list would revoke.
     */
    @kotlinx.serialization.Transient val stored: Set<String>? = null,
    /**
     * All: every credential (or computer) the owner can use when the server reads the selection, ones
     * added later included, as the desktop's `allCredentials` / `allDevices`. Narrowing a scope here
     * turns its All off; adding to it keeps All.
     */
    val allCredentials: Boolean = false,
    val allDevices: Boolean = false,
) {
    val isEmpty: Boolean get() = ids.values.all { it.isEmpty() }
    val count: Int get() = ids.values.sumOf { it.size }

    /** Count in one Access scope, matching iOS `CredentialSelection.count(in:)`. */
    fun count(devices: Boolean): Int {
        val deviceCount = ids["deviceIds"]?.size ?: 0
        return if (devices) deviceCount else count - deviceCount
    }

    fun contains(item: CredentialCatalog.Item): Boolean =
        ids[item.provider.selectionKey]?.contains(item.id) == true

    fun toggle(item: CredentialCatalog.Item): CredentialSelection {
        val set = (ids[item.provider.selectionKey] ?: emptySet()).toMutableSet()
        if (set.add(item.id)) return copy(ids = ids + (item.provider.selectionKey to set))
        set.remove(item.id)
        val computer = item.provider.selectionKey == "deviceIds"
        return copy(ids = ids + (item.provider.selectionKey to set),
            allCredentials = allCredentials && computer, allDevices = allDevices && !computer)
    }

    /**
     * Fresh composer defaults: All, so ones added later are included too, with every usable one ticked,
     * Resend, Trello and the member's own Personal Credentials included, as the desktop's
     * `defaultCredentialAccess` (#4940). Never used for stored chats.
     */
    fun selectDefaults(catalog: CredentialCatalog): CredentialSelection {
        val usable = catalog.allItems.filter { it.selectable }
        val defaults = usable.groupBy { it.provider.selectionKey }.mapValues { (_, items) -> items.map { it.id }.toSet() }
        return copy(newConversation = true, allCredentials = true, allDevices = true,
            ids = ids.mapValues { (key, selected) -> selected + defaults[key].orEmpty() } + defaults.filterKeys { it !in ids })
    }

    /** Add usable computers without revoking an already selected unavailable computer. */
    fun selectAllComputers(catalog: CredentialCatalog): CredentialSelection {
        val usable = catalog.allItems.filter { it.provider.optionsKey == "devices" && !it.unavailable }
        return copy(ids = ids + ("deviceIds" to (ids["deviceIds"].orEmpty() + usable.map { it.id })))
    }

    fun containsAllComputers(catalog: CredentialCatalog): Boolean {
        val usable = catalog.allItems.filter { it.provider.optionsKey == "devices" && !it.unavailable }
        return usable.isNotEmpty() && usable.all(::contains)
    }

    fun clearComputers(): CredentialSelection = copy(ids = ids + ("deviceIds" to emptySet()), allDevices = false)

    /**
     * Nothing but computers, as iOS `clearAll(scope: .credentials)`: every kind is an explicit empty
     * list, since the server reads several unset ones as "all".
     */
    fun clearCredentials(): CredentialSelection = copy(
        ids = ids + CredentialCatalog.NEW_CONVERSATION_PROVIDERS.map { it.selectionKey }.filter { it != "deviceIds" }
            .associateWith { emptySet() },
        allCredentials = false,
    )

    fun isAll(devices: Boolean): Boolean = if (devices) allDevices else allCredentials

    /**
     * The picker's All switch, as iOS `setAll` (#6101): every usable one of the scope is ticked either
     * way, and on also covers ones added later; off leaves the ticks as they are.
     */
    fun setAll(on: Boolean, catalog: CredentialCatalog, devices: Boolean): CredentialSelection {
        val usable = catalog.allItems.filter { (it.provider.optionsKey == "devices") == devices && it.selectable }
            .groupBy { it.provider.selectionKey }
        val ticked = ids + usable.mapValues { (key, items) -> ids[key].orEmpty() + items.map { it.id } }
        return if (devices) copy(ids = ticked, allDevices = on) else copy(ids = ticked, allCredentials = on)
    }

    // The flags are sent only when on: the server reads a missing one as off, so a narrowed All is stored as the list.
    val json: JsonValue
        get() = JsonValue.Obj(
            CredentialCatalog.NEW_CONVERSATION_PROVIDERS.filter {
                stored?.let { kinds -> it.selectionKey in kinds || it.selectionKey in ids }
                    ?: (newConversation || it in CredentialCatalog.PROVIDERS)
            }.associate { provider ->
                provider.selectionKey to JsonValue.Arr(
                    (ids[provider.selectionKey] ?: emptySet()).sorted().map { JsonValue.Str(it) },
                )
            } + listOfNotNull(
                ("allCredentials" to JsonValue.Bool(true)).takeIf { allCredentials },
                ("allDevices" to JsonValue.Bool(true)).takeIf { allDevices },
            ),
        )

    /**
     * A stored conversation's selection in every kind this build knows: [json] sends back the kinds it
     * had and those changed since, and the server keeps the rest as stored.
     */
    constructor(json: JsonValue) : this(
        CredentialCatalog.NEW_CONVERSATION_PROVIDERS.mapNotNull { provider ->
            val set = json[provider.selectionKey]?.arrayValue?.mapNotNull { it.stringValue }?.toSet().orEmpty()
            if (set.isEmpty()) null else provider.selectionKey to set
        }.toMap(),
        // null is unset, as the server reads it; anything else is stored, and a value that
        // isn't a list is sent back as an empty one rather than left to mean "all".
        // A null managed connector is none: the server refuses it, so it is not shown ticked.
        stored = CredentialCatalog.NEW_CONVERSATION_PROVIDERS.map { it.selectionKey }
            .filter { json[it]?.isNull == false || (it == "managedConnectorIds" && json[it] != null) }.toSet(),
        allCredentials = json["allCredentials"]?.boolValue == true,
        allDevices = json["allDevices"]?.boolValue == true,
    )

    /**
     * What a stored selection reaches: each kind the server reads as every one when unset, and every
     * usable row of a scope whose All is on, so the picker shows what the agent can use and an edit
     * there stores it as a list (#4034). Neither reaches one that needs an explicit choice.
     * Mirrors iOS `CredentialSelection.reaching(_:)`.
     */
    fun reaching(catalog: CredentialCatalog?): CredentialSelection {
        if (catalog == null) return this
        val extra = catalog.allItems
            .filter { item ->
                val key = item.provider.selectionKey
                val unset = key in TEAM_WIDE_WHEN_UNSET && (stored != null && key !in stored)
                val all = isAll(key == "deviceIds")
                item.selectable && (unset || all)
            }
            .groupBy { it.provider.selectionKey }
        if (extra.isEmpty()) return this
        return copy(ids = ids + extra.mapValues { (key, items) -> ids[key].orEmpty() + items.map { it.id } })
    }

    fun pruned(catalog: CredentialCatalog): CredentialSelection {
        val valid = catalog.allItems.groupBy { it.provider.selectionKey }.mapValues { e -> e.value.map { it.id }.toSet() }
        return copy(ids = ids.mapValues { (key, set) -> set.intersect(valid[key] ?: emptySet()) })
    }

    companion object {
        private val TEAM_WIDE_WHEN_UNSET = setOf(
            "githubInstallationIds", "gitlabBindingIds", "grafanaInstanceIds", "sonarqubeIntegrationIds",
            "notionIntegrationIds", "upstashAccountIds", "cloudflareAccountIds", "instaboxAccountIds", "managedConnectorIds",
            "personalCredentialIds",
        )
    }
}

enum class PermissionMode(val raw: String, @StringRes private val titleId: Int, @StringRes private val subtitleId: Int) {
    Auto("auto", R.string.auto_mode, R.string.storetext_permission_auto_subtitle),
    Bypass("bypass", R.string.bypass_permissions, R.string.storetext_permission_bypass_subtitle);

    val title: String get() = Words(titleId)
    val subtitle: String get() = Words(subtitleId)

    companion object {
        /** The stored pick for new conversations: none yet is Full Access, as on Desktop and iOS; an unknown one is Auto Mode. */
        fun from(raw: String?) = if (raw == null) Bypass else entries.firstOrNull { it.raw == raw } ?: Auto
    }
}
