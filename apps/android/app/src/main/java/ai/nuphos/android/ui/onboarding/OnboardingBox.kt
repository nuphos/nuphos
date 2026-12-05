package ai.nuphos.android.ui.onboarding

import android.graphics.BlurMaskFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Canvas as ImageCanvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.graphics.withMatrix
import androidx.core.graphics.withTranslation
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.agentImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.toBitmap
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A Core Animation `CATransform3D`: row vectors, so `a * b` applies [a] first, then [b], as
 * `CATransform3DConcat(a, b)`. [m] is m11…m44 row by row.
 */
internal class Transform3D(val m: DoubleArray) {
    operator fun get(row: Int, column: Int) = m[(row - 1) * 4 + (column - 1)]

    operator fun times(other: Transform3D): Transform3D {
        val out = DoubleArray(16)
        for (r in 0 until 4) for (c in 0 until 4) {
            var sum = 0.0
            for (k in 0 until 4) sum += m[r * 4 + k] * other.m[k * 4 + c]
            out[r * 4 + c] = sum
        }
        return Transform3D(out)
    }

    /** Where a point of a flat view at (x, y) lands on screen, as SwiftUI's `ProjectionTransform`. */
    fun project(x: Double, y: Double): Offset {
        val w = x * this[1, 4] + y * this[2, 4] + this[4, 4]
        return Offset(((x * this[1, 1] + y * this[2, 1] + this[4, 1]) / w).toFloat(), ((x * this[1, 2] + y * this[2, 2] + this[4, 2]) / w).toFloat())
    }

    /** The same projection as an Android matrix, for drawing a face in its own coordinates. */
    fun matrix(): Matrix = Matrix().apply {
        setValues(floatArrayOf(this@Transform3D[1, 1].toFloat(), this@Transform3D[2, 1].toFloat(), this@Transform3D[4, 1].toFloat(),
            this@Transform3D[1, 2].toFloat(), this@Transform3D[2, 2].toFloat(), this@Transform3D[4, 2].toFloat(),
            this@Transform3D[1, 4].toFloat(), this@Transform3D[2, 4].toFloat(), this@Transform3D[4, 4].toFloat()))
    }

    companion object {
        val identity get() = Transform3D(doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0))

        fun translation(x: Double, y: Double, z: Double) = identity.also { it.m[12] = x; it.m[13] = y; it.m[14] = z }

        /** `CATransform3DMakeRotation(angle, x, y, z)`. */
        fun rotation(angle: Double, x: Double, y: Double, z: Double): Transform3D {
            val length = sqrt(x * x + y * y + z * z)
            val (a, b, c) = Triple(x / length, y / length, z / length)
            val cs = cos(angle)
            val sn = sin(angle)
            val t = 1 - cs
            return Transform3D(doubleArrayOf(
                t * a * a + cs, t * a * b + sn * c, t * a * c - sn * b, 0.0,
                t * a * b - sn * c, t * b * b + cs, t * b * c + sn * a, 0.0,
                t * a * c + sn * b, t * b * c - sn * a, t * c * c + cs, 0.0,
                0.0, 0.0, 0.0, 1.0,
            ))
        }

        fun perspective(m34: Double) = identity.also { it.m[11] = m34 }
    }
}

/** Where each face of the box sits in 3D, and where it lands on screen. As iOS `BoxGeometry`, in dp. */
internal class BoxGeometry(val side: Double, val turn: Double) {
    /** The box is 5 cm tall on a 12.7 cm square, as Desktop draws it. */
    val height get() = side * 56 / 168
    val angle get() = turn * 68 * PI / 180
    val frameWidth get() = side * 1.5
    val frameHeight get() = side * 1.35

    /** Turns the whole box, then centres it, so it stays in the middle of its frame as it turns. */
    private val rig: Transform3D get() = Transform3D.rotation(angle, 1.0, 0.0, 0.0) *
        Transform3D.translation(0.0, height * sin(angle) / 2, 0.0) *
        Transform3D.perspective(-1 / (side * 14)) *
        Transform3D.translation(frameWidth / 2, frameHeight / 2, 0.0)

    val top get() = Transform3D.translation(-side / 2, 0.0, 0.0) * Transform3D.rotation(0.0, 1.0, 0.0, 0.0) *
        Transform3D.translation(0.0, -side / 2, height) * rig

