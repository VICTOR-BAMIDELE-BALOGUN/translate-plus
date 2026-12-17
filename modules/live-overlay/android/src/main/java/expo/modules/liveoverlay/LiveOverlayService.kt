package expo.modules.liveoverlay

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.FileDescriptor
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import kotlin.math.sqrt

/**
 * Live translation in a floating window, for videos, live streams, radio and anything else.
 *
 * Audio comes either from what the phone itself is playing (Android's playback capture, the
 * same permission as screen casting, so the sound is clean) or from the microphone (a radio
 * or TV in the room). It is streamed into the speech recogniser as one long segmented session,
 * the text is translated here (so it keeps working while another app is in front), and the
 * result is shown in a draggable, translucent window over every other app.
 */
class LiveOverlayService : Service() {
  companion object {
    private const val TAG = "LiveOverlay"
    private const val CHANNEL = "live_translate"
    private const val NOTIFICATION_ID = 4717
    const val ACTION_STOP = "expo.modules.liveoverlay.STOP"
    private const val RATE = 16000

    @Volatile var running = false
      private set
    var listener: ((String, Map<String, Any?>) -> Unit)? = null
    private var current: LiveOverlayService? = null

    fun stop(context: Context) {
      current?.shutdown() ?: context.stopService(Intent(context, LiveOverlayService::class.java))
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val translator = Executors.newSingleThreadExecutor()
  private var projection: MediaProjection? = null
  private var record: AudioRecord? = null
  private var reader: Thread? = null
  @Volatile private var capturing = false
  @Volatile private var pipeOut: FileDescriptor? = null
  private var pipePair: Array<ParcelFileDescriptor>? = null
  private var recognizer: SpeechRecognizer? = null
  private var overlay: OverlayWindow? = null
  private var restarts = 0
  private var lastRestart = 0L
  private val onDevice = OnDeviceTranslator()
  // an online service that refused (rate limit or block) is left alone for a minute
  private val resting = java.util.concurrent.ConcurrentHashMap<String, Long>()
  @Volatile private var lastOnline = 0L

  private var from = "auto"
  private var to = "en"
  private var locale = "en-US"

  // the app's translation settings: the same choice of engine as the Translate tab
  private var translationMode = "offlineFirst"
  private var provider = "google"
  private var offlineLanguages: Set<String> = emptySet()

  /**
   * The phone's own model first only where the Translate tab would use it too: offline mode
   * allowed, a fixed source language, and both languages downloaded in Settings. Otherwise
   * Google online, which translates much better.
   */
  private fun deviceFirst(): Boolean {
    if (translationMode == "offlineOnly") return true
    return translationMode == "offlineFirst" && !auto && from in offlineLanguages && to in offlineLanguages
  }

  // "Detect automatically": the recogniser listens for every language installed on the phone and
  // follows the speaker when they change language
  private var auto = false
  private var hints: List<String> = emptyList()
  private var allowed: List<String>? = null
  private var detectedTwice: String? = null
  private var names = JSONObject()

  // the running time, and the session kept for exporting later
  private var startedAt = 0L
  private var session: Recordings.Session? = null
  private val recorder = Executors.newSingleThreadExecutor()
  private var lastOriginal = ""

  // translation: only the newest text is translated; anything older that is still waiting is skipped
  /** One piece of speech to translate: which sentence it belongs to, and whether it is finished. */
  private data class Job(val seq: Int, val text: String, val final: Boolean)
  @Volatile private var wanted: Job? = null
  // sentences are numbered so a late translation lands on its own line, not on a newer one
  private var seq = 0
  private var sentenceOpen = false
  private val speakers = Speakers(RATE)
  @Volatile private var translating = false
  private val cache = object : LinkedHashMap<String, String>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?) = size > 200
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      shutdown()
      return START_NOT_STICKY
    }
    if (running || intent == null) return START_NOT_STICKY
    val mode = intent.getStringExtra("mode") ?: "device"
    from = intent.getStringExtra("from") ?: "auto"
    to = intent.getStringExtra("to") ?: "en"
    locale = intent.getStringExtra("locale") ?: ""
    auto = from == "auto" || locale.isEmpty()
    names = runCatching { JSONObject(intent.getStringExtra("names") ?: "{}") }.getOrDefault(JSONObject())
    hints = runCatching { JSONArray(intent.getStringExtra("hints") ?: "[]") }.getOrNull()
      ?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
    if (locale.isEmpty()) locale = hints.firstOrNull() ?: java.util.Locale.getDefault().toLanguageTag()
    translationMode = intent.getStringExtra("translationMode") ?: "offlineFirst"
    provider = intent.getStringExtra("provider") ?: "google"
    offlineLanguages = runCatching { JSONArray(intent.getStringExtra("offlineLanguages") ?: "[]") }.getOrNull()
      ?.let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } ?: emptySet()

    Log.i(TAG, "start mode=$mode from=$from to=$to locale=$locale")
    startForegroundNow(mode, intent.getStringExtra("notification") ?: "Translating")
    current = this
    running = true

    try {
      val labels = (intent.extras ?: Bundle()).apply { putString("toName", nameOf(to)) }
      if (!auto) labels.putString("autoName", nameOf(from))
      overlay = OverlayWindow(
        this, labels,
        onClose = { shutdown() },
        onTarget = { code -> changeTarget(code) },
        onOpacity = { value -> emit("onOpacity", mapOf("opacity" to value.toDouble())) },
      ).also { it.show() }
      onDevice.prepare(this, locale, to)
      startedAt = android.os.SystemClock.elapsedRealtime()
      tick()
      session = Recordings.Session(
        this, to, from, intent.getStringExtra("title") ?: "Translate+", intent.getBooleanExtra("saveAudio", true)
      )
      record = if (mode == "device") deviceRecorder(intent) else micRecorder()
      if (record?.state != AudioRecord.STATE_INITIALIZED) throw IllegalStateException("The audio could not be opened")
      startReading()
      prepareLanguages { startRecognizer() }
      emit("onState", mapOf("state" to "running", "mode" to mode))
    } catch (e: Exception) {
      Log.w(TAG, "Could not start", e)
      emit("onState", mapOf("state" to "error", "message" to (e.message ?: e.javaClass.simpleName)))
      shutdown()
    }
    return START_NOT_STICKY
  }

  private fun startForegroundNow(mode: String, text: String) {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Live translation", NotificationManager.IMPORTANCE_LOW))
    }
    val stop = PendingIntent.getService(
      this, 1, Intent(this, LiveOverlayService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
    val notification = builder
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("Translate+")
      .setContentText(text)
      .setOngoing(true)
      .setUsesChronometer(true)
      .setWhen(System.currentTimeMillis())
      .addAction(Notification.Action.Builder(null, "Stop", stop).build())
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val type = if (mode == "device") ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      startForeground(NOTIFICATION_ID, notification, type)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  // ---- audio ----

  private fun bufferSize() =
    maxOf(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), RATE / 5 * 2)

  private fun format() = AudioFormat.Builder()
    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
    .setSampleRate(RATE)
    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
    .build()

  /** What other apps are playing: videos, streams, radio apps, podcasts. */
  @Suppress("MissingPermission")
  private fun deviceRecorder(intent: Intent): AudioRecord {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IllegalStateException("Needs Android 10 or later")
    val data: Intent = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra("projection", Intent::class.java)
      else @Suppress("DEPRECATION") intent.getParcelableExtra("projection")) ?: throw IllegalStateException("No permission to capture audio")
    val mpm = getSystemService(MediaProjectionManager::class.java)
    val mp = mpm.getMediaProjection(intent.getIntExtra("resultCode", 0), data) ?: throw IllegalStateException("Capture was not allowed")
    mp.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() {
        main.post { shutdown() }
      }
    }, main)
    projection = mp
    // everything the phone plays: videos, streams, radio, games
    val config = AudioPlaybackCaptureConfiguration.Builder(mp)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .build()
    return AudioRecord.Builder()
      .setAudioFormat(format())
      .setBufferSizeInBytes(bufferSize())
      .setAudioPlaybackCaptureConfig(config)
      .build()
  }

  /** A radio, TV or speaker in the room. */
  @Suppress("MissingPermission")
  private fun micRecorder(): AudioRecord =
    AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferSize())

  /** Reads the audio continuously and feeds whichever recogniser session is current. */
  private fun startReading() {
    val rec = record ?: return
    rec.startRecording()
    capturing = true
    reader = Thread {
      val buf = ByteArray(RATE / 10 * 2) // 100 ms
      var lastLevel = 0L
      while (capturing) {
        val n = rec.read(buf, 0, buf.size)
        if (n <= 0) continue
        val now = System.currentTimeMillis()
        val level = level(buf, n)
        if (level > 0.05f) lastLoudAt = android.os.SystemClock.uptimeMillis()
        // who is speaking: every buffer with sound in it
        speakers.feed(buf, n, level > 0.05f)
        if (now - lastLevel > 90) {
          lastLevel = now
          main.post { overlay?.setLevel(level) }
        }
        val fd = pipeOut ?: continue
        try {
          var off = 0
          while (off < n) off += Os.write(fd, buf, off, n - off)
        } catch (e: ErrnoException) {
          // EAGAIN: the recogniser is not reading right now, so this bit of audio is dropped;
          // EPIPE: its session ended and the next one gets a new pipe
          if (e.errno != OsConstants.EAGAIN && pipeOut === fd) pipeOut = null
        } catch (e: Exception) {
          if (pipeOut === fd) pipeOut = null
        }
      }
    }.apply {
      name = "live-overlay-audio"
      start()
    }
  }

  private fun level(buf: ByteArray, n: Int): Float {
    var sum = 0.0
    val samples = n / 2
    for (i in 0 until samples) {
      val s = ((buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xff)).toShort().toDouble()
      sum += s * s
    }
    val rms = sqrt(sum / maxOf(1, samples))
    return (rms / 3000.0).coerceIn(0.0, 1.0).toFloat()
  }

  // ---- recognition ----

  private fun elapsed() = (android.os.SystemClock.elapsedRealtime() - startedAt) / 1000

  @Volatile private var lastHeardAt = 0L
  @Volatile private var lastLoudAt = 0L

  private fun tick() {
    if (!running) return
    overlay?.setTime(elapsed())
    // watchdog: sound is playing but the recogniser has said nothing for a while, so it has
    // stalled without reporting an error. Start a fresh session instead of sitting frozen.
    val now = android.os.SystemClock.uptimeMillis()
    if (now - lastLoudAt < 2000 && now - maxOf(lastHeardAt, lastRestart) > 12_000) {
      Log.i(TAG, "recogniser stalled, restarting")
      restartSoon(0)
    }
    main.postAtTime({ tick() }, "tick", android.os.SystemClock.uptimeMillis() + 1000)
  }

  private fun nameOf(code: String): String {
    if (code.isEmpty() || code == "auto") return ""
    names.optString(code).takeIf { it.isNotEmpty() }?.let { return it }
    val prefix = code.substringBefore('-').substringBefore('_')
    names.optString(prefix).takeIf { it.isNotEmpty() }?.let { return it }
    if (prefix == "zh") names.optString("zh-CN").takeIf { it.isNotEmpty() }?.let { return it }
    return java.util.Locale.forLanguageTag(code).displayLanguage.ifEmpty { code }
  }

  private fun same(a: String, b: String) = a.substringBefore('-').equals(b.substringBefore('-'), ignoreCase = true)

  /** The person chose another language to translate into, in the floating window. */
  private fun changeTarget(code: String) {
    to = code
    onDevice.prepare(this, locale, to)
    session?.setTarget(code)
    synchronized(cache) { cache.clear() }
    emit("onTarget", mapOf("to" to code))
    if (lastOriginal.isNotEmpty()) {
      wanted = Job(seq, lastOriginal, false)
      if (!translating) translateNext()
    }
  }

  /**
   * "Detect language": listen for every language the phone has downloaded for on-device
   * recognition (up to 10), not just the app's own two, so a video in any of them is understood.
   * The person's own languages come first, in their chosen accent.
   */
  private fun prepareLanguages(then: () -> Unit) {
    if (!auto || Build.VERSION.SDK_INT < 33) {
      then()
      return
    }
    val probe = runCatching { SpeechRecognizer.createSpeechRecognizer(this) }.getOrNull()
    if (probe == null) {
      then()
      return
    }
    val done = java.util.concurrent.atomic.AtomicBoolean(false)
    val finish: (List<String>) -> Unit = { installed ->
      if (done.compareAndSet(false, true)) main.post {
        runCatching { probe.destroy() }
        Log.i(TAG, "installed on-device languages: $installed")
        if (installed.isNotEmpty()) {
          val merged = mutableListOf<String>()
          for (l in listOf(locale) + hints + installed) {
            if (installed.any { same(it, l) } && merged.none { same(it, l) }) merged.add(l)
          }
          allowed = merged.take(10)
          if (merged.none { same(it, locale) }) {
            locale = merged.first()
            onDevice.prepare(this, locale, to)
          }
        }
        if (running) then()
      }
    }
    try {
      probe.checkRecognitionSupport(
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH),
        mainExecutor,
        object : RecognitionSupportCallback {
          override fun onSupportResult(support: RecognitionSupport) {
            Log.i(
              TAG,
              "recognition support: installed=${support.installedOnDeviceLanguages} pending=${support.pendingOnDeviceLanguages} " +
                "onDevice=${support.supportedOnDeviceLanguages} online=${support.onlineLanguages}"
            )
            finish(support.installedOnDeviceLanguages)
          }
          override fun onError(error: Int) {
            Log.i(TAG, "recognition support check failed: error $error")
            finish(emptyList())
          }
        },
      )
    } catch (e: Exception) {
      finish(emptyList())
    }
    // never wait long for the answer: listen for the app's own languages instead
    main.postDelayed({ finish(emptyList()) }, 3000)
  }

  private fun startRecognizer() {
    if (!running) return
    // auto: listen in the likeliest language, allowing a switch to any of the hinted ones
    if (auto && allowed == null) allowed = (listOf(locale) + hints).distinct().take(10)
    lastRestart = android.os.SystemClock.uptimeMillis()
    recognizer?.destroy()
    pipePair?.forEach { runCatching { it.close() } }
    val pair = ParcelFileDescriptor.createPipe()
    pipePair = pair
    // never block the audio thread: if the recogniser falls behind, audio is dropped instead
    runCatching { Os.fcntlInt(pair[1].fileDescriptor, OsConstants.F_SETFL, OsConstants.O_NONBLOCK) }
    pipeOut = pair[1].fileDescriptor

    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      val others = allowed.orEmpty()
      if (auto && Build.VERSION.SDK_INT >= 34 && others.size > 1) {
        putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
        putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, ArrayList(others))
        // balanced: switch between sentences, not word by word (quick switching mixed languages
        // inside one sentence)
        putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
        putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES, ArrayList(others))
      }
      if (Build.VERSION.SDK_INT >= 33) {
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pair[0])
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
        putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
      }
    }
    Log.i(TAG, "listening in $locale${if (auto) " (detecting among ${allowed.orEmpty()})" else ""}")
    recognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
      setRecognitionListener(Listener())
      startListening(intent)
    }
  }

  private fun restartSoon(delay: Long) {
    // results and the end of a session often arrive together: restart once
    if (delay < 100 && android.os.SystemClock.uptimeMillis() - lastRestart < 50) return
    main.removeCallbacksAndMessages("restart")
    main.postAtTime({ startRecognizer() }, "restart", android.os.SystemClock.uptimeMillis() + delay)
  }

  private inner class Listener : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(eventType: Int, params: Bundle?) {}

    override fun onLanguageDetection(results: Bundle) {
      if (Build.VERSION.SDK_INT < 34) return
      val found = results.getString(SpeechRecognizer.DETECTED_LANGUAGE) ?: return
      val sure = results.getInt(SpeechRecognizer.LANGUAGE_DETECTION_CONFIDENCE_LEVEL)
      if (sure < SpeechRecognizer.LANGUAGE_DETECTION_CONFIDENCE_LEVEL_CONFIDENT) return
      main.post { overlay?.setFrom(nameOf(found)) }
      if (same(found, locale)) {
        detectedTwice = null
        return
      }
      // the speaker changed language: listen in the new one (after hearing it twice, to be sure)
      val match = allowed.orEmpty().firstOrNull { same(it, found) } ?: return
      if (detectedTwice == match) {
        Log.i(TAG, "switching to $match")
        locale = match
        detectedTwice = null
        onDevice.prepare(this@LiveOverlayService, locale, to)
        restartSoon(0)
      } else detectedTwice = match
    }

    override fun onPartialResults(partialResults: Bundle?) {
      text(partialResults)?.let { heard(it, false) }
    }

    override fun onResults(results: Bundle?) {
      text(results)?.let { heard(it, true) }
      restartSoon(50)
    }

    override fun onSegmentResults(segmentResults: Bundle) {
      text(segmentResults)?.let { heard(it, true) }
    }

    override fun onEndOfSegmentedSession() {
      restartSoon(50)
    }

    override fun onError(error: Int) {
      Log.i(TAG, "recogniser error $error")
      if (!running) return
      when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
          // auto: try the next language this phone has
          val rest = allowed.orEmpty().filter { !same(it, locale) }
          if (auto && rest.isNotEmpty()) {
            allowed = rest
            locale = rest.first()
            restartSoon(100)
            return
          }
          emit("onState", mapOf("state" to "error", "message" to "language", "code" to error))
          main.post { overlay?.setMessage(overlay?.labels?.getString("noLanguage") ?: "This language is not available for live translation on this phone.") }
        }
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS, SpeechRecognizer.ERROR_SERVER_DISCONNECTED, SpeechRecognizer.ERROR_CLIENT -> {
          // often only for a moment, while the recogniser reconnects: keep trying, never give up
          // (giving up left the window frozen until it was started again by hand)
          restarts++
          if (restarts == 6) main.post { overlay?.setMessage(overlay?.labels?.getString("stopped") ?: "Speech recognition stopped. Tap ✕ and start again.") }
          restartSoon(minOf(3000L, 300L * restarts))
        }
        else -> {
          // silence, a timeout or a busy recogniser: start a new session, backing off if it keeps failing
          restarts++
          restartSoon(minOf(4000L, 150L * restarts))
        }
      }
    }
  }

  private fun text(bundle: Bundle?): String? =
    bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

  // ---- translation ----

  private fun heard(original: String, final: Boolean) {
    if (final) Log.i(TAG, "heard: ${original.take(60)}")
    lastHeardAt = android.os.SystemClock.uptimeMillis()
    restarts = 0
    emit("onTranscript", mapOf("text" to original, "isFinal" to final))
    lastOriginal = original
    if (!sentenceOpen) {
      seq++
      sentenceOpen = true
    }
    val line = seq
    // a finished sentence settles who said it; words still coming get a guess
    val speaker = if (final) speakers.finishSentence() else speakers.guess()
    if (final) sentenceOpen = false
    main.post { overlay?.setOriginal(line, original, speaker) }
    wanted = Job(line, original, final)
    if (!translating) translateNext()
    // every finished sentence goes into the recording, even when the screen has moved on; its
    // translation also fills its line if the screen skipped it for something newer
    if (final) {
      val at = elapsed()
      if (!recorder.isShutdown) recorder.execute {
        val out = runCatching { translate(original) }.getOrNull() ?: return@execute
        main.post { overlay?.setTranslation(line, out) }
        session?.add(at, original, out)
      }
    }
  }

  private fun translateNext() {
    if (!running) return
    val job = wanted ?: return
    wanted = null
    translating = true
    // stopping shuts the translator down; anything still arriving after that is dropped
    if (translator.isShutdown) return
    translator.execute {
      val (line, original, final) = job
      var out: String? = null
      // whatever happens, the next sentence must still be translated: a stuck flag here froze
      // the subtitles while the original kept moving
      try {
        // in-progress words go online at most every 1.5 s (Google blocks faster use); on the
        // phone there is no limit
        if (!final && !onDevice.ready) {
          val wait = 1500 - (System.currentTimeMillis() - lastOnline)
          if (wait > 0) Thread.sleep(wait)
        }
        // a finished sentence: show the phone's quick version at once, then Google's replaces it
        if (final && !deviceFirst() && onDevice.ready) {
          synchronized(cache) { cache["${if (auto) "auto" else from}|$to|f|$original"] } ?: onDevice.translate(original)?.let { quick ->
            main.post { overlay?.setTranslation(line, quick) }
          }
        }
        out = translate(original, final)
      } catch (e: Exception) {
        Log.i(TAG, "no translation: ${e.message}")
      }
      main.post {
        if (out != null) overlay?.setTranslation(line, out)
        else if (final) overlay?.setUntranslated(line, original)
        if (auto) detectedSource?.let { overlay?.setFrom(nameOf(it)) }
        translating = false
        translateNext()
      }
    }
  }

  @Volatile private var detectedSource: String? = null

  /**
   * Finished sentences use the same engine as the Translate tab. Words still being spoken are
   * replaced a moment later, so they use the phone's quick model when it is there: sending
   * each of them to Google gets the app blocked.
   */
  private fun translate(text: String, final: Boolean = true): String {
    if (!auto && same(from, to)) return text
    val key = "${if (auto) "auto" else from}|$to|${if (final) "f" else "p"}|$text"
    synchronized(cache) { cache[key] }?.let { return it }
    // the subtitle and the recording ask for the same sentence at once: one request serves both
    val task = java.util.concurrent.FutureTask { translateNow(text, final, key) }
    val already = inFlight.putIfAbsent(key, task)
    try {
      if (already != null) return already.get()
      task.run()
      return task.get()
    } catch (e: java.util.concurrent.ExecutionException) {
      throw (e.cause as? Exception) ?: e
    } finally {
      if (already == null) inFlight.remove(key, task)
    }
  }

  private val inFlight = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.FutureTask<String>>()

  private fun translateNow(text: String, final: Boolean, key: String): String {
    val first = deviceFirst() || (!final && onDevice.ready)
    val viaDevice = if (first) onDevice.translate(text) else null
    // "Offline only" never goes to the network
    val viaOnline = if (viaDevice != null || translationMode == "offlineOnly") null
      else if (provider == "mymemory") online("mymemory") { myMemory(text) } ?: online("google") { google(text) }
      else online("google") { google(text) } ?: online("mymemory") { myMemory(text) }
    // with no connection, the phone's model is still better than no subtitles at all
    val out = viaDevice ?: viaOnline ?: (if (!first) onDevice.translate(text) else null)
      ?: throw IllegalStateException("every translator failed or is resting")
    synchronized(cache) { cache[key] = out }
    return out
  }

  /** One online service, unless it refused recently. */
  private fun online(name: String, call: () -> String): String? {
    val until = resting[name] ?: 0L
    if (System.currentTimeMillis() < until) return null
    lastOnline = System.currentTimeMillis()
    return try {
      call()
    } catch (e: Exception) {
      val code = Regex("HTTP (\\d+)").find(e.message ?: "")?.groupValues?.get(1)?.toIntOrNull()
      if (code == 429 || code == 403 || code in 300..399) {
        Log.i(TAG, "$name refused ($code), resting for a minute")
        resting[name] = System.currentTimeMillis() + 60_000
      } else Log.i(TAG, "$name failed: ${e.message}")
      null
    }
  }

  private fun get(url: String): String {
    val conn = URL(url).openConnection() as HttpURLConnection
    // short: a slow service is skipped for the next one instead of holding the subtitles up
    conn.connectTimeout = 3000
    conn.readTimeout = 4000
    conn.instanceFollowRedirects = false // a redirect here means "blocked", not an answer
    // Java's default "Dalvik/…" agent gets redirected to Google's "unusual traffic" page
    conn.setRequestProperty("User-Agent", "Mozilla/5.0")
    try {
      if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
      return conn.inputStream.bufferedReader().use { it.readText() }
    } finally {
      conn.disconnect()
    }
  }

  private fun google(text: String): String {
    val q = URLEncoder.encode(text, "UTF-8")
    val sl = if (auto) "auto" else from
    val body = get("https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=$sl&tl=$to&q=$q")
    val all = org.json.JSONArray(body)
    // with "auto", Google says which language it was
    all.optString(2).takeIf { it.isNotEmpty() && it != "null" }?.let { detectedSource = it }
    val parts = all.getJSONArray(0)
    val sb = StringBuilder()
    for (i in 0 until parts.length()) sb.append(parts.getJSONArray(i).optString(0, ""))
    return sb.toString().ifEmpty { throw IllegalStateException("Empty translation") }
  }

  private fun myMemory(text: String): String {
    val q = URLEncoder.encode(text.take(450), "UTF-8")
    val pair = URLEncoder.encode("${if (auto) "autodetect" else from}|$to", "UTF-8")
    val body = get("https://api.mymemory.translated.net/get?q=$q&langpair=$pair")
    return org.json.JSONObject(body).getJSONObject("responseData").getString("translatedText")
  }

  // ---- lifecycle ----

  private fun emit(event: String, body: Map<String, Any?>) {
    main.post { listener?.invoke(event, body) }
  }

  fun shutdown() {
    if (!running && current == null) {
      stopSelf()
      return
    }
    running = false
    capturing = false
    main.removeCallbacksAndMessages(null)
    runCatching { recognizer?.destroy() }
    recognizer = null
    pipeOut = null
    pipePair?.forEach { runCatching { it.close() } }
    pipePair = null
    runCatching { record?.stop() }
    runCatching { record?.release() }
    record = null
    runCatching { projection?.stop() }
    projection = null
    overlay?.hide()
    overlay = null
    current = null
    session?.let { s -> if (!recorder.isShutdown) recorder.execute { s.finish() } }
    session = null
    listener?.invoke("onState", mapOf("state" to "stopped"))
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    if (running) shutdown()
    translator.shutdownNow()
    onDevice.close()
    recorder.shutdown()
    super.onDestroy()
  }
}
