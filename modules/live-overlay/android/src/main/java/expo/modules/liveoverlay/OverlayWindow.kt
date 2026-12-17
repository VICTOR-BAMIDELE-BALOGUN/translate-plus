package expo.modules.liveoverlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import org.json.JSONArray
import kotlin.math.abs

/**
 * The floating subtitles: a translucent band across the whole width of the screen, in the app's
 * theme colours, over every other app. It shows only what is being said now.
 *
 * Top bar: a sound dot, the running time, the languages (tap to choose what to translate into),
 * ◐ opacity, ⊟ subtitles only (⊞ brings the bar back), – shrink to a bubble, ✕ stop.
 * Drag it up or down by the bar or the text.
 */
class OverlayWindow(
  private val context: Context,
  val labels: Bundle,
  private val onClose: () -> Unit,
  private val onTarget: (String) -> Unit,
  private val onOpacity: (Float) -> Unit,
) {
  private val wm = context.getSystemService(WindowManager::class.java)
  private val density = context.resources.displayMetrics.density
  private fun dp(v: Float) = (v * density).toInt()
  private fun color(key: String, fallback: String) =
    runCatching { Color.parseColor(labels.getString(key) ?: fallback) }.getOrDefault(Color.parseColor(fallback))

  private val bg = color("bg", "#FF071731")
  private val line = color("line", "#403EDBFF")
  private val textColor = color("text", "#FFF3F7FF")
  private val sub = color("sub", "#FFA9BDD9")
  private val accent = color("accent", "#FF3EDBFF")
  private val onAccent = color("onAccent", "#FF03202C")
  private val fontSize = labels.getFloat("fontSize", 19f)
  private var opacity = labels.getFloat("opacity", 0.85f).coerceIn(0.1f, 1f)

  private val screenWidth = context.resources.displayMetrics.widthPixels

  private val params = WindowManager.LayoutParams(
    WindowManager.LayoutParams.MATCH_PARENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
    PixelFormat.TRANSLUCENT
  ).apply {
    gravity = Gravity.TOP or Gravity.START
    x = 0
    y = dp(90f)
  }
  // where the bubble sits while the band is shrunk
  private var bubbleX = screenWidth - dp(76f)

  private val root = FrameLayout(context)
  private val card = LinearLayout(context)
  private val cardBg = GradientDrawable()
  private val bubble = FrameLayout(context)
  private val dot = DotView(context, accent)
  private val bubbleWave = WaveView(context, accent)
  private val header = LinearLayout(context)
  private val timer = TextView(context)
  private val langs = TextView(context)
  private val opacityRow = LinearLayout(context)
  private val opacityValue = TextView(context)
  private val picker = ScrollView(context)
  // the sentences before the one being said now, oldest first, so a conversation can be followed
  private val history = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
  private val earlier = List(EARLIER) { label(textColor, fontSize * 0.82f, 2).apply { setPadding(0, 0, 0, dp(4f)); visibility = View.GONE } }
  private val current = label(textColor, fontSize, 3).apply { typeface = Typeface.DEFAULT_BOLD }
  private val original = label(sub, 13f, 2).apply { setTypeface(typeface, Typeface.ITALIC) }
  private lateinit var expand: TextView
  private var shown = false
  private var compact = false
  private var small = false

  private var fromName = labels.getString("autoName") ?: "Auto"
  private var toName = labels.getString("toName") ?: ""
  private var lastTranslation = ""
  private var lastOriginal = ""

  private fun label(c: Int, size: Float, lines: Int) = TextView(context).apply {
    setTextColor(c)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    maxLines = lines
    ellipsize = TextUtils.TruncateAt.END
    setLineSpacing(0f, 1.12f)
    // stays readable over a bright video when the band is see-through
    setShadowLayer(dp(2f).toFloat(), 0f, dp(1f).toFloat(), Color.argb(26, 0, 0, 0)) // a faint 10% shadow
  }

  private fun button(text: String, description: String, onTap: () -> Unit) = TextView(context).apply {
    this.text = text
    contentDescription = description
    setTextColor(textColor)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
    gravity = Gravity.CENTER
    layoutParams = LinearLayout.LayoutParams(dp(40f), dp(40f)).apply { marginStart = dp(4f) }
    background = GradientDrawable().apply { cornerRadius = dp(12f).toFloat(); setColor(Color.argb(46, 255, 255, 255)) }
    setOnClickListener { onTap() }
  }

  init {
    // the band, edge to edge
    card.orientation = LinearLayout.VERTICAL
    card.setPadding(dp(14f), dp(8f), dp(10f), dp(12f))
    cardBg.cornerRadius = dp(18f).toFloat()
    cardBg.setStroke(dp(1f), line)
    card.background = cardBg
    applyOpacity()
    card.layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)

    header.orientation = LinearLayout.HORIZONTAL
    header.gravity = Gravity.CENTER_VERTICAL
    header.addView(dot, LinearLayout.LayoutParams(dp(14f), dp(14f)))
    header.addView(timer.apply {
      text = "0:00"
      setTextColor(accent)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
      setPadding(dp(6f), 0, dp(4f), 0)
      contentDescription = labels.getString("timeLabel") ?: "Time translating"
    })
    header.addView(langs.apply {
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      typeface = Typeface.DEFAULT_BOLD
      setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      background = GradientDrawable().apply { cornerRadius = dp(12f).toFloat(); setColor(Color.argb(46, 255, 255, 255)) }
      contentDescription = labels.getString("chooseLanguage") ?: "Translate into"
      setOnClickListener { togglePicker() }
    }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(4f) })
    header.addView(button("◐", labels.getString("opacityLabel") ?: "Opacity") { toggleOpacity() })
    header.addView(button("⊟", labels.getString("compact") ?: "Subtitles only") { setCompact(true) })
    header.addView(button("–", labels.getString("minimize") ?: "Minimise") { minimise(true) })
    header.addView(button("✕", labels.getString("close") ?: "Stop") { onClose() })
    card.addView(header)
    showLanguages()

    // opacity: a slider, hidden until ◐ is tapped
    opacityRow.orientation = LinearLayout.HORIZONTAL
    opacityRow.gravity = Gravity.CENTER_VERTICAL
    opacityRow.setPadding(0, dp(6f), 0, 0)
    opacityRow.visibility = View.GONE
    opacityRow.addView(TextView(context).apply {
      text = labels.getString("opacityLabel") ?: "Opacity"
      setTextColor(sub)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
    })
    opacityRow.addView(SeekBar(context).apply {
      max = 90
      progress = ((opacity - 0.1f) * 100).toInt()
      contentDescription = labels.getString("opacityLabel") ?: "Opacity"
      setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
        override fun onProgressChanged(bar: SeekBar?, value: Int, fromUser: Boolean) {
          opacity = 0.1f + value / 100f
          applyOpacity()
        }
        override fun onStartTrackingTouch(bar: SeekBar?) {}
        override fun onStopTrackingTouch(bar: SeekBar?) = onOpacity(opacity)
      })
    }, LinearLayout.LayoutParams(0, dp(40f), 1f))
    opacityRow.addView(opacityValue.apply {
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      minWidth = dp(40f)
      gravity = Gravity.END
    })
    applyOpacity()
    card.addView(opacityRow)

    // the languages to translate into, hidden until the languages are tapped
    picker.visibility = View.GONE
    val list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    val choices = runCatching { JSONArray(labels.getString("languages") ?: "[]") }.getOrDefault(JSONArray())
    for (i in 0 until choices.length()) {
      val item = choices.optJSONObject(i) ?: continue
      val code = item.optString("code")
      val name = item.optString("name")
      list.addView(TextView(context).apply {
        text = name
        setTextColor(textColor)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setPadding(dp(12f), dp(11f), dp(12f), dp(11f))
        setOnClickListener {
          toName = name
          showLanguages()
          togglePicker()
          onTarget(code)
        }
      })
    }
    picker.addView(list)
    card.addView(picker, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(230f)).apply { topMargin = dp(6f) })

    // what is being said now: the translation, with the original under it
    val body = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(6f), 0, 0)
    }
    val texts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    earlier.forEach { history.addView(it) }
    texts.addView(history)
    texts.addView(current.apply { text = labels.getString("listening") ?: "Listening…" })
    texts.addView(original.apply { setPadding(0, dp(3f), 0, 0) })
    body.addView(texts, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    expand = button("⊞", labels.getString("full") ?: "Show the top bar") { setCompact(false) }
    expand.visibility = View.GONE
    body.addView(expand)
    card.addView(body)
    drag(header, vertical = true, onTap = null)
    drag(body, vertical = true, onTap = null)

    // the bubble it shrinks to
    val size = dp(60f)
    bubble.layoutParams = FrameLayout.LayoutParams(size, size)
    bubble.background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(bg or 0xFF000000.toInt())
      setStroke(dp(2f), accent)
    }
    bubble.addView(bubbleWave, FrameLayout.LayoutParams(size, size))
    bubble.addView(TextView(context).apply {
      text = "T+"
      setTextColor(onAccent)
      typeface = Typeface.DEFAULT_BOLD
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      gravity = Gravity.CENTER
      background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(accent) }
    }, FrameLayout.LayoutParams(dp(30f), dp(30f), Gravity.CENTER))
    bubble.contentDescription = labels.getString("expand") ?: "Show subtitles"
    bubble.visibility = View.GONE
    drag(bubble, vertical = false) { minimise(false) }

    root.addView(card)
    root.addView(bubble)
  }

  private fun applyOpacity() {
    val a = (opacity * 255).toInt().coerceIn(0, 255)
    cardBg.setColor(Color.argb(a, Color.red(bg), Color.green(bg), Color.blue(bg)))
    opacityValue.text = "${(opacity * 100).toInt()}%"
  }

  private fun showLanguages() {
    langs.text = "$fromName → $toName  ▾"
  }

  private fun toggleOpacity() {
    picker.visibility = View.GONE
    opacityRow.visibility = if (opacityRow.visibility == View.VISIBLE) View.GONE else View.VISIBLE
    relayout()
  }

  private fun togglePicker() {
    opacityRow.visibility = View.GONE
    picker.visibility = if (picker.visibility == View.VISIBLE) View.GONE else View.VISIBLE
    relayout()
  }

  /** Subtitles only: the bar and the original are hidden, ⊞ brings them back. */
  private fun setCompact(on: Boolean) {
    compact = on
    header.visibility = if (on) View.GONE else View.VISIBLE
    original.visibility = if (on || lastOriginal.isEmpty()) View.GONE else View.VISIBLE
    expand.visibility = if (on) View.VISIBLE else View.GONE
    if (on) {
      opacityRow.visibility = View.GONE
      picker.visibility = View.GONE
      card.setPadding(dp(14f), dp(2f), dp(8f), dp(8f))
    } else {
      card.setPadding(dp(14f), dp(8f), dp(10f), dp(12f))
    }
    relayout()
  }

  /** Moves the window with a finger (the band only up and down); a touch that hardly moves is a tap. */
  @SuppressLint("ClickableViewAccessibility")
  private fun drag(handle: View, vertical: Boolean, onTap: (() -> Unit)?) {
    var startX = 0
    var startY = 0
    var downX = 0f
    var downY = 0f
    handle.setOnTouchListener { _, e ->
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          startX = params.x; startY = params.y; downX = e.rawX; downY = e.rawY
          true
        }
        MotionEvent.ACTION_MOVE -> {
          if (!vertical) params.x = startX + (e.rawX - downX).toInt()
          params.y = maxOf(0, startY + (e.rawY - downY).toInt())
          relayout()
          true
        }
        MotionEvent.ACTION_UP -> {
          if (abs(e.rawX - downX) < dp(8f) && abs(e.rawY - downY) < dp(8f)) onTap?.invoke()
          if (small) bubbleX = params.x
          true
        }
        else -> false
      }
    }
  }

  private fun relayout() {
    if (shown) runCatching { wm.updateViewLayout(root, params) }
  }

  private fun minimise(on: Boolean) {
    small = on
    card.visibility = if (on) View.GONE else View.VISIBLE
    bubble.visibility = if (on) View.VISIBLE else View.GONE
    // the shrunk window is only as wide as the bubble, so the rest of the screen can be touched
    params.width = if (on) ViewGroup.LayoutParams.WRAP_CONTENT else ViewGroup.LayoutParams.MATCH_PARENT
    params.x = if (on) bubbleX else 0
    relayout()
  }

  fun show() {
    if (shown) return
    wm.addView(root, params)
    shown = true
  }

  fun hide() {
    if (!shown) return
    runCatching { wm.removeView(root) }
    shown = false
  }

  fun setLevel(level: Float) {
    dot.level = level
    bubbleWave.level = level
  }

  fun setTime(seconds: Long) {
    val h = seconds / 3600
    val m = (seconds / 60) % 60
    val s = seconds % 60
    timer.text = if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
  }

  /** The language being heard, once it is known ("Auto" until then). */
  fun setFrom(name: String) {
    if (name.isEmpty() || name == fromName) return
    fromName = name
    showLanguages()
  }

  /** One sentence on screen: who said it, what they said, and its translation once it arrives. */
  private class Line(val seq: Int, var speaker: Int?, var original: String, var translation: String = "", var untranslated: Boolean = false)
  private val lines = ArrayDeque<Line>()

  private fun lineFor(seq: Int): Line? = lines.lastOrNull { it.seq == seq }

  /** What is being heard for sentence [seq]: a new number starts a new line under the others. */
  fun setOriginal(seq: Int, text: String, speaker: Int?) {
    lastOriginal = text
    val line = lineFor(seq) ?: Line(seq, speaker, text).also {
      lines.addLast(it)
      while (lines.size > EARLIER + 1) lines.removeFirst()
    }
    line.original = text
    if (speaker != null) line.speaker = speaker
    render()
  }

  /** The translation of sentence [seq]; a late one fills its own line, even after newer ones. */
  fun setTranslation(seq: Int, text: String) {
    val line = lineFor(seq) ?: return
    line.translation = text
    line.untranslated = false
    lastTranslation = text
    render()
  }

  fun setMessage(text: String) {
    current.text = text
  }

  /** A sentence that could not be translated: shown as heard, with a note, rather than nothing. */
  fun setUntranslated(seq: Int, text: String) {
    val line = lineFor(seq) ?: return
    if (line.translation.isNotEmpty()) return // a quick translation is already showing: keep it
    line.translation = text
    line.untranslated = true
    render()
  }

  private fun render() {
    val now = lines.lastOrNull() ?: return
    val before = lines.toList().dropLast(1).takeLast(EARLIER)
    // the earlier lines fill from the bottom, nearest the one being said now
    earlier.forEachIndexed { i, view ->
      val line = before.getOrNull(i - (EARLIER - before.size))
      if (line == null || line.translation.isEmpty()) {
        view.visibility = View.GONE
      } else {
        view.text = withSpeaker(line.speaker, tail(line.translation, fontSize * 0.82f, 2))
        view.visibility = View.VISIBLE
      }
    }
    current.text = withSpeaker(now.speaker, if (now.translation.isEmpty()) "…" else tail(now.translation, fontSize, 3))
    original.text = if (now.untranslated) labels.getString("noTranslation") ?: "Translation unavailable — retrying" else tail(now.original, 13f, 2)
    original.visibility = if (compact || now.original.isEmpty()) View.GONE else View.VISIBLE
  }

  /** "Speaker 2" in that speaker's colour, small, before the translated words (which stay the big text). */
  private fun withSpeaker(speaker: Int?, text: String): CharSequence {
    if (speaker == null) return text
    val name = (labels.getString("speaker") ?: "Speaker {n}").replace("{n}", (speaker + 1).toString())
    val out = SpannableStringBuilder()
    out.append(name)
    val end = out.length
    out.setSpan(ForegroundColorSpan(SPEAKER_COLORS[speaker % SPEAKER_COLORS.size]), 0, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    out.setSpan(RelativeSizeSpan(0.62f), 0, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    out.setSpan(StyleSpan(Typeface.BOLD), 0, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    out.append("  ")
    out.append(text)
    return out
  }

  companion object {
    private const val EARLIER = 2
    // one colour per voice, readable on both the light and the dark themes
    private val SPEAKER_COLORS = intArrayOf(
      Color.parseColor("#1E88E5"), // blue
      Color.parseColor("#E8590C"), // orange
      Color.parseColor("#9C36B5"), // purple
      Color.parseColor("#0C8599"), // teal
      Color.parseColor("#D6336C"), // pink
    )
  }

  /**
   * The end of a long sentence, so the newest words are always the ones on screen: roughly what
   * fits in `lines` lines, starting at a word.
   */
  private fun tail(text: String, sizeSp: Float, lines: Int): String {
    val px = sizeSp * context.resources.displayMetrics.scaledDensity
    val wide = text.count { it.code >= 0x2E80 } > text.length / 3 // Chinese, Japanese, Korean
    val perLine = (screenWidth - dp(80f)) / (px * if (wide) 1.05f else 0.55f)
    val fits = (perLine * lines).toInt().coerceAtLeast(20)
    if (text.length <= fits) return text
    var cut = text.length - fits + 1
    if (!wide) {
      val space = text.indexOf(' ', cut)
      if (space in cut until text.length - 1) cut = space + 1
    }
    return "…" + text.substring(cut)
  }

  /** A small dot in the top bar that swells and brightens with the sound. */
  private class DotView(context: Context, private val tint: Int) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = tint }
    private val still = runCatching {
      Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }.getOrDefault(false)
    var level = 0f
      set(value) {
        field = value
        invalidate()
      }

    override fun onDraw(canvas: Canvas) {
      val r = minOf(width, height) / 2f
      paint.alpha = (110 + level * 145).toInt().coerceIn(0, 255)
      canvas.drawCircle(width / 2f, height / 2f, r * if (still) 0.7f else 0.5f + level * 0.5f, paint)
    }
  }

  /** Translucent rings that grow with the sound, like the wave in the app (on the bubble). */
  private class WaveView(context: Context, private val tint: Int) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    // with animations turned off in the phone's settings, the rings only brighten
    private val still = runCatching {
      Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }.getOrDefault(false)
    private var shownLevel = 0f
    var level = 0f
      set(value) {
        field = value
        invalidate()
      }

    override fun onDraw(canvas: Canvas) {
      shownLevel += (level - shownLevel) * 0.5f
      val cx = width / 2f
      val cy = height / 2f
      val r = minOf(width, height) / 2f
      for (i in 0 until 3) {
        val reach = if (still) 0.75f else 0.45f + shownLevel * (0.2f + 0.18f * i)
        paint.color = tint
        paint.alpha = ((0.12f + shownLevel * 0.3f) * (255 - 60 * i)).toInt().coerceIn(0, 255)
        canvas.drawCircle(cx, cy, r * minOf(1f, reach + i * 0.12f), paint)
      }
      paint.alpha = 255
      canvas.drawCircle(cx, cy, r * 0.28f, paint)
      if (abs(level - shownLevel) > 0.01f && !still) postInvalidateOnAnimation()
    }
  }
}
