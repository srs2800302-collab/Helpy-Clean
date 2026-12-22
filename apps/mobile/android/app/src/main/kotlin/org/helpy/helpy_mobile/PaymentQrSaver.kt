package org.helpy.helpy_mobile

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class PaymentQrSaver(private val activity: Activity) : MethodChannel.MethodCallHandler {
    companion object { const val requestCode = 7354 }
    private var bytes: ByteArray? = null
    private var pending: MethodChannel.Result? = null
    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (call.method != "save") { result.notImplemented(); return }
        val source = call.arguments as? ByteArray
        if (pending != null || source == null || source.size !in 57..196608 ||
            !source.copyOfRange(0, 8).contentEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))) {
            result.error("InvalidQr", "Unable to save QR", null); return
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(source, 0, source.size, bounds)
        if (bounds.outWidth !in 1..1024 || bounds.outHeight != bounds.outWidth || bounds.outMimeType != "image/png") {
            result.error("InvalidQr", "Unable to save QR", null); return
        }
        val bitmap = BitmapFactory.decodeByteArray(source, 0, source.size)
        if (bitmap == null) { result.error("InvalidQr", "Unable to save QR", null); return }
        bitmap.recycle()
        pending = result; bytes = source
        try {
            activity.startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE); type = "image/png"
                putExtra(Intent.EXTRA_TITLE, "HELPY-payment-qr.png")
            }, requestCode)
        } catch (_: Exception) { detach() }
    }
    fun onResult(resultCode: Int, data: Intent?) {
        val result = pending ?: return
        val source = bytes
        pending = null; bytes = null
        if (resultCode != Activity.RESULT_OK || data?.data == null || source == null) { result.success(false); return }
        try {
            val output = activity.contentResolver.openOutputStream(data.data!!, "w")
            if (output == null) result.success(false)
            else { output.use { it.write(source) }; result.success(true) }
        } catch (_: Exception) { result.error("SaveUnavailable", "Unable to save QR", null) }
    }
    fun detach() { pending?.error("SaveUnavailable", "Unable to save QR", null); pending = null; bytes = null }
}