    /** One layer of the body, from the desk (0) up to just under the top. */
    fun slice(index: Int) = Transform3D.translation(-side / 2, -side / 2, height * index / SLICES) * rig

    val ground get() = Transform3D.translation(-side / 2 - SHADOW_ROOM, -side / 2 - SHADOW_ROOM, 0.0) * rig

    /** Hangs from the top's near edge down to the desk. */
    val front get() = Transform3D.translation(-side / 2, 0.0, 0.0) * Transform3D.rotation(-PI / 2, 1.0, 0.0, 0.0) *
        Transform3D.translation(0.0, side / 2, height) * rig

    /** A point on the box's front, as a fraction across it and down it, in the frame's coordinates. */
    fun frontPoint(x: Double, y: Double): Offset = front.project(x * side, y * height)

    companion object {
        const val SLICES = 40
        const val SHADOW_ROOM = 40.0
    }
}

private fun hex(value: Long) = Color(0xFF000000 or value)

/** Draws [block] in a face's own coordinates, projected by [transform]. */
private inline fun DrawScope.face(transform: Transform3D, block: DrawScope.() -> Unit) {
    drawContext.canvas.nativeCanvas.withMatrix(transform.matrix()) { this@face.block() }
}

private fun rounded(rect: Rect, top: Float, bottom: Float) = Path().apply {
    addRoundRect(RoundRect(rect, CornerRadius(top), CornerRadius(top), CornerRadius(bottom), CornerRadius(bottom)))
}

private fun blurred(color: Color, radius: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color.toArgb()
    if (radius > 0) maskFilter = BlurMaskFilter(radius, BlurMaskFilter.Blur.NORMAL)
}

/** The box's paints and face artwork, made once per composition and reused on every frame. */
private class BoxPaints {
    val shadow = blurred(Color.Black.copy(alpha = 0.3f), 10f)
    val glow = blurred(Color.Transparent, 3f)
    val light = Paint(Paint.ANTI_ALIAS_FLAG)
    val art = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    val top = FaceArt()
    val front = FaceArt()
}

/**
 * A face's flat artwork, drawn off screen and laid onto the face's projected outline with a bitmap
 * mesh. The face's content is never drawn under a perspective matrix: the emulator's host renderer
 * (`swiftshader_indirect`) exits when gradients and vectors are drawn that way. The artwork is drawn
 * again only when [key] changes.
 */
private class FaceArt {
    private var key: Any? = null
    private var bitmap: ImageBitmap? = null
    private val scope = CanvasDrawScope()
    private val vertices = FloatArray((MESH + 1) * (MESH + 1) * 2)

    /**
     * Draws [content], [width] by [height] dp in the face's own coordinates, onto the face placed by
     * [transform]. [key] holds everything [content] depends on.
     */
    fun DrawScope.drawFace(transform: Transform3D, key: Any, width: Float, height: Float, paint: Paint,
        content: DrawScope.() -> Unit) {
        val fullWidth = width + 2 * PAD
        val fullHeight = height + 2 * PAD
        val pixelWidth = ceil(fullWidth * density).toInt()
        val pixelHeight = ceil(fullHeight * density).toInt()
        val reusable = bitmap?.takeIf { it.width == pixelWidth && it.height == pixelHeight }
        val image = if (reusable != null && key == this@FaceArt.key) reusable else {
            val target = reusable ?: ImageBitmap(pixelWidth, pixelHeight)
            target.asAndroidBitmap().eraseColor(android.graphics.Color.TRANSPARENT)
            val canvas = ImageCanvas(target)
            scope.draw(Density(density), LayoutDirection.Ltr, canvas, Size(pixelWidth.toFloat(), pixelHeight.toFloat())) {
                canvas.nativeCanvas.scale(pixelWidth / fullWidth, pixelHeight / fullHeight)
                canvas.nativeCanvas.translate(PAD, PAD)
                content()
            }
            this@FaceArt.key = key
            bitmap = target
            target
        }
        var index = 0
        for (row in 0..MESH) for (column in 0..MESH) {
            val point = transform.project((-PAD + fullWidth * column / MESH).toDouble(), (-PAD + fullHeight * row / MESH).toDouble())
            vertices[index++] = point.x
            vertices[index++] = point.y
        }
        drawContext.canvas.nativeCanvas.drawBitmapMesh(image.asAndroidBitmap(), MESH, MESH, vertices, 0, null, 0, paint)
    }

