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

    // Stage 5: Reroute / Keep going pressed on the strip.
    Events("onAction")

    OnCreate {
      RideOverlayWindow.onAction = { action -> sendEvent("onAction", mapOf("action" to action)) }
    }

    OnDestroy {
      RideOverlayWindow.onAction = null
    }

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

    // stateJson: src/overlay/rideOverlayContent.ts RideOverlayState.
    Function("show") { stateJson: String ->
      val ctx = context
      main.post { RideOverlayWindow.show(ctx, stateJson) }
    }

    // Stage 5: bring Shotgun to the front before it hands Google Maps a new
    // route (owner's idea, 6 Dec 2026), so Google is reopened from Shotgun
    // rather than receiving the route while its navigation is on screen.
    // "Display over other apps" allows this start from the background.
    Function("bringToFront") {
      val ctx = context
      val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      if (launch == null) {
        false
      } else {
        launch.addFlags(
          Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP
        )
        try {
          ctx.startActivity(launch)
          true
        } catch (e: Exception) {
          android.util.Log.w("RideOverlay", "[overlay] bringToFront failed", e)
          false
        }
      }
    }

    Function("hide") {
      main.post { RideOverlayWindow.hide() }
    }
  }
}
