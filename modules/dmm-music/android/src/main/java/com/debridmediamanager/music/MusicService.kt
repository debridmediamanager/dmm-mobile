package com.debridmediamanager.music

import android.content.Intent
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/** Keeps music playing with the app in the background or the screen off, with the system's media controls. */
@UnstableApi
class MusicService : MediaSessionService() {
  private var session: MediaSession? = null

  override fun onCreate() {
    super.onCreate()
    val player = Music.controls ?: return stopSelf()
    val built = MediaSession.Builder(this, player)
    // A tap on the notification comes back to the app.
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      built.setSessionActivity(android.app.PendingIntent.getActivity(this, 0, it, android.app.PendingIntent.FLAG_IMMUTABLE))
    }
    session = built.build().also { addSession(it) }
  }

  override fun onGetSession(controller: MediaSession.ControllerInfo): MediaSession? = session

  /** Swiped away: the app that picks the next track is gone, so the music ends with it. */
  override fun onTaskRemoved(rootIntent: Intent?) = pauseAllPlayersAndStopSelf()

  override fun onDestroy() {
    session?.release()
    session = null
    super.onDestroy()
  }
}
