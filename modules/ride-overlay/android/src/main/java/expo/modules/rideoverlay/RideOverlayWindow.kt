package expo.modules.rideoverlay

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import kotlin.math.abs

private const val TAG = "[overlay]"
private const val PREFS = "shotgun_ride_overlay"
// v2: the default moved lower (30 Nov 2026) - a fresh key so a spot saved
// by the older build doesn't pin it high.
private const val PREF_Y = "y_v2"
private const val PAGE_MS = 5_000L
/** Flash timings - every effect stays under 2 changes a second (well below
 * the 3 Hz photosensitivity limit). */
private const val POLICE_FLASH_MS = 550L
private const val CAMERA_FLASH_EVERY_MS = 2_200L
private const val CAMERA_FLASH_MS = 140L
private const val PULSE_MS = 900L

/** Fills: deeper than the app palette so white text stays readable (4.5:1+). */
private const val POLICE_BLUE_FILL = 0xFF1E4FB8.toInt()
private const val POLICE_RED_FILL = 0xFFC62828.toInt()
private const val CAMERA_FILL = 0xFFFFB547.toInt()
private const val CAMERA_FLASH_FILL = 0xFFFFF4D6.toInt()
private const val HAZARD_FILL = 0xFFC93B40.toInt()
private const val HAZARD_PULSE_FILL = 0xFF9E2A30.toInt()
private const val ANIMAL_FILL = 0xFF26D99A.toInt()
private const val ANIMAL_PULSE_FILL = 0xFF1BB07C.toInt()
private const val DARK_TEXT = 0xFF0B1220.toInt()
private const val DARK_TEXT_SECONDARY = 0xCC0B1220.toInt()

/** Brand values (tokens.ts): surface #151E2E, text #F4F7FA, secondary #9AA8BC. */
private const val SURFACE = 0xF2151E2E.toInt()
private const val TEXT = 0xFFF4F7FA.toInt()
private const val TEXT_SECONDARY = 0xFF9AA8BC.toInt()
private const val TEAL = 0xFF00E5D6.toInt()

/**
 * One strip, added to the WindowManager as an application overlay. It sits
 * just under where Waze / Google Maps draw their own top banner (about a
 * fifth of the way down) and the driver can drag it up or down; the spot is
 * remembered. Not focusable, so the nav app keeps every other touch.
 */
@SuppressLint("StaticFieldLeak")
internal object RideOverlayWindow {
  private var root: LinearLayout? = null
  private var ping: PingView? = null
  private var titleView: TextView? = null
  private var subtitleView: TextView? = null
  private var params: WindowManager.LayoutParams? = null

  private data class Page(val title: String, val subtitle: String, val accent: Int, val effect: String)

  private val handler = Handler(Looper.getMainLooper())
  private var pages: List<Page> = emptyList()
  private var pagesKey: String = ""
  private var index = 0
  private var flashOn = false

  private val rotate = object : Runnable {
    override fun run() {
      if (pages.size > 1) {
        index = (index + 1) % pages.size
        applyPage(fade = true)
      }
      handler.postDelayed(this, PAGE_MS)
    }
  }

  private val effect = object : Runnable {
    override fun run() {
      val page = pages.getOrNull(index) ?: return
      val card = root ?: return
      val bg = card.background as? GradientDrawable ?: return
      when (page.effect) {
        "police" -> {
          flashOn = !flashOn
          paint(bg, if (flashOn) POLICE_BLUE_FILL else POLICE_RED_FILL, light = true)
          handler.postDelayed(this, POLICE_FLASH_MS)
        }
        "camera" -> {
          flashOn = !flashOn
          paint(bg, if (flashOn) CAMERA_FLASH_FILL else CAMERA_FILL, light = false)
          handler.postDelayed(this, if (flashOn) CAMERA_FLASH_MS else CAMERA_FLASH_EVERY_MS)
        }
        "hazard" -> {
          flashOn = !flashOn
          paint(bg, if (flashOn) HAZARD_PULSE_FILL else HAZARD_FILL, light = true)
          handler.postDelayed(this, PULSE_MS)
        }
        "animal" -> {
          flashOn = !flashOn
          paint(bg, if (flashOn) ANIMAL_PULSE_FILL else ANIMAL_FILL, light = false)
          handler.postDelayed(this, PULSE_MS)
        }
        else -> {
          bg.setColor(SURFACE)
          bg.setStroke(dp(card.context, 2f), page.accent)
          setText(TEXT, TEXT_SECONDARY)
        }
      }
    }
  }

  /** Whole-strip fill; `light` = white text on a dark fill, else dark text. */
  private fun paint(bg: GradientDrawable, fill: Int, light: Boolean) {
    bg.setColor(fill)
    bg.setStroke(0, Color.TRANSPARENT)
    if (light) setText(TEXT, 0xE6F4F7FA.toInt()) else setText(DARK_TEXT, DARK_TEXT_SECONDARY)
  }

  private fun setText(title: Int, subtitle: Int) {
    titleView?.setTextColor(title)
    subtitleView?.setTextColor(subtitle)
  }

