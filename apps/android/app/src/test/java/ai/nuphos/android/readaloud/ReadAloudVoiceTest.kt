package ai.nuphos.android.readaloud

import ai.nuphos.android.readaloud.ReadAloud.VoiceChoice
import ai.nuphos.android.readaloud.ReadAloud.VoiceInfo
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

/** Which voice a read uses (#6007): only on-device voices, and never the engine's default when it lists others. */
class ReadAloudVoiceTest {
    private data class Fake(
        val name: String,
        val tag: String,
        val onDevice: Boolean = true,
        val quality: Int = 300,
        val latency: Int = 300,
        val locale: Locale = Locale.forLanguageTag(tag),
    )

    private fun info(voice: Fake) = VoiceInfo(voice.locale, voice.onDevice, voice.quality, voice.latency, voice.name)

    private fun choose(locale: String, vararg voices: Fake) =
        ReadAloud.choose(voices.toList(), Locale.forLanguageTag(locale), ::info)

    private fun rank(locale: String, voices: List<Fake>) =
        ReadAloud.rank(voices, Locale.forLanguageTag(locale), ::info).map { it.name }

    /** A voice as Samsung's engine (com.samsung.SMT) reports it: ISO 639-2 language, ISO 3166 alpha-3 region (#7778). */
    private fun samsung(name: String, language: String, country: String, variant: String, quality: Int) =
        Fake(name, "$language-$country", quality = quality, locale = Locale(language, country, variant))

    /** The Galaxy S22's voices in the order its `getVoices()` returned them. */
    private val samsungVoices = listOf(
        samsung("zh-CN-default", "zho", "CHN", "default", 300),
        samsung("en-US-default", "eng", "USA", "default", 300),
        samsung("zh-HK-default", "zho", "HKG", "default", 300),
        samsung("zh-HK-SMTf00", "zho", "HKG", "f00", 400),
        samsung("en-US-SMTf00", "eng", "USA", "f00", 400),
        samsung("zh-CN-SMTf00", "zho", "CHN", "f00", 400),
        samsung("zh-TW-SMTf00", "zho", "TWN", "f00", 400),
        samsung("zh-TW-default", "zho", "TWN", "default", 300),
    )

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

    @Test fun aThreeLetterRegionIsTheSameRegion() {
        val choice = choose("zh-TW", *samsungVoices.toTypedArray()) as VoiceChoice.Listed
        assertEquals("zh-TW-SMTf00", choice.voice.name)
    }

    @Test fun aSimplifiedReplyPicksTheChinaVoiceNotTheFirstListedOfTheSameQuality() {
        val choice = choose("zh-CN", *samsungVoices.toTypedArray()) as VoiceChoice.Listed
        assertEquals("zh-CN-SMTf00", choice.voice.name)
    }

    @Test fun otherRegionsFollowTheReplysRegionEachByQualityThenName() {
        assertEquals(
            listOf("zh-TW-SMTf00", "zh-TW-default", "zh-CN-SMTf00", "zh-HK-SMTf00", "zh-CN-default", "zh-HK-default"),
            rank("zh-TW", samsungVoices),
        )
    }

    @Test fun theOrderDoesNotDependOnTheOrderTheEngineListsVoicesIn() {
        assertEquals(rank("zh-TW", samsungVoices), rank("zh-TW", samsungVoices.reversed()))
        assertEquals(rank("zh-HK", samsungVoices), rank("zh-HK", samsungVoices.shuffled(java.util.Random(7))))
    }

    @Test fun voicesOfOtherLanguagesAndVoicesNotOnTheDeviceAreNotCandidates() {
        val voices = samsungVoices + Fake("zh-TW-network", "zh-TW", onDevice = false, quality = 500)
        assertEquals(listOf("en-US-SMTf00", "en-US-default"), rank("en-US", voices))
        assertEquals(false, rank("zh-TW", voices).contains("zh-TW-network"))
    }
}