    private companion object {
        /** Cells per side of the mesh: a perspective is not linear, so a finer mesh follows it closer. */
        const val MESH = 8

        /** A clear border, in dp, so the artwork's own anti-aliased edges are kept at the mesh's edge. */
        const val PAD = 2f
    }
}

/**
 * The Nuphos Box as Desktop's Computers page draws it (BoxDesk.css), as iOS `OnboardingBox`: a black
 * square box with InstaBox's mark on its top, seen from above at first ([turn] 0), then turned toward
 * the viewer (1) so its front, ports and power [light] show. Each face is flat, placed in 3D and drawn
 * with real perspective. Decorative: its label is on the stage around it.
 */
@Composable
internal fun OnboardingBox(turn: Float, light: Float, side: Dp, modifier: Modifier = Modifier) {
    val geometry = BoxGeometry(side.value.toDouble(), turn.toDouble())
    val mark = painterResource(R.drawable.onboarding_instabox_mark)
    val paints = remember { BoxPaints() }
    Canvas(modifier.size(geometry.frameWidth.dp, geometry.frameHeight.dp)) {
        drawContext.canvas.nativeCanvas.save()
        // Everything below is in dp, as iOS draws in points.
        drawContext.canvas.nativeCanvas.scale(density, density)
        drawBox(geometry, light.toDouble(), mark, paints)
        drawContext.canvas.nativeCanvas.restore()
    }
}

private fun DrawScope.drawBox(geometry: BoxGeometry, light: Double, mark: Painter, paints: BoxPaints) {
    val s = geometry.side.toFloat()
    val h = geometry.height.toFloat()
    val turn = geometry.turn
    val big = 26 * s / 168
    // The near corners sharpen as the box turns, as Desktop draws it. In sixteen steps, so the faces'
    // artwork is drawn again at most sixteen times in a turn, not on every frame.
    val sharpen = round(min(1.0, turn * 1.5) * SHARPEN_STEPS) / SHARPEN_STEPS
    val near = (26 * s / 168 - 24 * s / 168 * sharpen).toFloat()
    // The rounding of the near corners where the box meets the desk.
    val foot = 12 * s / 168
    val room = BoxGeometry.SHADOW_ROOM.toFloat()

    face(geometry.ground) {
        val left = room + 10
        val top = room + 8
        drawContext.canvas.nativeCanvas.drawRoundRect(RectF(left, top, left + s - 20, top + s - 16), s * 0.18f, s * 0.18f,
            paints.shadow)
    }
    // The body: the top's outline stacked from the desk up, so the sides keep the top's round
    // corners at every angle and the front never shows as a separate plate.
    if (turn > 0.001) for (index in 0 until BoxGeometry.SLICES) {
        // Rounder toward the desk, so the box's lower edge stays soft once its top corners have sharpened.
        val up = index.toFloat() / (BoxGeometry.SLICES - 1)
        face(geometry.slice(index)) {
            drawPath(rounded(Rect(0f, 0f, s, s), big, near + (1 - up) * max(0f, foot - near)), hex(0x1E1E21))
        }
    }
    with(paints.top) { drawFace(geometry.top, s to near, s, s, paints.art.apply { alpha = 255 }) {
        drawPath(rounded(Rect(0f, 0f, s, s), big, near),
            Brush.linearGradient(listOf(hex(0x3C3C41), hex(0x2A2A2E), hex(0x222225)), Offset.Zero, Offset(s, s)))
        // Only the lit top edge.
        drawPath(rounded(Rect(0f, 0f, s, s), big, 0f),
            Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.14f), Color.Transparent), 0f, s * 0.12f), style = Stroke(1f))
        val width = s * 0.3f
        val height = width * 28 / 26
        translate((s - width) / 2, (s - height) / 2) {
            with(mark) { draw(Size(width, height), alpha = 0.95f, colorFilter = ColorFilter.tint(Color.White)) }
        }
    } }
    // Ports and the light, centred on the front as one group.
    val lead = s * 0.14f
    val start = (s - (9 + 6 + 9 + 6 + 4 + 6 + lead + 4)) / 2
    val middle = h / 2
    val fade = min(1.0, turn * 3).toFloat()
    // The front's artwork holds everything but the power light, which pulses on every frame.
    with(paints.front) { drawFace(geometry.front, s to near, s, h + 6, paints.art.apply { alpha = (fade * 255).toInt() }) {
        val plate = Rect(near, 0f, s - near, h)
        val corner = max(5f, foot)
        drawPath(rounded(plate, 0f, corner),
            Brush.verticalGradient(listOf(hex(0x2E2E32), hex(0x222225), hex(0x1B1B1E)), 0f, h))
        drawRect(Brush.horizontalGradient(0f to Color.Black.copy(alpha = 0.3f), 0.1f to Color.Transparent,
            0.9f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.3f), startX = plate.left, endX = plate.right),
            plate.topLeft, plate.size)
        val port = hex(0x0E0E10)
        repeat(2) { drawRoundRect(port, Offset(start + it * 15f, middle - 1.75f), Size(9f, 3.5f), CornerRadius(1.75f)) }
        drawCircle(port, 2f, Offset(start + 32, middle))
        drawPath(rounded(Rect(14f, h, s - 14, h + 6), 0f, 4f), hex(0x09090A))
    } }
    // The power light, drawn flat where the front's perspective puts it.
    val x = (start + 42 + lead).toDouble()
    val y = middle.toDouble()
    val centre = geometry.front.project(x, y)
    val across = (geometry.front.project(x + 2, y).x - geometry.front.project(x - 2, y).x) / 2
    val down = (geometry.front.project(x, y + 2).y - geometry.front.project(x, y - 2).y) / 2
    val spot = RectF(centre.x - across, centre.y - down, centre.x + across, centre.y + down)
    val blue = hex(0x6E8BFF)
    val canvas = drawContext.canvas.nativeCanvas
    if (light > 0) {
        paints.glow.color = blue.copy(alpha = light.toFloat() * fade).toArgb()
        canvas.drawOval(spot, paints.glow)
    }
    paints.light.color = blue.copy(alpha = (0.25 + 0.75 * light).toFloat() * fade).toArgb()
    canvas.drawOval(spot, paints.light)
}