  fun show(context: Context, pagesJson: String, dotColor: String) {
    if (!Settings.canDrawOverlays(context)) {
      Log.i(TAG, "skipped - Display over other apps is off")
      return
    }
    if (root == null) create(context)
    ping?.dotColor = parse(dotColor, TEAL)
    ping?.invalidate()
    if (pagesJson != pagesKey) {
      val leadBefore = pages.getOrNull(0)?.title?.substringBefore(" · ")
      pagesKey = pagesJson
      pages = parsePages(pagesJson)
      // Same lead item (its distance ticking down): keep the rotation where
      // it is. A new lead item: jump straight to it.
      if (pages.getOrNull(0)?.title?.substringBefore(" · ") != leadBefore) index = 0
      if (index >= pages.size) index = 0
      applyPage(fade = false)
      handler.removeCallbacks(rotate)
      handler.postDelayed(rotate, PAGE_MS)
    }
  }

  fun hide() {
    handler.removeCallbacks(rotate)
    handler.removeCallbacks(effect)
    pages = emptyList()
    pagesKey = ""
    index = 0
    val view = root ?: return
    try {
      (view.context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(view)
      Log.i(TAG, "hidden")
    } catch (e: Exception) {
      Log.w(TAG, "hide failed", e)
    }
    root = null
    ping = null
    titleView = null
    subtitleView = null
    params = null
  }

  private fun applyPage(fade: Boolean) {
    val page = pages.getOrNull(index) ?: return
    val title = titleView ?: return
    val subtitle = subtitleView ?: return
    val set = {
      title.text = page.title
      subtitle.text = page.subtitle
      root?.contentDescription = "Shotgun. ${page.title}. ${page.subtitle}. Tap to open."
    }
    if (fade) {
      title.animate().alpha(0f).setDuration(150).withEndAction {
        set()
        title.animate().alpha(1f).setDuration(200).start()
      }.start()
      subtitle.animate().alpha(0f).setDuration(150).withEndAction {
        subtitle.animate().alpha(1f).setDuration(200).start()
      }.start()
    } else {
      set()
    }
    handler.removeCallbacks(effect)
    flashOn = false
    handler.post(effect)
  }

  private fun parsePages(json: String): List<Page> = try {
    val arr = JSONArray(json)
    (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
      Page(o.optString("title"), o.optString("subtitle"), parse(o.optString("accentColor"), TEAL), o.optString("effect", "none"))
    }
  } catch (e: Exception) {
    Log.w(TAG, "bad pages", e)
    emptyList()
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun create(context: Context) {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val metrics = context.resources.displayMetrics
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    val card = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val padH = dp(context, 16f)
      val padV = dp(context, 14f)
      setPadding(padH, padV, padH, padV)
      background = GradientDrawable().apply {
        setColor(SURFACE)
        cornerRadius = dp(context, 26f).toFloat()
      }
      elevation = dp(context, 10f).toFloat()
      contentDescription = "Shotgun. Tap to open."
    }
    val pingView = PingView(context).apply {
      layoutParams = LinearLayout.LayoutParams(dp(context, 38f), dp(context, 38f)).apply {
        marginEnd = dp(context, 12f)
      }
    }
    val texts = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    val title = TextView(context).apply {
      setTextColor(TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    val subtitle = TextView(context).apply {
      setTextColor(TEXT_SECONDARY)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    texts.addView(title)
    texts.addView(subtitle)
    card.addView(pingView)
    card.addView(texts)

    val lp = WindowManager.LayoutParams(
      metrics.widthPixels - dp(context, 24f),
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
      // Default: just under the nav app's own turn banner.
      y = prefs.getInt(PREF_Y, (metrics.heightPixels * 0.25f).toInt())
    }

    val slop = ViewConfiguration.get(context).scaledTouchSlop
    var downRawY = 0f
    var downY = 0
    var dragging = false
    card.setOnTouchListener { view, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downRawY = event.rawY
          downY = lp.y
          dragging = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dy = event.rawY - downRawY
          if (!dragging && abs(dy) > slop) dragging = true
          if (dragging) {
            val maxY = metrics.heightPixels - view.height - dp(context, 24f)
            lp.y = (downY + dy).toInt().coerceIn(0, maxOf(0, maxY))
            wm.updateViewLayout(view, lp)
          }
          true
        }
        MotionEvent.ACTION_UP -> {
          if (dragging) {
            prefs.edit().putInt(PREF_Y, lp.y).apply()
            Log.i(TAG, "moved to y=${lp.y}")
          } else {
            openShotgun(context)
          }
          true
        }
        else -> false
      }
    }

    wm.addView(card, lp)
    Log.i(TAG, "shown at y=${lp.y}")
    root = card
    ping = pingView
    titleView = title
    subtitleView = subtitle
    params = lp
  }

  private fun openShotgun(context: Context) {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
    Log.i(TAG, "tapped - opening Shotgun")
    context.startActivity(launch)
  }

  private fun parse(color: String, fallback: Int): Int =
    try { Color.parseColor(color) } catch (_: IllegalArgumentException) { fallback }

  private fun dp(context: Context, value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()
}

/** The radar ping (design-reference/brand/shotgun-icon.svg geometry). */
internal class PingView(context: Context) : View(context) {
  var dotColor: Int = TEAL
  private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

  override fun onDraw(canvas: Canvas) {
    // 724-unit box centred on the mark (viewBox 150 150 724 724).
    val k = width / 724f
    val c = width / 2f
    ring.strokeWidth = 44f * k
    ring.color = TEAL
    ring.alpha = (0.45f * 255).toInt()
    canvas.drawCircle(c, c, 300f * k, ring)
    ring.alpha = (0.72f * 255).toInt()
    canvas.drawCircle(c, c, 186f * k, ring)
    fill.color = dotColor
    canvas.drawCircle(c, c, 88f * k, fill)
  }
}
