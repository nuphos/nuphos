package ai.nuphos.android.ui.chat

import android.content.Context
import android.media.MediaPlayer
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.widget.MediaController

/**
 * A video on screen, as VideoView draws it, from wherever [video] points the player: VideoView
 * only takes a path or a link, and a video still being fetched is read through a data source.
 * Prepared, it shows its first frame, still, with its controls, until it's played.
 */
internal class VideoSurface(
    context: Context,
    video: MessageVideo,
    onPrepared: () -> Unit,
    onError: () -> Unit,
) : SurfaceView(context), SurfaceHolder.Callback, MediaController.MediaPlayerControl {
    private val player = MediaPlayer()
    private val controls = MediaController(context)
    private var prepared = false
    private var released = false
    private var videoWidth = 0
    private var videoHeight = 0

    init {
        holder.addCallback(this)
        controls.setMediaPlayer(this)
        controls.setAnchorView(this)
        player.setOnPreparedListener { prepared = true; seekTo(1); controls.show(0); onPrepared() }
        player.setOnErrorListener { _, _, _ -> onError(); true }
        player.setOnVideoSizeChangedListener { _, width, height -> videoWidth = width; videoHeight = height; requestLayout() }
        try {
            video.into(player)
            player.prepareAsync()
        } catch (_: Exception) {
            post { onError() }
        }
    }

    /** The video's own shape inside the space given, as VideoView keeps it. */
    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val width = getDefaultSize(videoWidth, widthSpec)
        val height = getDefaultSize(videoHeight, heightSpec)
        if (videoWidth <= 0 || videoHeight <= 0) return setMeasuredDimension(width, height)
        if (videoWidth.toLong() * height > width.toLong() * videoHeight) setMeasuredDimension(width, (width.toLong() * videoHeight / videoWidth).toInt())
        else setMeasuredDimension((height.toLong() * videoWidth / videoHeight).toInt(), height)
    }

    override fun surfaceCreated(holder: SurfaceHolder) { if (!released) player.setDisplay(holder) }
    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
    override fun surfaceDestroyed(holder: SurfaceHolder) { if (!released) player.setDisplay(null) }

    // A tap shows or hides the controls, as on VideoView.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.action == MotionEvent.ACTION_UP) performClick()
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        if (prepared) if (controls.isShowing) controls.hide() else controls.show(0)
        return true
    }

    fun release() { if (!released) { released = true; controls.hide(); player.release() } }

    override fun start() = player.start()
    override fun pause() = player.pause()
    override fun getDuration() = player.duration
    override fun getCurrentPosition() = player.currentPosition
    override fun seekTo(position: Int) = player.seekTo(position)
    override fun isPlaying() = !released && player.isPlaying
    override fun getBufferPercentage() = 0
    override fun canPause() = true
    override fun canSeekBackward() = true
    override fun canSeekForward() = true
    override fun getAudioSessionId() = player.audioSessionId
}
