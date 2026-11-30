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
import org.json.JSONObject
import kotlin.math.abs

private const val TAG = "[overlay]"
private const val PREFS = "shotgun_ride_overlay"
// v2: the default moved lower (30 Nov 2026) - a fresh key so a spot saved
// by the older build doesn't pin it high.
private const val PREF_Y = "y_v2"
/** How long a new or newly-close alert flashes before holding steady. */
private const val FLASH_FOR_MS = 4_000L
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
private const val MANUAL_FILL = 0x33FFFFFF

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
  private var buttonRow: LinearLayout? = null
  private var primaryButton: TextView? = null
  private var secondaryButton: TextView? = null
  private var manualButton: TextView? = null
  private var params: WindowManager.LayoutParams? = null

  /** Stage 5: "primary" / "secondary" pressed - the module forwards it to
   * JS, which knows whether that is Reroute / Keep going or Carry on / Done.
   * "manual" is the driver's own Reroute under the bubble. */
  var onAction: ((String) -> Unit)? = null

  private data class State(
    val title: String,
    val subtitle: String,
    val accent: Int,
    val effect: String,
    val compact: Boolean,
    val flashKey: String?,
    val dot: Int,
    /** Button labels; both empty = no buttons. */
    val primaryLabel: String,
    val secondaryLabel: String,
    /** The driver's own Reroute - always the same look, never a prompt. */
    val manualLabel: String,
  ) {
    val actions: Boolean get() = primaryLabel.isNotEmpty() && secondaryLabel.isNotEmpty()
  }

  private val handler = Handler(Looper.getMainLooper())
  private var state: State? = null
  private var stateJson: String = ""
  private var lastFlashKey: String? = null
  private var flashUntil = 0L
  private var flashOn = false

  /** Runs only while flashing; ends on the steady fill. */
  private val effect = object : Runnable {
    override fun run() {
      val s = state ?: return
      val bg = root?.background as? GradientDrawable ?: return
      if (System.currentTimeMillis() >= flashUntil) {
        flashOn = false
        paintSteady(s, bg)
        return
      }
      flashOn = !flashOn
      when (s.effect) {
        "police" -> {
          paint(bg, if (flashOn) POLICE_RED_FILL else POLICE_BLUE_FILL, light = true)
          handler.postDelayed(this, POLICE_FLASH_MS)
        }
        "camera" -> {
          paint(bg, if (flashOn) CAMERA_FLASH_FILL else CAMERA_FILL, light = false)
          handler.postDelayed(this, if (flashOn) CAMERA_FLASH_MS else CAMERA_FLASH_EVERY_MS / 2)
        }
        "hazard" -> {
          paint(bg, if (flashOn) HAZARD_PULSE_FILL else HAZARD_FILL, light = true)
          handler.postDelayed(this, PULSE_MS)
        }
        "animal" -> {
          paint(bg, if (flashOn) ANIMAL_PULSE_FILL else ANIMAL_FILL, light = false)
          handler.postDelayed(this, PULSE_MS)
        }
        else -> paintSteady(s, bg)
      }
    }
  }

  fun show(context: Context, json: String) {
    if (!Settings.canDrawOverlays(context)) {
      Log.i(TAG, "skipped - Display over other apps is off")
      return
    }
    if (json == stateJson && root != null) return
    val next = parseState(json) ?: return
    stateJson = json
    if (root == null) create(context)
    val previous = state
    state = next
    titleView?.text = next.title
    subtitleView?.text = next.subtitle
    subtitleView?.visibility = if (next.compact || next.subtitle.isEmpty()) View.GONE else View.VISIBLE
    root?.contentDescription = "Shotgun. ${next.title}. ${next.subtitle}. Tap to open."
    ping?.dotColor = next.dot
    ping?.invalidate()
    primaryButton?.text = next.primaryLabel
    primaryButton?.contentDescription = next.primaryLabel
    secondaryButton?.text = next.secondaryLabel
    secondaryButton?.contentDescription = next.secondaryLabel
    if (previous?.actions != next.actions) {
      buttonRow?.visibility = if (next.actions) View.VISIBLE else View.GONE
      if (next.actions) Log.i(TAG, "reroute buttons shown")
    }
    if (next.actions) root?.contentDescription = "Shotgun. ${next.title}. ${next.subtitle}."
    manualButton?.text = next.manualLabel
    manualButton?.contentDescription = "${next.manualLabel} - your navigation app plans a fresh route"
    manualButton?.visibility = if (next.manualLabel.isNotEmpty() && !next.actions) View.VISIBLE else View.GONE

    if (previous == null || previous.compact != next.compact) applySize(context, next.compact)

    val bg = root?.background as? GradientDrawable ?: return
    if (next.flashKey != null && next.flashKey != lastFlashKey) {
      lastFlashKey = next.flashKey
      flashUntil = System.currentTimeMillis() + FLASH_FOR_MS
      Log.i(TAG, "flash ${next.effect} (${next.flashKey})")
      handler.removeCallbacks(effect)
      flashOn = false
      handler.post(effect)
    } else if (System.currentTimeMillis() >= flashUntil) {
      paintSteady(next, bg)
    }
  }

  fun hide() {
    handler.removeCallbacks(effect)
    state = null
    stateJson = ""
    lastFlashKey = null
    flashUntil = 0L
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
    buttonRow = null
    primaryButton = null
    secondaryButton = null
    manualButton = null
    params = null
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

  /** Steady colours: the alert's own fill, or the navy pill with a teal edge. */
  private fun paintSteady(s: State, bg: GradientDrawable) {
    when (s.effect) {
      "police" -> paint(bg, POLICE_BLUE_FILL, light = true)
      "camera" -> paint(bg, CAMERA_FILL, light = false)
      "hazard" -> paint(bg, HAZARD_FILL, light = true)
      "animal" -> paint(bg, ANIMAL_FILL, light = false)
      else -> {
        bg.setColor(SURFACE)
        root?.let { bg.setStroke(dp(it.context, 2f), s.accent) }
        setText(TEXT, TEXT_SECONDARY)
      }
    }
  }

  /** Pill: wraps its text, smaller type. Expanded: nearly full width. */
  private fun applySize(context: Context, compact: Boolean) {
    val view = root ?: return
    val lp = params ?: return
    val metrics = context.resources.displayMetrics
    lp.width = if (compact) WindowManager.LayoutParams.WRAP_CONTENT else metrics.widthPixels - dp(context, 24f)
    titleView?.setTextSize(TypedValue.COMPLEX_UNIT_SP, if (compact) 16f else 20f)
    val padH = dp(context, if (compact) 14f else 16f)
    val padV = dp(context, if (compact) 9f else 14f)
    view.setPadding(padH, padV, padH, padV)
    ping?.layoutParams = (ping?.layoutParams as? LinearLayout.LayoutParams)?.apply {
      width = dp(context, if (compact) 26f else 38f)
      height = width
      marginEnd = dp(context, if (compact) 10f else 12f)
    }
    // The text column must not stretch in the pill.
    (titleView?.parent as? View)?.layoutParams = LinearLayout.LayoutParams(
      if (compact) LinearLayout.LayoutParams.WRAP_CONTENT else 0,
      LinearLayout.LayoutParams.WRAP_CONTENT,
      if (compact) 0f else 1f
    )
    try {
      (context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).updateViewLayout(view, lp)
    } catch (e: Exception) {
      Log.w(TAG, "resize failed", e)
    }
  }

  private fun parseState(json: String): State? = try {
    val o = JSONObject(json)
    State(
      o.optString("title"),
      o.optString("subtitle"),
      parse(o.optString("accentColor"), TEAL),
      o.optString("effect", "none"),
      o.optBoolean("compact", false),
      if (o.isNull("flashKey")) null else o.optString("flashKey"),
      parse(o.optString("dotColor"), TEAL),
      o.optString("primaryLabel", ""),
      o.optString("secondaryLabel", ""),
      o.optString("manualLabel", ""),
    )
  } catch (e: Exception) {
    Log.w(TAG, "bad state", e)
    null
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun create(context: Context) {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val metrics = context.resources.displayMetrics
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    val card = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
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
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    row.addView(pingView)
    row.addView(texts)
    card.addView(row)

    // Stage 5 reroute offer: two big buttons, hidden until an offer is live.
    // Buttons take their own taps, so the strip's drag / tap-to-open below
    // never sees them.
    val buttons = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      visibility = View.GONE
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      ).apply { topMargin = dp(context, 12f) }
    }
    val primary = actionButton(context, "", TEAL, DARK_TEXT, "primary").apply {
      layoutParams = LinearLayout.LayoutParams(0, dp(context, 48f), 1f).apply { marginEnd = dp(context, 10f) }
    }
    val secondary = actionButton(context, "", SURFACE, TEXT, "secondary").apply {
      layoutParams = LinearLayout.LayoutParams(0, dp(context, 48f), 1f)
    }
    buttons.addView(primary)
    buttons.addView(secondary)
    card.addView(buttons)

    // The driver's own Reroute: a small neutral pill under the bubble,
    // translucent white so it reads the same on every strip colour - a
    // control that is always there, not a suggestion about what's ahead.
    val manual = actionButton(context, "", MANUAL_FILL, TEXT, "manual").apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      val padH = dp(context, 18f)
      setPadding(padH, 0, padH, 0)
      visibility = View.GONE
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        dp(context, 40f)
      ).apply { topMargin = dp(context, 10f) }
    }
    card.addView(manual)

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
    buttonRow = buttons
    primaryButton = primary
    secondaryButton = secondary
    manualButton = manual
    params = lp
  }

  private fun actionButton(context: Context, label: String, fill: Int, textColor: Int, action: String): TextView =
    TextView(context).apply {
      text = label
      gravity = Gravity.CENTER
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      background = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(context, 24f).toFloat()
      }
      isClickable = true
      contentDescription = label
      setOnClickListener {
        Log.i(TAG, "button $action")
        onAction?.invoke(action)
      }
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
