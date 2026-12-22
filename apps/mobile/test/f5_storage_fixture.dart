import 'dart:io';
import 'dart:convert';

import 'package:helpy_mobile/core/storage/protected_storage.dart';

/// Synthetic test persistence only, not evidence of Android Keystore encryption.
class TestProtectedStorage implements ProtectedStorage {
  TestProtectedStorage([this.directory]);
  final Directory? directory;
  final values = <String, String>{};
  Future<void> _tail = Future.value();
  Future<T> _serial<T>(Future<T> Function() action) {
    final next = _tail.then((_) => action());
    _tail = next.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return next;
  }

  bool unavailable = false;
  Future<void> Function(String key, String value)? beforeWrite;
  File file(String key) =>
      File('${directory!.path}/${base64Url.encode(utf8.encode(key))}.json');
  @override
  Future<String?> read(String key) => _serial(() async {
    if (unavailable) throw const ProtectedStorageException();
    return directory == null
        ? values[key]
        : (await file(key).exists() ? await file(key).readAsString() : null);
  });

  @override
  Future<void> write(String key, String value) => _serial(() async {
    if (unavailable) throw const ProtectedStorageException();
    await beforeWrite?.call(key, value);
    if (directory == null) {
      values[key] = value;
    } else {
      await file(key).writeAsString(value, flush: true);
    }
  });

  @override
  Future<void> remove(String key) => _serial(() async {
    if (unavailable) throw const ProtectedStorageException();
    if (directory == null) {
      values.remove(key);
    } else if (await file(key).exists()) {
      await file(key).delete();
    }
  });

  @override
  Future<void> clear() => _serial(() async {
    if (unavailable) throw const ProtectedStorageException();
    values.clear();
    if (directory != null) {
      await for (final item in directory!.list()) {
        await item.delete();
      }
    }
  });
}
