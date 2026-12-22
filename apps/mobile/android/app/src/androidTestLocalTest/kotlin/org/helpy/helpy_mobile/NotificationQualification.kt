package org.helpy.helpy_mobile

import android.Manifest
import android.app.Activity
import android.app.Instrumentation
import android.app.NotificationManager
import android.content.Intent
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/** LocalTest instrumentation only. It never simulates FCM provider delivery. */
class NotificationQualification : Instrumentation() {
    private var scenario = "allow"
    override fun onCreate(arguments: Bundle?) {
        scenario = arguments?.getString("scenario") ?: "allow"
        super.onCreate(arguments); start()
    }
    @Suppress("DEPRECATION")
    private fun qualifyLocation(result: Bundle) {
        val context = targetContext
        check(context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED)
        val activity = startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val provider = LocationManager.NETWORK_PROVIDER
        val finished = CountDownLatch(1)
        var output: Any? = null
        var failureCode: String? = null
        var oneShot: OneShotLocation? = null
        var added = false
        try {
            manager.addTestProvider(provider, false, false, false, false, true, true, true, 1, 1)
            added = true
            manager.setTestProviderEnabled(provider, true)
            check(manager.isProviderEnabled(provider)) { "Controlled network provider not enabled" }
            runOnMainSync {
                val request = OneShotLocation(activity)
                oneShot = request
                request.onMethodCall(MethodCall("current", null), object : MethodChannel.Result {
                    override fun success(value: Any?) { output = value; finished.countDown() }
                    override fun error(code: String, message: String?, details: Any?) { failureCode = code; finished.countDown() }
                    override fun notImplemented() { failureCode = "notImplemented"; finished.countDown() }
                })
            }
            val until = SystemClock.elapsedRealtime() + 8000
            while (finished.count > 0 && SystemClock.elapsedRealtime() < until) {
                manager.setTestProviderLocation(provider, Location(provider).apply {
                    latitude = 12.934694; longitude = 100.8834771
                    accuracy = 5f; time = System.currentTimeMillis()
                    elapsedRealtimeNanos = SystemClock.elapsedRealtimeNanos()
                    // Before Android R the framework only delivers coarse fixes from
                    // the no-GPS member of a provider report. This is test data only:
                    // the real LocationManager still performs permission/coarsening.
                    if (Build.VERSION.SDK_INT < 30) {
                        val networkOnly = Location(this)
                        extras = Bundle().apply { putParcelable("noGPSLocation", networkOnly) }
                    }
                })
                finished.await(250, TimeUnit.MILLISECONDS)
            }
            check(finished.count == 0L && failureCode == null) { "Network location did not resolve: $failureCode" }
            val point = output as? Map<*, *> ?: error("Missing resolved point")
            val lat = (point["latitude"] as Number).toDouble()
            val lon = (point["longitude"] as Number).toDouble()
            // Coarse permission may intentionally apply Android's position quantization.
            check(lat.isFinite() && lon.isFinite() && abs(lat - 12.934694) < 0.2 && abs(lon - 100.8834771) < 0.2)
            result.putString("stream", "PORT-10 native location: granted coarse permission, controlled network provider, resolved coordinate $lat,$lon\n")
        } finally {
            runOnMainSync { oneShot?.detach(); activity.finish() }
            if (added) manager.removeTestProvider(provider)
        }
    }

    override fun onStart() {
        val context = targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        val result = Bundle()
        val binding = "d".repeat(64)
        val nonce = SystemClock.elapsedRealtime().toString()
        fun notices(count: Int) {
            val until = SystemClock.elapsedRealtime() + 4000
            while (manager.activeNotifications.size != count && SystemClock.elapsedRealtime() < until) SystemClock.sleep(40)
            check(manager.activeNotifications.size == count) { "Expected $count active notices" }
        }
        fun frame(id: String, kind: String = "double", scope: String = binding) =
            mapOf("eventId" to "$nonce-$id", "title" to "System notification", "bindingId" to scope, "chatId" to "synthetic-chat", "priority" to kind)
        try {
            if (scenario == "location") {
                qualifyLocation(result); finish(Activity.RESULT_OK,result); return
            }
            DeviceNotifications.createChannels(context)
            check(manager.getNotificationChannel("helpy.notification.single.v1").sound != null)
            check(manager.getNotificationChannel("helpy.notification.double.v1").sound != null)
            check(manager.getNotificationChannel("helpy.notification.silent.v1").sound == null)
            DeviceNotifications.setBinding(context, binding)
            if (scenario == "deny") {
                check(Build.VERSION.SDK_INT >= 33)
                check(context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                check(!manager.areNotificationsEnabled())
                DeviceNotifications.receive(context, frame("denied"))
                SystemClock.sleep(750); notices(0)
                result.putString("stream","PORT-10 native notification permission denied: no OS notification\n")
                finish(Activity.RESULT_OK,result); return
            }
            if (Build.VERSION.SDK_INT >= 33) check(context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
            check(manager.areNotificationsEnabled())
            DeviceNotifications.foregroundChat = "synthetic-chat"
            DeviceNotifications.receive(context, frame("same")); notices(1)
            check(manager.activeNotifications.single().notification.channelId == "helpy.notification.silent.v1")
            DeviceNotifications.receive(context, frame("same")); notices(1)
            DeviceNotifications.foregroundChat = "other-chat"
            DeviceNotifications.receive(context, frame("different")); notices(2)
            check(manager.activeNotifications.any { it.notification.channelId == "helpy.notification.double.v1" })
            DeviceNotifications.foregroundChat = null
            DeviceNotifications.receive(context, frame("background", "single")); notices(3)
            check(manager.activeNotifications.any { it.notification.channelId == "helpy.notification.single.v1" })
            DeviceNotifications.receive(context, frame("wrong-scope", scope = "a".repeat(64))); notices(3)
            val tap = Intent(DeviceNotifications.tapAction).putExtra("bindingId",binding).putExtra("eventId","$nonce-background")
            check(DeviceNotifications.tap(context,tap) == "$nonce-background")
            DeviceNotifications.setBinding(context,null); notices(0)
            check(DeviceNotifications.tap(context,tap) == null)
            result.putString("stream","D03 native: three channels, matching chat silent, other/background, deduplication, stale binding rejected, tap fenced\n")
            finish(Activity.RESULT_OK,result)
        } catch (error: Throwable) {
            result.putString("stream","D03 native failed: ${error.message}\n")
            finish(Activity.RESULT_CANCELED,result)
        } finally {
            DeviceNotifications.foregroundChat = null
            DeviceNotifications.setBinding(context,null)
        }
    }
}
