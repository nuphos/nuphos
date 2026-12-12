package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.AttachmentTransfers.Progress
import ai.nuphos.android.data.AttachmentTransfers.Stage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UploadLineTest {
    @Test fun onceEveryByteIsOutTheMessageReadsAsSending() {
        assertEquals(UploadLine.Sending, uploadLine(Progress(Stage.Finalizing, filesSent = true)))
    }

    @Test fun theOtherStagesKeepTheirWords() {
        assertEquals(UploadLine.Preparing, uploadLine(Progress(Stage.Intent)))
        assertEquals(UploadLine.Uploading, uploadLine(Progress(Stage.Uploading, "a1", 1, 2)))
        // A retried upload checks the group before sending anything.
        assertEquals(UploadLine.Checking, uploadLine(Progress(Stage.Finalizing)))
        assertEquals(UploadLine.Ready, uploadLine(Progress(Stage.Ready, filesSent = true)))
    }

    @Test fun theBarFillsOnlyWhileBytesAreGoingOut() {
        assertEquals(0.25f, uploadedFraction(Progress(Stage.Uploading, "a1", 1_250_000, 5_000_000))!!, 0.0001f)
        // No share to show: it sweeps instead, as iOS.
        assertNull(uploadedFraction(Progress(Stage.Uploading, "a1", 0, 0)))
        assertNull(uploadedFraction(Progress(Stage.Uploading, "a1", 5, 5)))
        assertNull(uploadedFraction(Progress(Stage.Intent)))
        assertNull(uploadedFraction(Progress(Stage.Finalizing, filesSent = true)))
    }

    @Test fun thePhotoPickerTakesSixAsIos() {
        assertEquals(6, PhotoLimit)
    }
}