/** Steps in which the box's near corners sharpen as it turns. */
private const val SHARPEN_STEPS = 16.0

/** A Bot face's artwork, rasterised at [px] for drawing in a canvas; null until it has loaded. */
@Composable
private fun rememberFace(file: String, px: Int): ImageBitmap? {
    val context = LocalContext.current
    val loader = agentImageLoader()
    return produceState<ImageBitmap?>(null, file, px) {
        val request = ImageRequest.Builder(context).data("file:///android_asset/bot-avatars/$file").size(px, px).build()
        value = (loader.execute(request) as? SuccessResult)?.image?.toBitmap()?.asImageBitmap()
    }.value
}

/** The fold line x + y = 2s − p cuts the square; this keeps one side of it, as iOS `PeelMask`. */
internal fun peelMask(size: Float, peel: Float, keep: Boolean): List<Offset> {
    val c = 2 * size - peel
    fun side(point: Offset) = if (keep) c - point.x - point.y else point.x + point.y - c
    val square = listOf(Offset.Zero, Offset(size, 0f), Offset(size, size), Offset(0f, size))
    val kept = mutableListOf<Offset>()
    square.forEachIndexed { index, point ->
        val next = square[(index + 1) % square.size]
        val a = side(point)
        val b = side(next)
        if (a >= 0) kept += point
        if ((a >= 0) != (b >= 0)) {
            val t = a / (a - b)
            kept += Offset(point.x + (next.x - point.x) * t, point.y + (next.y - point.y) * t)
        }
    }
    return kept
}

private fun polygon(points: List<Offset>) = Path().apply {
    points.firstOrNull()?.let { moveTo(it.x, it.y) }
    points.drop(1).forEach { lineTo(it.x, it.y) }
    close()
}

/**
 * A character printed as a die-cut sticker, as iOS `OnboardingSticker`: a white border that follows
 * its shape (twelve white copies around it) and a soft shadow.
 */
