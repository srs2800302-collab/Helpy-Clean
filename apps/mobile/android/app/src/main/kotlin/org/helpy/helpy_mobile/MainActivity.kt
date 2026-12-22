package org.helpy.helpy_mobile

import android.content.Intent
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var channel: MethodChannel? = null
    private var photoChannel: MethodChannel? = null
    private var photos: PhotoPicker? = null
    private var locationChannel: MethodChannel? = null
    private var location: OneShotLocation? = null
    private var qrChannel: MethodChannel? = null
    private var qr: PaymentQrSaver? = null
    private var pushChannel: MethodChannel? = null
    private var resumed = false
    private var currentChat: String? = null
    private var pendingTap: Intent? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val secure = ProtectedStorage(applicationContext)
        channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.helpy/protected-storage")
            .apply { setMethodCallHandler(secure) }
        photos = PhotoPicker(this)
        qr = PaymentQrSaver(this)
        qrChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.helpy/payment-qr")
            .apply { setMethodCallHandler(qr) }
        location = OneShotLocation(this)
        locationChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.helpy/location")
            .apply { setMethodCallHandler(location) }
        photoChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.helpy/photo-picker")
            .apply { setMethodCallHandler(photos) }
        DeviceNotifications.createChannels(this)
        pendingTap = intent?.takeIf { it.action == DeviceNotifications.tapAction }
        pushChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.helpy/notifications").apply {
            setMethodCallHandler { call, result ->
                try {
                    when (call.method) {
                        "device" -> result.success(DeviceNotifications.device(applicationContext))
                        "token" -> FlavorPush.token(applicationContext) { value -> result.success(value) }
                        "binding" -> { DeviceNotifications.setBinding(applicationContext, call.argument<String>("id")); result.success(null) }
                        "chat" -> { currentChat = call.argument<String>("id"); DeviceNotifications.foregroundChat = if (resumed) currentChat else null; result.success(null) }
                        "takeTap" -> { val value = DeviceNotifications.tap(applicationContext, pendingTap); pendingTap = null; result.success(value) }
                        "permission" -> {
                            val asked = getPreferences(MODE_PRIVATE)
                            if (Build.VERSION.SDK_INT >= 33 && resumed && !asked.getBoolean("notificationPermissionAsked", false) &&
                                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                                asked.edit().putBoolean("notificationPermissionAsked", true).apply()
                                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 846)
                            }
                            result.success(null)
                        }
                        else -> result.notImplemented()
                    }
                } catch (_: Exception) { result.error("NotificationUnavailable", "NotificationUnavailable", null) }
            }
        }
        DeviceNotifications.refreshToken = { runOnUiThread { pushChannel?.invokeMethod("tokenChanged", null) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == DeviceNotifications.tapAction) {
            pendingTap = intent
            pushChannel?.invokeMethod("tap", null)
        }
    }

    override fun onResume() {
        super.onResume(); resumed = true; DeviceNotifications.foregroundChat = currentChat
    }

    override fun onPause() {
        resumed = false; DeviceNotifications.foregroundChat = null; super.onPause()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == PhotoPicker.requestCode) photos?.onResult(resultCode, data)
        if (requestCode == PaymentQrSaver.requestCode) qr?.onResult(resultCode, data)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        DeviceNotifications.refreshToken = null; DeviceNotifications.foregroundChat = null
        pushChannel?.setMethodCallHandler(null); pushChannel = null
        qrChannel?.setMethodCallHandler(null); qrChannel = null
        qr?.detach(); qr = null
        locationChannel?.setMethodCallHandler(null)
        locationChannel = null
        location?.detach()
        location = null
        channel?.setMethodCallHandler(null)
        channel = null
        photoChannel?.setMethodCallHandler(null)
        photoChannel = null
        photos?.detach()
        photos = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == OneShotLocation.requestCode) location?.permissionResult(grantResults.isNotEmpty() && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED)
    }
}
