package org.helpy.helpy_mobile

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import java.security.MessageDigest
import java.security.SecureRandom

internal object DeviceNotifications {
    private const val tag = "helpy-event"
    const val tapAction = "org.helpy.OPEN_NOTIFICATION"
    private val digestShape = Regex("[a-f0-9]{64}")
    private val channels = setOf("single", "double", "silent")
    @Volatile var foregroundChat: String? = null
    @Volatile var refreshToken: (() -> Unit)? = null
    private fun prefs(context: Context) = context.getSharedPreferences("helpy-device-notification-v1", Context.MODE_PRIVATE)
    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)
    private fun channel(kind: String) = "helpy.notification.$kind.v1"
    private fun sound(context: Context, kind: String): Uri? = if (kind == "silent") null
        else Uri.parse("android.resource://${context.packageName}/raw/helpy_$kind")

    @Synchronized fun device(context: Context): String {
        val state = prefs(context)
        state.getString("installation", null)?.let { return it }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val value = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
        check(state.edit().putString("installation", value).commit())
        return value
    }

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val label = when (context.resources.configuration.locales[0].language) {
            "ru" -> listOf("Уведомления Helpy", "Важные уведомления Helpy", "Тихие уведомления Helpy")
            "th" -> listOf("การแจ้งเตือน Helpy", "การแจ้งเตือนสำคัญ Helpy", "การแจ้งเตือนแบบเงียบ Helpy")
            else -> listOf("Helpy notifications", "Important Helpy notifications", "Silent Helpy notifications")
        }
        val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        manager(context).createNotificationChannels(listOf("single", "double", "silent").mapIndexed { index, kind ->
            NotificationChannel(channel(kind), label[index], if (kind == "silent") NotificationManager.IMPORTANCE_LOW else NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(sound(context, kind), audio)
                setBypassDnd(false)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            }
        })
    }

    @Synchronized fun setBinding(context: Context, binding: String?) {
        require(binding == null || digestShape.matches(binding))
        val state = prefs(context)
        if (binding == state.getString("binding", null)) return
        check(state.edit().putString("binding", binding).commit())
        manager(context).cancelAll()
    }

    fun tap(context: Context, intent: Intent?): String? {
        if (intent?.action != tapAction) return null
        val binding = intent.getStringExtra("bindingId") ?: return null
        if (binding != prefs(context).getString("binding", null)) return null
        return intent.getStringExtra("eventId")?.takeIf { it.isNotBlank() && it.length <= 512 }
    }

    @Suppress("DEPRECATION")
    @Synchronized fun receive(context: Context, data: Map<String, String>) {
        val bindingId = data["bindingId"]?.takeIf(digestShape::matches) ?: return
        val eventId = data["eventId"]?.takeIf { it.isNotBlank() && it.length <= 512 } ?: return
        val title = data["title"]?.takeIf { it.isNotBlank() && it.length <= 80 } ?: return
        val state = prefs(context)
        if (bindingId != state.getString("binding", null)) return
        val requested = data["priority"]?.takeIf(channels::contains) ?: return
        val open = foregroundChat
        val kind = if (open != null && open == data["chatId"]) "silent" else requested
        val id = MessageDigest.getInstance("SHA-256").digest("$bindingId:$eventId".toByteArray())
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        val now = System.currentTimeMillis()
        val seen = state.getStringSet("seen", emptySet()).orEmpty()
            .filter { (it.substringBefore(':').toLongOrNull() ?: 0L) >= now - 7_200_000L }.toMutableSet()
        if (seen.any { it.substringAfter(':') == id } || seen.size >= 4096) return
        seen.add("$now:$id")
        if (!state.edit().putStringSet("seen", seen).commit()) return
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = manager(context)
        if (!manager.areNotificationsEnabled()) return
        createChannels(context)
        val launch = Intent(context, MainActivity::class.java).setAction(tapAction)
            .setData(Uri.parse("helpy-notification://event/$id"))
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("bindingId", bindingId).putExtra("eventId", eventId)
        val click = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel(kind)) else Notification.Builder(context).setSound(sound(context,kind))
        val notice = builder.setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title).setContentIntent(click)
            .setCategory(Notification.CATEGORY_MESSAGE).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).build()
        try { manager.notify("$tag:$id", 0, notice) } catch (_: SecurityException) { /* Permission changed during dispatch. */ }
    }
}