private fun DrawScope.drawSticker(image: ImageBitmap, size: Float, shadow: Boolean = true) {
    val outline = max(1.2f, size * 0.03f)
    val dst = IntSize(size.toInt().coerceAtLeast(1), size.toInt().coerceAtLeast(1))
    fun copy(dx: Float, dy: Float, filter: ColorFilter?, alpha: Float = 1f) = translate(dx, dy) {
        // The canvas is already in dp, so the destination is the sticker's size in dp.
        drawImage(image, dstSize = dst, colorFilter = filter, alpha = alpha)
    }
    if (shadow) for (index in 0 until 12) {
        val a = index / 12.0 * 2 * PI
        // A soft shadow: the cut-out's silhouette, dimmed and a little low.
        copy((cos(a) * outline).toFloat(), (sin(a) * outline).toFloat() + 1, ColorFilter.tint(Color.Black.copy(alpha = 0.12f), BlendMode.SrcIn))
    }
    for (index in 0 until 12) {
        val a = index / 12.0 * 2 * PI
        copy((cos(a) * outline).toFloat(), (sin(a) * outline).toFloat(), ColorFilter.tint(Color.White, BlendMode.SrcIn))
    }
    copy(0f, 0f, null)
}

/**
 * A sticker peeled back from its bottom-right corner, as iOS `PeelSticker`: the lifted part folds over
 * along a diagonal and shows its pale back. Held, it peels a little; let go, it lies flat. [peel]
 * peels it from outside: 1.67 has it all the way off.
 */
@Composable
internal fun PeelSticker(file: String, size: Dp, peel: Float, modifier: Modifier = Modifier) {
    var held by remember { mutableStateOf(false) }
    val hold by animateFloatAsState(if (held) 0.4f else 0f, TourMotion.Spring(0.3, 0.75).spec(), label = "sticker-hold")
    val density = LocalDensity.current
    val image = rememberFace(file, with(density) { size.roundToPx() })
    Canvas(modifier.size(size).pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false)
            held = true
            waitForUpOrCancellation()
            held = false
        }
    }) {
        val bitmap = image ?: return@Canvas
        val s = size.value
        val lifted = max(peel, hold) * s * 1.2f
        val p = min(lifted, s * 2)
        val canvas = drawContext.canvas.nativeCanvas
        canvas.save()
        canvas.scale(this.density, this.density)
        // The part still stuck down.
        canvas.save()
        drawContext.canvas.clipPath(polygon(peelMask(s, p, keep = true)))
        drawSticker(bitmap, s)
        canvas.restore()
        if (p > 0.5f) {
            // The fold runs from (s - p, s) to (s, s - p); half a turn about it lays the lifted corner
            // over the sticker, as its reflection across that line. A deep peel stands up off the surface.
            val middle = (s - p / 2).toDouble()
            val degrees = 180 - 75 * min(1f, max(0f, (p - s * 0.6f) / (s * 1.4f)))
            val turn = Transform3D.translation(-middle, -middle, 0.0) *
                Transform3D.rotation(degrees * PI / 180, 1.0, -1.0, 0.0) *
                Transform3D.perspective(-0.35 / s) *
                Transform3D.translation(middle, middle, 0.0)
            val flap = polygon(peelMask(s, p, keep = false))
            // Its shadow, cast up and to the left.
            canvas.withTranslation(-1f, -1f) {
                concat(turn.matrix())
                drawContext.canvas.clipPath(flap)
                drawPaleBack(bitmap, s, Color.Black.copy(alpha = 0.28f))
            }
            canvas.withMatrix(turn.matrix()) {
                drawContext.canvas.clipPath(flap)
                drawPaleBack(bitmap, s, null)
            }
        }
        canvas.restore()
    }
}

/** The sticker's back: its die-cut shape in pale paper, or in [shade] for its shadow. */
private fun DrawScope.drawPaleBack(image: ImageBitmap, size: Float, shade: Color?) {
    val canvas = drawContext.canvas.nativeCanvas
    canvas.saveLayer(null, null)
    drawSticker(image, size, shadow = false)
    if (shade != null) drawRect(shade, size = Size(size, size), blendMode = BlendMode.SrcIn)
    else drawRect(Brush.linearGradient(listOf(hex(0xFBFAF8), hex(0xD3CFC8)), Offset(size, size), Offset.Zero),
        size = Size(size, size), blendMode = BlendMode.SrcIn)
    canvas.restore()
}
