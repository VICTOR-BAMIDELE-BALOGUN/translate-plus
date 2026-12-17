package expo.modules.liveoverlay

import android.content.Context
import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.Translator
import com.google.mlkit.nl.translate.TranslatorOptions
import com.google.mlkit.common.model.DownloadConditions
import java.util.concurrent.TimeUnit

/**
 * Translation on the phone itself (Google ML Kit): no rate limits, no waiting for the network.
 * The language pair's models (about 30 MB each, shared with the rest of the app) download once;
 * until then, and for languages ML Kit does not have, the online services are used instead.
 */
class OnDeviceTranslator {
  companion object {
    private const val TAG = "LiveOverlay"

    /** Our codes and speech locales → ML Kit's (the same table as src/services/offline.ts). */
    fun code(lang: String): String? {
      val c = lang.replace('_', '-')
      if (c.equals("zh-TW", true) || c.startsWith("zh", true)) return TranslateLanguage.CHINESE
      val base = c.substringBefore('-').lowercase()
      val mapped = when (base) {
        "iw" -> "he"
        "nb", "nn" -> "no"
        "fil" -> "tl"
        "in" -> "id"
        else -> base
      }
      return TranslateLanguage.fromLanguageTag(mapped)
    }
  }

  private var translator: Translator? = null
  private var pair = ""
  @Volatile var ready = false
    private set

  /** Gets the pair ready (downloading its models if needed); safe to call again when either side changes. */
  @Synchronized
  fun prepare(context: Context, from: String, to: String) {
    val source = code(from)
    val target = code(to)
    val wanted = "$source>$target"
    if (wanted == pair) return
    close()
    pair = wanted
    if (source == null || target == null || source == target) {
      Log.i(TAG, "on-device translation not available for $from → $to")
      return
    }
    val t = Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(source).setTargetLanguage(target).build())
    translator = t
    t.downloadModelIfNeeded(DownloadConditions.Builder().build())
      .addOnSuccessListener {
        if (translator === t) {
          ready = true
          Log.i(TAG, "on-device translation ready: $source → $target")
        }
      }
      .addOnFailureListener { Log.i(TAG, "on-device model could not download: ${it.message}") }
  }

  /** The translation, or null when the phone cannot do it right now. */
  fun translate(text: String): String? {
    val t = synchronized(this) { if (ready) translator else null } ?: return null
    return try {
      Tasks.await(t.translate(text), 3, TimeUnit.SECONDS).takeIf { it.isNotBlank() }
    } catch (e: Exception) {
      Log.i(TAG, "on-device translation failed: ${e.message}")
      null
    }
  }

  @Synchronized
  fun close() {
    ready = false
    pair = ""
    runCatching { translator?.close() }
    translator = null
  }
}
