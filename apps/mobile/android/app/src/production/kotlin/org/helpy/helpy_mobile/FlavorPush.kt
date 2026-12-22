package org.helpy.helpy_mobile

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

internal object FlavorPush {
    fun token(context: Context, accept: (String?) -> Unit) {
        val appId = context.getString(R.string.helpy_firebase_app_id)
        val project = context.getString(R.string.helpy_firebase_project_id)
        val key = context.getString(R.string.helpy_firebase_api_key)
        val sender = context.getString(R.string.helpy_firebase_sender_id)
        if (listOf(appId, project, key, sender).any { it.isBlank() }) {
            accept(null)
            return
        }
        try {
            if (FirebaseApp.getApps(context).isEmpty()) FirebaseApp.initializeApp(context,
                FirebaseOptions.Builder().setApplicationId(appId).setProjectId(project)
                    .setApiKey(key).setGcmSenderId(sender).build())
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                accept(if (task.isSuccessful) task.result else null)
            }
        } catch (_: IllegalStateException) {
            accept(null)
        } catch (_: IllegalArgumentException) {
            accept(null)
        }
    }
}

class HelpyFirebaseService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        DeviceNotifications.receive(applicationContext, message.data)
    }
    override fun onNewToken(token: String) {
        // Flutter obtains the current token on attach, resume and periodic refresh.
        DeviceNotifications.refreshToken?.invoke()
    }
}
