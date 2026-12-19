package ai.nuphos.android.readaloud

import ai.nuphos.android.readaloud.ReadAloud.VoiceChoice
import ai.nuphos.android.readaloud.ReadAloud.VoiceInfo
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

/** Which voice a read uses (#6007): only on-device voices, and never the engine's default when it lists others. */
class ReadAloudVoiceTest {
    private data class Fake(val name: String, val tag: String, val onDevice: Boolean = true, val quality: Int = 300, val latency: Int = 300)

    private fun choose(locale: String, vararg voices: Fake) =
        ReadAloud.choose(voices.toList(), Locale.forLanguageTag(locale)) {
            VoiceInfo(Locale.forLanguageTag(it.tag), it.onDevice, it.quality, it.latency)
        }

    @Test fun anEngineThatListsNoVoicesPicksItsOwn() {
        assertEquals(VoiceChoice.EngineDefault, choose("en-US"))
    }

    @Test fun listedVoicesThatAllNeedTheNetworkReadNothing() {
        assertEquals(VoiceChoice.None, choose("en-US", Fake("en-us-network", "en-US", onDevice = false)))
    }

    @Test fun listedVoicesInOtherLanguagesOnlyReadNothing() {
        assertEquals(VoiceChoice.None, choose("th-TH", Fake("en-us-local", "en-US"), Fake("th-th-network", "th-TH", onDevice = false)))
    }

    @Test fun picksTheBestOnDeviceVoiceForTheRegion() {
        val choice = choose("en-US",
            Fake("en-us-network", "en-US", onDevice = false, quality = 500),
            Fake("en-gb-local", "en-GB", quality = 500),
            Fake("en-us-low", "en-US", quality = 200),
            Fake("en-us-high", "en-US", quality = 400),
        )
        assertEquals(VoiceChoice.Listed(Fake("en-us-high", "en-US", quality = 400)), choice)
    }

    @Test fun fallsBackToTheSameLanguageInAnotherRegion() {
        val choice = choose("zh-TW", Fake("zh-tw-network", "zh-TW", onDevice = false), Fake("cmn-cn-local", "cmn-CN"))
        assertEquals(VoiceChoice.Listed(Fake("cmn-cn-local", "cmn-CN")), choice)
    }

    @Test fun prefersLowerLatencyAtTheSameQuality() {
        val choice = choose("ja-JP", Fake("slow", "ja-JP", latency = 400), Fake("fast", "ja-JP", latency = 200))
        assertEquals("fast", (choice as VoiceChoice.Listed).voice.name)
    }

    @Test fun theEnginesOwnPickReadsOnlyWhenItIsOnTheDevice() {
        val us = Locale.forLanguageTag("en-US")
        assertEquals(true, ReadAloud.settledOnDevice(null))
        assertEquals(true, ReadAloud.settledOnDevice(VoiceInfo(us, onDevice = true, quality = 300, latency = 300)))
        assertEquals(false, ReadAloud.settledOnDevice(VoiceInfo(us, onDevice = false, quality = 300, latency = 300)))
    }
}
