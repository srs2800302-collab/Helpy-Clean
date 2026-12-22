package org.helpy.helpy_mobile

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class OneShotLocation(private val activity: Activity) : MethodChannel.MethodCallHandler, LocationListener {
    companion object { const val requestCode = 5218 }
    private val manager = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private val handler = Handler(Looper.getMainLooper())
    private var result: MethodChannel.Result? = null
    private val timeout = Runnable { finish(null) }
    override fun onMethodCall(call: MethodCall, reply: MethodChannel.Result) {
        if (call.method != "current") { reply.notImplemented(); return }
        if (result != null) { reply.error("unavailable", "Location request pending", null); return }
        result = reply
        if (activity.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION), requestCode)
        } else locate()
    }
    fun permissionResult(granted: Boolean) { if (granted) locate() else finish(null) }
    @Suppress("DEPRECATION")
    private fun locate() {
        try {
            if (!manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) { finish(null); return }
            manager.requestSingleUpdate(LocationManager.NETWORK_PROVIDER, this, Looper.getMainLooper())
            handler.postDelayed(timeout, 10000)
        } catch (_: Exception) { finish(null) }
    }
    private fun finish(location: Location?) {
        handler.removeCallbacks(timeout)
        try { manager.removeUpdates(this) } catch (_: Exception) { }
        val reply = result; result = null
        if (location == null) reply?.error("unavailable", "Location unavailable", null)
        else reply?.success(mapOf("latitude" to location.latitude, "longitude" to location.longitude))
    }
    override fun onLocationChanged(location: Location) = finish(location)
    override fun onProviderDisabled(provider: String) = finish(null)
    override fun onProviderEnabled(provider: String) { }
    @Deprecated("Legacy API 28 callback")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) { }
    fun detach() = finish(null)
}
