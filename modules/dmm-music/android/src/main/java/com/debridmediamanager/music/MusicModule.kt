package com.debridmediamanager.music

import android.content.Intent
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Music's player on Android (src/backgroundMusic.ts): it plays on with the app in the background, which the films' player does not. */
@UnstableApi
class MusicModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val service get() = Intent(context, MusicService::class.java)

  override fun definition() = ModuleDefinition {
    Name("DmmMusic")
    Events("onPlaying", "onPaused", "onBuffer", "onProgress", "onEnd", "onError", "onNext", "onPrevious")

    OnCreate { Music.emit = { name, body -> sendEvent(name, body) } }
    OnDestroy { Music.emit = { _, _ -> } }
    // The system refuses a start from the background; the service runs then already.
    val start = { runCatching { context.startService(service) } }

    AsyncFunction("load") { track: Map<String, Any?> ->
      Music.load(context, track)
      start()
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("play") {
      Music.play()
      start()
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("pause") { Music.pause() }.runOnQueue(Queues.MAIN)
    AsyncFunction("seek") { seconds: Double -> Music.seek(seconds) }.runOnQueue(Queues.MAIN)
    AsyncFunction("stop") {
      Music.stop()
      context.stopService(service)
      Unit
    }.runOnQueue(Queues.MAIN)
  }
}
