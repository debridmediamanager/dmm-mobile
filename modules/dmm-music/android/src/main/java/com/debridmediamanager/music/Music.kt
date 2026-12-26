package com.debridmediamanager.music

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/** Music's one player, shared by the module (which JS drives) and the service. Used from the main thread only. */
@UnstableApi
object Music {
  /** What the system's media controls see: next and previous go to the app, which holds the queue. */
  var controls: Player? = null
    private set
  private var player: ExoPlayer? = null
  private val main = Handler(Looper.getMainLooper())

  /** The app's id for the loaded track, sent with every event so that a late one is told apart. */
  private var id = 0
  var emit: (name: String, body: Map<String, Any?>) -> Unit = { _, _ -> }
  private fun send(name: String, vararg more: Pair<String, Any?>) = emit(name, mapOf("id" to id, *more))

  private val tick = object : Runnable {
    override fun run() {
      report()
      main.postDelayed(this, 500)
    }
  }
  private fun report() {
    val playing = player ?: return
    send("onProgress", "currentTime" to playing.currentPosition / 1000.0, "duration" to seconds(playing.duration))
  }
  private fun seconds(ms: Long) = if (ms == C.TIME_UNSET) 0.0 else ms / 1000.0

  private val listener = object : Player.Listener {
    override fun onIsPlayingChanged(isPlaying: Boolean) {
      main.removeCallbacks(tick)
      if (isPlaying) {
        send("onPlaying")
        main.post(tick)
      }
    }
    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
      if (playWhenReady) return
      report()
      send("onPaused")
    }
    /** A seek from the system's controls, which nothing else tells while paused. Unloading a track moves the position too: not that. */
    override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
      if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) report()
    }
    override fun onPlaybackStateChanged(state: Int) {
      if (state == Player.STATE_BUFFERING || state == Player.STATE_READY) send("onBuffer", "isBuffering" to (state == Player.STATE_BUFFERING))
      if (state == Player.STATE_ENDED) send("onEnd")
    }
    override fun onPlayerError(error: PlaybackException) = send("onError", "message" to (error.cause?.message ?: error.errorCodeName))
  }

  private fun build(context: Context): ExoPlayer {
    val http = DefaultHttpDataSource.Factory().setUserAgent("DMM Mobile").setAllowCrossProtocolRedirects(true)
    val renderers = DefaultRenderersFactory(context).setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON).setEnableDecoderFallback(true)
    val built = ExoPlayer.Builder(context, renderers, DefaultMediaSourceFactory(DefaultDataSource.Factory(context, http)))
      .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
      .setHandleAudioBecomingNoisy(true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .build()
    built.addListener(listener)
    controls = Controls(built)
    return built
  }

  fun load(context: Context, track: Map<String, Any?>) {
    val playing = player ?: build(context).also { player = it }
    id = (track["id"] as Number).toInt()
    val details = MediaMetadata.Builder()
      .setTitle(track["title"] as? String)
      .setArtist(track["artist"] as? String)
      .setAlbumTitle(track["album"] as? String)
      .setArtworkUri((track["artwork"] as? String)?.let(Uri::parse))
      .build()
    val item = MediaItem.Builder().setUri(track["uri"] as String).setMediaMetadata(details).build()
    playing.setMediaItem(item, ((track["startAt"] as? Number)?.toDouble() ?: 0.0).times(1000).toLong())
    playing.prepare()
    playing.play()
  }

  fun play() {
    val playing = player?.takeIf { it.mediaItemCount > 0 } ?: return
    if (playing.playbackState == Player.STATE_IDLE) playing.prepare()
    playing.play()
  }
  fun pause() { player?.pause() }
  fun seek(seconds: Double) { player?.seekTo((seconds * 1000).toLong()) }

  /** Unloads the track. The player stays: a media controller elsewhere can hold the service, and its session, a while longer. */
  fun stop() {
    player?.stop()
    player?.clearMediaItems()
  }

  private class Controls(player: Player) : ForwardingSimpleBasePlayer(player) {
    override fun getState(): State {
      val state = super.getState()
      return state.buildUpon().setAvailableCommands(
        state.availableCommands.buildUpon()
          .addAll(COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
          .build()
      ).build()
    }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
      when (seekCommand) {
        COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> send("onNext")
        COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> send("onPrevious")
        else -> return super.handleSeek(mediaItemIndex, positionMs, seekCommand)
      }
      return Futures.immediateVoidFuture()
    }
  }
}
