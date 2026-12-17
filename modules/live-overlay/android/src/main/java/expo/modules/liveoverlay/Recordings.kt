package expo.modules.liveoverlay

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Keeps each live translation session: the translation read aloud by a native voice (one MP3)
 * and a transcript with times. They stay in the app until exported to Downloads or shared.
 */
object Recordings {
  private const val TAG = "LiveOverlay"

  fun dir(context: Context) = File(context.filesDir, "live").apply { mkdirs() }

  /** One session being written while live translation runs. */
  class Session(context: Context, private var to: String, private val from: String, title: String, private val withAudio: Boolean) {
    val id = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(Date())
    private val folder = dir(context)
    private val audio = File(folder, "$id.mp3")
    private val text = File(folder, "$id.txt")
    private val meta = File(folder, "$id.json")
    private val started = System.currentTimeMillis()
    private val writer = Executors.newSingleThreadExecutor()
    private var lines = 0
    private var bytes = 0L

    init {
      text.writeText("$title\n\n")
      save()
    }

    fun setTarget(code: String) {
      to = code
    }

    fun add(seconds: Long, original: String, translation: String) {
      val target = to
      writer.execute {
        runCatching {
          val stamp = "%d:%02d:%02d".format(seconds / 3600, (seconds / 60) % 60, seconds % 60)
          text.appendText("[$stamp] $translation\n         $original\n\n")
          lines++
          if (withAudio) FileOutputStream(audio, true).use { out ->
            for (piece in pieces(translation)) {
              val clip = voice(piece, target) ?: continue
              out.write(clip)
              bytes += clip.size
            }
          }
          save()
        }.onFailure { Log.w(TAG, "Could not save to the recording", it) }
      }
    }

    fun finish() {
      writer.execute { save() }
      writer.shutdown()
    }

    private fun save() {
      meta.writeText(JSONObject().apply {
        put("id", id)
        put("started", started)
        put("seconds", (System.currentTimeMillis() - started) / 1000)
        put("from", from)
        put("to", to)
        put("lines", lines)
        put("audio", bytes > 0)
      }.toString())
    }
  }

  /** Google's voice reads at most about 200 characters at a time, so long sentences are split at words. */
  private fun pieces(text: String): List<String> {
    val out = mutableListOf<String>()
    var rest = text.trim()
    while (rest.length > 180) {
      var cut = rest.lastIndexOfAny(charArrayOf('.', ',', ';', '!', '?', '。', '，', ' '), 180)
      if (cut < 60) cut = 180
      out += rest.substring(0, cut + 1).trim()
      rest = rest.substring(cut + 1).trim()
    }
    if (rest.isNotEmpty()) out += rest
    return out
  }

  private fun voice(text: String, lang: String): ByteArray? {
    val url = "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${URLEncoder.encode(lang, "UTF-8")}&q=${URLEncoder.encode(text, "UTF-8")}"
    val conn = URL(url).openConnection() as HttpURLConnection
    conn.connectTimeout = 6000
    conn.readTimeout = 10000
    conn.setRequestProperty("User-Agent", "Mozilla/5.0")
    return try {
      if (conn.responseCode != 200) null
      else conn.inputStream.use { it.readBytes() }.takeIf { it.size > 200 }
    } catch (e: Exception) {
      null
    } finally {
      conn.disconnect()
    }
  }

  fun list(context: Context): List<Map<String, Any?>> =
    dir(context).listFiles { f -> f.name.endsWith(".json") }.orEmpty()
      .mapNotNull { runCatching { JSONObject(it.readText()) }.getOrNull() }
      .filter { it.optInt("lines") > 0 }
      .sortedByDescending { it.optLong("started") }
      .map {
        mapOf(
          "id" to it.optString("id"),
          "started" to it.optLong("started").toDouble(),
          "seconds" to it.optLong("seconds").toDouble(),
          "from" to it.optString("from"),
          "to" to it.optString("to"),
          "lines" to it.optInt("lines"),
          "audio" to it.optBoolean("audio"),
        )
      }

  fun delete(context: Context, id: String) {
    val folder = dir(context)
    for (ext in listOf("mp3", "txt", "json")) File(folder, "$id.$ext").delete()
  }

  /**
   * Copies the recording's MP3 and transcript to Downloads/Translate+. Returns the audio's (or,
   * without audio, the transcript's) address, for sharing.
   */
  fun export(context: Context, id: String): Uri? {
    val folder = dir(context)
    val audio = File(folder, "$id.mp3").takeIf { it.exists() && it.length() > 0 }
    val text = File(folder, "$id.txt")
    val name = "Translate+ $id"
    val textUri = copy(context, text, "$name.txt", "text/plain")
    val audioUri = audio?.let { copy(context, it, "$name.mp3", "audio/mpeg") }
    return audioUri ?: textUri
  }

  private fun copy(context: Context, file: File, name: String, mime: String): Uri? {
    if (!file.exists()) return null
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Translate+")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
    resolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
    values.clear()
    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
    resolver.update(uri, values, null, null)
    return uri
  }

  fun share(context: Context, uri: Uri, title: String) {
    val mime = context.contentResolver.getType(uri) ?: "audio/mpeg"
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mime
      putExtra(Intent.EXTRA_STREAM, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(send, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
  }
}
