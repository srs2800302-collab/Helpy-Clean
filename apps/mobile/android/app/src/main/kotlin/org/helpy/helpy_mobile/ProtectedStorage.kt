package org.helpy.helpy_mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Only encrypted, bounded records live here; no Android backup or UI preferences. */
class ProtectedStorage(context: Context) : MethodChannel.MethodCallHandler {
    private val directory = File(context.noBackupFilesDir, "helpy-protected-v1")
    private companion object {
        // All engines in this application process share the same atomic-write order.
        val executor = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(64))
    }
    private val alias = "helpy.protected.v1"
    private val maxBytes = 1024 * 1024
    private val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        try {
        executor.execute {
            try {
                val value: Any? = when (call.method) {
                    "clear" -> {
                        // Key destruction also makes any interrupted/backup record unreadable.
                        if (keys.containsAlias(alias)) keys.deleteEntry(alias)
                        check(!directory.exists() || directory.deleteRecursively())
                        null
                    }
                    "read", "write", "remove" -> {
                        val key = requireNotNull(call.argument<String>("key"))
                        require(key.isNotEmpty() && key.toByteArray(Charsets.UTF_8).size <= 2048)
                        val name = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
                            .joinToString("") { "%02x".format(it.toInt() and 255) }
                        val file = AtomicFile(File(directory, name))
                        when (call.method) {
                            "read" -> read(file, key)
                            "write" -> {
                                val text = requireNotNull(call.argument<String>("value")).toByteArray(Charsets.UTF_8)
                                require(text.size <= maxBytes)
                                check(directory.isDirectory || directory.mkdirs())
                                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                                cipher.init(Cipher.ENCRYPT_MODE, secret(true))
                                check(cipher.iv.size == 12)
                                cipher.updateAAD(key.toByteArray(Charsets.UTF_8))
                                val bytes = byteArrayOf(1) + cipher.iv + cipher.doFinal(text)
                                val stream = file.startWrite()
                                try {
                                    stream.write(bytes)
                                    stream.fd.sync()
                                    file.finishWrite(stream)
                                    check(file.baseFile.length() == bytes.size.toLong())
                                    check(file.baseFile.readBytes().contentEquals(bytes))
                                } catch (failure: Exception) {
                                    file.failWrite(stream)
                                    throw failure
                                }
                                null
                            }
                            else -> {
                                file.delete()
                                check(!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists())
                                null
                            }
                        }
                    }
                    else -> throw IllegalArgumentException()
                }
                result.success(value)
            } catch (_: Exception) {
                // Never expose OS errors, paths, key names, ciphertext or private values.
                result.error("ProtectedStorageUnavailable", "ProtectedStorageUnavailable", null)
            }
        }
        } catch (_: RejectedExecutionException) {
            result.error("ProtectedStorageUnavailable", "ProtectedStorageUnavailable", null)
        }
    }

    private fun secret(create: Boolean): SecretKey {
        val existing = keys.getKey(alias, null)
        if (existing != null) return existing as SecretKey
        check(create)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).build())
        }.generateKey()
    }

    private fun read(file: AtomicFile, key: String): String? {
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return null
        val bytes = file.openRead().use { input ->
            val output = ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                require(output.size() + count <= maxBytes + 29)
                output.write(chunk, 0, count)
            }
            output.toByteArray()
        }
        require(bytes.size in 29..maxBytes + 29 && bytes[0] == 1.toByte())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret(false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD(key.toByteArray(Charsets.UTF_8))
        val plain = cipher.doFinal(bytes.copyOfRange(13, bytes.size))
        return Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(plain)).toString()
    }

}
