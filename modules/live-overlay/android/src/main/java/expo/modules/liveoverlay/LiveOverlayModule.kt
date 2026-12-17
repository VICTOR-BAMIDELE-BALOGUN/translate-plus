package expo.modules.liveoverlay

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JavaScript side of the floating translator: permissions, start and stop, and its events. */
class LiveOverlayModule : Module() {
  companion object {
    private const val CAPTURE_REQUEST = 7341
  }

  // waiting for the "Start recording or casting?" answer
  private var pending: Pair<Map<String, Any?>, Promise>? = null

  private val context get() = appContext.reactContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("LiveOverlay")
    Events("onState", "onTranscript", "onTarget", "onOpacity")

    OnCreate {
      LiveOverlayService.listener = { name, body -> sendEvent(name, body) }
    }
    OnDestroy {
      LiveOverlayService.listener = null
    }

    /** Playback capture needs Android 10; feeding captured audio to the recogniser needs 13. */
    Function("isSupported") { Build.VERSION.SDK_INT >= 33 }
    Function("isRunning") { LiveOverlayService.running }
    Function("canDrawOverlays") { Settings.canDrawOverlays(context) }

    Function("openOverlaySettings") {
      val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    /**
     * Starts live translation. mode "device" asks Android for permission to capture what the
     * phone plays (resolves false if the person says no); mode "mic" listens to the room.
     */
    AsyncFunction("start") { options: Map<String, Any?>, promise: Promise ->
      if (LiveOverlayService.running) LiveOverlayService.stop(context)
      if (options["mode"] == "device") {
        val activity: Activity = appContext.currentActivity ?: run {
          promise.reject("ERR_NO_ACTIVITY", "Open Translate+ first", null)
          return@AsyncFunction
        }
        val mpm = context.getSystemService(MediaProjectionManager::class.java)
        pending = options to promise
        // the whole screen, so everything the phone plays is heard; Android then skips the
        // "A single app" choice
        val ask = if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
          else mpm.createScreenCaptureIntent()
        activity.startActivityForResult(ask, CAPTURE_REQUEST)
      } else {
        launch(options, null, 0)
        promise.resolve(true)
      }
    }

    Function("stop") { LiveOverlayService.stop(context) }

    /** Past sessions: the translation read aloud (MP3) and its transcript. */
    AsyncFunction("listRecordings") { Recordings.list(context) }

    AsyncFunction("deleteRecording") { id: String -> Recordings.delete(context, id) }

    /** Saves a session to Downloads/Translate+ and, with share, opens the share sheet. */
    AsyncFunction("exportRecording") { id: String, share: Boolean, title: String ->
      val uri = Recordings.export(context, id) ?: throw IllegalStateException("Could not save the recording")
      if (share) Recordings.share(context, uri, title)
      "Download/Translate+"
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != CAPTURE_REQUEST) return@OnActivityResult
      val (options, promise) = pending ?: return@OnActivityResult
      pending = null
      android.util.Log.i("LiveOverlay", "capture answer ${payload.resultCode}")
      if (payload.resultCode != Activity.RESULT_OK || payload.data == null) {
        promise.resolve(false)
        return@OnActivityResult
      }
      launch(options, payload.data, payload.resultCode)
      promise.resolve(true)
    }
  }

  private fun launch(options: Map<String, Any?>, projection: Intent?, resultCode: Int) {
    val intent = Intent(context, LiveOverlayService::class.java).apply {
      for ((key, value) in options) {
        when (value) {
          is String -> putExtra(key, value)
          is Number -> putExtra(key, value.toFloat())
          is Boolean -> putExtra(key, value)
        }
      }
      if (projection != null) {
        putExtra("projection", projection)
        putExtra("resultCode", resultCode)
      }
    }
    ContextCompat.startForegroundService(context, intent)
  }
}
