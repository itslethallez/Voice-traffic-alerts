package expo.modules.rideoverlay

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The "Riding shotgun" strip over the driver's nav app (Android only - iOS
 * allows no overlays). JS decides what it says (src/overlay/); this module
 * only draws, places, drags and hides it. [overlay] log tag.
 */
class RideOverlayModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("RideOverlay")

    AsyncFunction<Boolean>("canDrawOverlaysAsync") {
      Settings.canDrawOverlays(context)
    }

    Function("openOverlaySettings") {
      val intent = Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:${context.packageName}")
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(intent)
      } catch (_: ActivityNotFoundException) {
        context.startActivity(
          Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
      }
    }

    // pagesJson: [{ title, subtitle, accentColor, effect }] - rotated here on
    // a native timer, so it keeps cycling with JS throttled in the background.
    Function("show") { pagesJson: String, dotColor: String ->
      val ctx = context
      main.post { RideOverlayWindow.show(ctx, pagesJson, dotColor) }
    }

    Function("hide") {
      main.post { RideOverlayWindow.hide() }
    }
  }
}
