import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';

import 'protected_storage.dart';

/// Native calls are serialized even when a caller's deadline has elapsed.
final class AndroidProtectedStorage implements ProtectedStorage {
  AndroidProtectedStorage({MethodChannel? channel})
    : _channel = channel ?? const MethodChannel('org.helpy/protected-storage');
  final MethodChannel _channel;
  Future<void> _tail = Future.value();
  int _queued = 0;
  static const maxBytes = 1024 * 1024;

  Future<T?> _call<T>(String method, [Map<String, Object?>? arguments]) {
    if (_queued >= 64) return Future.error(const ProtectedStorageException());
    _queued++;
    final result = _tail.then((_) async {
      try {
        return await _channel.invokeMethod<T>(method, arguments);
      } catch (_) {
        throw const ProtectedStorageException();
      } finally {
        _queued--;
      }
    });
    _tail = result.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return result.timeout(
      const Duration(seconds: 10),
      onTimeout: () => throw const ProtectedStorageException(),
    );
  }

  @override
  Future<String?> read(String key) async {
    final value = await _call<String>('read', {'key': key});
    if (value != null && utf8.encode(value).length > maxBytes) {
      throw const ProtectedStorageException();
    }
    return value;
  }

  @override
  Future<void> write(String key, String value) async {
    if (utf8.encode(value).length > maxBytes) {
      throw const ProtectedStorageException();
    }
    await _call<void>('write', {'key': key, 'value': value});
  }

  @override
  Future<void> remove(String key) async {
    await _call<void>('remove', {'key': key});
  }

  @override
  Future<void> clear() async {
    await _call<void>('clear');
  }
}
