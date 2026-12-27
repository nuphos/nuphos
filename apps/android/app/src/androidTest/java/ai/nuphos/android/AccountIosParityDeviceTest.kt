package ai.nuphos.android

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.ui.profile.ProfileContent
import ai.nuphos.android.ui.profile.AccountSheet
import ai.nuphos.android.ui.profile.PushedPage
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Layout rules taken from the iOS Account page (apps/ios/nuphos-ios/Views/Home/ProfileSheet.swift). */
@RunWith(AndroidJUnit4::class)
class AccountIosParityDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val calls = mutableListOf<String>()

    private fun render() = compose.setContent {
        NuphosTheme {
            Surface(Modifier.fillMaxSize()) {
                ProfileContent(
                    canWithdraw = true, consentBusy = false, consentError = null,
                    onDevices = { calls += "devices" }, onTwoFactor = { calls += "twoFactor" }, onVault = { calls += "vault" },
                    onPrivacy = {}, onWithdraw = {}, onDeletion = { calls += "delete" },
                    voiceSettings = { Text("Synthetic voice settings") },
                )
            }
        }
    }

    private fun top(text: String) = compose.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y

    @Test fun vaultSitsBetweenDevicesAndTwoFactorLikeIos() {
        render()
        val line = compose.onNodeWithTag("profile-account-line-vault").fetchSemanticsNode().positionInRoot.y
        assertTrue(top("Devices & AI tools") < top("Vault"))
        assertTrue(top("Vault") < line && line < top("Two-factor authentication"))
        compose.onNodeWithText("Vault").performClick()
        compose.onNodeWithText("Two-factor authentication").performClick()
        assertEquals(listOf("vault", "twoFactor"), calls)
    }

    @Test fun sectionHeadersUseTheInsetGroupedHeaderHeight() {
        render()
        compose.onNodeWithTag("profile-header-Account").assertHeightIsAtLeast(40.dp)
        compose.onNodeWithTag("profile-header-Danger zone").performScrollTo().assertHeightIsAtLeast(40.dp)
    }

    @Test fun footerStacksLogoNameAndVersion() {
        render()
        compose.onNodeWithTag("account-version").performScrollTo()
        assertTrue(top("Nuphos") < compose.onNodeWithTag("account-version").fetchSemanticsNode().positionInRoot.y)
        compose.onNodeWithText("Delete account").performScrollTo().performClick()
        assertEquals(listOf("delete"), calls)
    }

    @Test fun rootPageClosesWithANamedCloseButton() {
        var open by mutableStateOf(true)
        compose.setContent {
            NuphosTheme {
                if (open) AccountSheet({ open = false }) { close ->
                    PushedPage("Account", close, root = true) { Text("Body") }
                }
            }
        }
        compose.onNodeWithContentDescription("Close account").performClick()
        compose.waitUntil(5_000) { !open }
        compose.onNodeWithTag("account-page-title").assertDoesNotExist()
    }
}
