package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.components.StatusBadge
import ai.nuphos.android.ui.plans.PlanSteps
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource

/** The plan id a plan-proposing tool returned, matching iOS ToolCallRow.planId. */
internal val ChatPart.Tool.planId: String?
    get() {
        if (toolName !in setOf("plan_create", "database_change_propose")) return null
        val out = output ?: return null
        return listOf(out["planId"], out["id"], out["plan"]?.get("planId"), out["plan"]?.get("id"))
            .firstNotNullOfOrNull { it?.stringValue ?: it?.numberValue?.toLong()?.toString() }
    }

/**
 * iOS PlanCard: title, status, overview, steps and cost/risk facts, with
 * Approve / Request changes / Reject only while the plan is still proposed and
 * the conversation is writable. Polls while the plan is active.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun InlinePlanCard(planId: String, session: ChatSession) {
    val state = remember(planId, session) { InlinePlanState() }
    val plan = state.plan
    val error = state.error
    val busy = state.busy
    var revise by remember(planId, session) { mutableStateOf(false) }
    var reason by remember(planId, session) { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    LaunchedEffect(planId, session) {
        while (state.refresh { session.plan(planId) }) delay(1500)
    }
    fun decide(approve: Boolean) {
        scope.launch {
            state.decide(session.readOnly, session.isStreaming, approve) { id ->
                if (approve) session.approvePlan(id) else session.rejectPlan(id)
            }
        }
    }
    Surface(
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("inline-plan:$planId"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val p = plan
            if (p == null) {
                if (error != null) Text(error.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    NuphosSpinner(Modifier.size(16.dp))
                    Text(stringResource(R.string.chat_plan_loading), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                return@Column
            }
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(stringResource(R.string.chat_plan_number, p.number?.toString() ?: p.id), style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(p.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                }
                StatusBadge(p.status)
            }
            if (p.overview.isNotEmpty()) SelectionContainer { Text(p.overview, style = MaterialTheme.typography.bodyMedium) }
            if (p.steps.isNotEmpty()) PlanSteps(p.steps)
            val facts = buildList {
                p.costSummary?.takeIf { it.isNotEmpty() }?.let { add(stringResource(R.string.chat_plan_cost) to it) }
                p.riskWorstCase?.takeIf { it.isNotEmpty() }?.let { add(stringResource(R.string.chat_plan_worst_case) to it) }
                if (p.riskMitigations.isNotEmpty()) add(stringResource(R.string.chat_plan_mitigations) to p.riskMitigations.joinToString(" · "))
                p.approvalProgress?.let { ap ->
                    val remaining = maxOf(0, ap.minimumOtherApprovals - ap.otherApprovals)
                    if (!ap.satisfied && p.status == "proposed" && remaining > 0) add(stringResource(R.string.chat_plan_approvals) to pluralStringResource(R.plurals.chat_plan_approvals_waiting, remaining, remaining))
                }
            }
            facts.forEach { (label, value) ->
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("$label:", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(value, style = MaterialTheme.typography.labelSmall)
                }
            }
            if (p.status == "proposed" && !session.readOnly) {
                val enabled = !busy && !session.isStreaming
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    NuphosFilledButton(enabled = enabled && p.isReadyForApproval, onClick = { decide(approve = true) }) { Text(stringResource(R.string.approve)) }
                    NuphosTonalButton(enabled = enabled, onClick = { revise = true }) { Text(stringResource(R.string.chat_plan_request_changes)) }
                    NuphosTonalButton(enabled = enabled, onClick = { decide(approve = false) },
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text(stringResource(R.string.chat_plan_reject)) }
                }
            }
            if (p.status == "proposed" && !p.isReadyForApproval) {
                Text(stringResource(R.string.chat_plan_still_drafting),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (error != null) Text(error.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
    if (revise) NuphosAlertDialog(onDismissRequest = { revise = false }, title = { Text(stringResource(R.string.chat_plan_request_changes)) },
        text = { NuphosFormField(reason, { reason = it }, label = { Text(stringResource(R.string.chat_plan_change_prompt)) }) },
        confirmButton = { NuphosDialogButton(enabled = reason.isNotBlank(), onClick = { session.requestPlanChanges(reason); reason = ""; revise = false }) { Text(stringResource(R.string.send)) } },
        dismissButton = { NuphosDialogButton(onClick = { revise = false }) { Text(stringResource(R.string.cancel)) } })
}
