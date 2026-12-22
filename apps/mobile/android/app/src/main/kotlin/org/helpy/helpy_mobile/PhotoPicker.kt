package org.helpy.helpy_mobile

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Transient, user-selected URIs only. Read one bounded source at a time. */
class PhotoPicker(private val activity: Activity) : MethodChannel.MethodCallHandler {
    companion object {
        const val requestCode = 43071
        private const val maxBytes = 10485760
        private const val unavailable = "PhotoPickerUnavailable"
        private const val invalidPhoto = "PhotoPickerInvalidPhoto"
        private val acceptedMime = setOf("image/jpeg", "image/png", "image/webp")
        private val executor = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(1))
    }

    private class Selection(val id: String, val uris: List<Uri>) {
        var next = 0
    }

    private var pending: MethodChannel.Result? = null
    private var selectingLimit: Int? = null
    private var selection: Selection? = null

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "select" -> select(call.arguments, result)
            "read" -> read(call.arguments, result)
            "release" -> release(call.arguments, result)
            else -> result.notImplemented()
        }
    }

    private fun integer(value: Any?): Long? = when (value) {
        is Int -> value.toLong()
        is Long -> value
        else -> null
    }

    private fun fail(result: MethodChannel.Result, code: String) {
        result.error(code, code, null)
    }

    private fun select(argument: Any?, result: MethodChannel.Result) {
        if (pending != null || selection != null) {
            fail(result, unavailable)
            return
        }
        val requested = integer(argument)
        if (requested == null || requested <= 0) {
            fail(result, invalidPhoto)
            return
        }
        try {
            val limit: Int
            val intent: Intent
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                limit = minOf(requested, MediaStore.getPickImagesMaxLimit().toLong()).toInt()
                require(limit > 0)
                intent = Intent(MediaStore.ACTION_PICK_IMAGES).apply {
                    type = "image/*"
                    if (limit > 1) putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, limit)
                }
            } else {
                limit = minOf(requested, Int.MAX_VALUE.toLong()).toInt()
                intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, acceptedMime.toTypedArray())
                    if (limit > 1) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
            }
            selectingLimit = limit
            pending = result
            activity.startActivityForResult(intent, requestCode)
        } catch (_: Exception) {
            selectingLimit = null
            pending = null
            fail(result, unavailable)
        }
    }

    fun onResult(resultCode: Int, intent: Intent?) {
        val limit = selectingLimit ?: return
        val result = pending ?: return
        selectingLimit = null
        pending = null
        if (resultCode != Activity.RESULT_OK) {
            result.success(null)
            return
        }
        val uris = linkedSetOf<Uri>()
        try {
            intent?.data?.let { uris.add(it) }
            intent?.clipData?.let { clip ->
                require(clip.itemCount <= limit)
                for (i in 0 until clip.itemCount) {
                    uris.add(requireNotNull(clip.getItemAt(i).uri))
                }
            }
            require(uris.isNotEmpty() && uris.size <= limit)
            require(uris.all { it.scheme == ContentResolver.SCHEME_CONTENT })
        } catch (_: Exception) {
            fail(result, invalidPhoto)
            return
        }
        val chosen = Selection(UUID.randomUUID().toString(), uris.toList())
        selection = chosen
        result.success(mapOf("id" to chosen.id, "count" to chosen.uris.size))
    }

    private fun read(argument: Any?, result: MethodChannel.Result) {
        val chosen = selection
        if (pending != null || chosen == null || argument != chosen.id || chosen.next >= chosen.uris.size) {
            fail(result, unavailable)
            return
        }
        val uri = chosen.uris[chosen.next]
        pending = result
        try {
            executor.execute {
                try {
                    val mime = activity.contentResolver.getType(uri)
                    require(mime in acceptedMime)
                    val bytes = requireNotNull(activity.contentResolver.openInputStream(uri)).use { input ->
                        val output = ByteArrayOutputStream()
                        val chunk = ByteArray(8192)
                        while (true) {
                            val count = input.read(chunk)
                            if (count < 0) break
                            require(output.size() + count <= maxBytes)
                            output.write(chunk, 0, count)
                        }
                        output.toByteArray()
                    }
                    require(bytes.isNotEmpty())
                    activity.runOnUiThread {
                        if (pending === result && selection === chosen) {
                            chosen.next++
                            pending = null
                            result.success(mapOf("bytes" to bytes, "mime" to mime))
                        }
                    }
                } catch (_: IllegalArgumentException) {
                    finishReadFailure(result, chosen, invalidPhoto)
                } catch (_: Exception) {
                    finishReadFailure(result, chosen, unavailable)
                }
            }
        } catch (_: Exception) {
            pending = null
            fail(result, unavailable)
        }
    }

    private fun finishReadFailure(result: MethodChannel.Result, chosen: Selection, code: String) {
        activity.runOnUiThread {
            if (pending === result && selection === chosen) {
                pending = null
                fail(result, code)
            }
        }
    }

    private fun release(argument: Any?, result: MethodChannel.Result) {
        val chosen = selection
        if (pending != null || chosen == null || argument != chosen.id) {
            fail(result, unavailable)
            return
        }
        selection = null
        result.success(null)
    }

    fun detach() {
        val result = pending
        pending = null
        selectingLimit = null
        selection = null
        if (result != null) fail(result, unavailable)
    }
}
