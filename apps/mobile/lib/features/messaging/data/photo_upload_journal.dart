import 'dart:convert';
import 'dart:typed_data';

import '../../../core/new_operation_id.dart';
import '../../../core/storage/protected_storage.dart';
import '../domain/conversation_repository.dart';

final class PendingPhotoUpload {
  const PendingPhotoUpload(
    this.id,
    this.operationId,
    this.referenceId,
    this.mime,
    this.bytes,
  );
  final String id, operationId, referenceId, mime;
  final Uint8List? bytes;
}

/// Source chunks remain below the encrypted record bound. The ready manifest is
/// durable before PUT; an incomplete local write never permits network I/O.
final class PhotoUploadJournal {
  const PhotoUploadJournal(this.storage, this.key);
  final ProtectedStorage storage;
  final String key;
  static const chunkBytes = 384 * 1024, maxChunks = 27, maxBytes = 10485760;

  Future<bool> pending() async => await storage.read(key) != null;
  Future<PendingPhotoUpload> start(
    String referenceId,
    SelectedPhoto source,
  ) async {
    final bytes = Uint8List.fromList(source.bytes);
    if (!['image/jpeg', 'image/png', 'image/webp'].contains(source.mime) ||
        bytes.isEmpty ||
        bytes.length > maxBytes) {
      throw const FormatException('Invalid photo');
    }
    if (await pending()) throw const FormatException('Pending photo');
    final record = <String, Object?>{
      'version': 1,
      'id': newOperationId(),
      'operationId': newOperationId(),
      'referenceId': referenceId,
      'mime': source.mime,
      'length': bytes.length,
      'parts': (bytes.length / chunkBytes).ceil(),
      'status': 'writing',
    };
    await storage.write(key, jsonEncode(record));
    for (var index = 0; index < (record['parts']! as int); index++) {
      final end = (index + 1) * chunkBytes;
      await storage.write(
        '$key:$index',
        base64Encode(
          bytes.sublist(
            index * chunkBytes,
            end > bytes.length ? bytes.length : end,
          ),
        ),
      );
    }
    record['status'] = 'ready';
    await storage.write(key, jsonEncode(record));
    return PendingPhotoUpload(
      record['id']! as String,
      record['operationId']! as String,
      referenceId,
      source.mime,
      bytes,
    );
  }

  Future<PendingPhotoUpload> read() async {
    final value = jsonDecode(await storage.read(key) ?? 'null');
    if (value is! Map<String, Object?> ||
        value.length != 8 ||
        value['version'] != 1 ||
        !['id', 'operationId', 'referenceId', 'mime'].every(
          (key) =>
              value[key] is String && (value[key]! as String).trim().isNotEmpty,
        ) ||
        !['image/jpeg', 'image/png', 'image/webp'].contains(value['mime']) ||
        value['length'] is! int ||
        (value['length']! as int) <= 0 ||
        (value['length']! as int) > maxBytes ||
        value['parts'] != ((value['length']! as int) / chunkBytes).ceil() ||
        !['ready', 'confirmed'].contains(value['status'])) {
      throw const FormatException('Invalid upload checkpoint');
    }
    Uint8List? bytes;
    if (value['status'] == 'ready') {
      final length = value['length']! as int;
      bytes = Uint8List(length);
      var offset = 0;
      for (var index = 0; index < (value['parts']! as int); index++) {
        final part = base64Decode(await storage.read('$key:$index') ?? '');
        final expected = length - offset > chunkBytes
            ? chunkBytes
            : length - offset;
        if (part.length != expected) {
          throw const FormatException('Incomplete upload checkpoint');
        }
        bytes.setRange(offset, offset + part.length, part);
        offset += part.length;
      }
    }
    return PendingPhotoUpload(
      value['id']! as String,
      value['operationId']! as String,
      value['referenceId']! as String,
      value['mime']! as String,
      bytes,
    );
  }

  Future<void> confirm() async {
    final value =
        jsonDecode((await storage.read(key))!) as Map<String, Object?>;
    value['status'] = 'confirmed';
    await storage.write(key, jsonEncode(value));
  }

  Future<void> clear() async {
    for (var index = 0; index < maxChunks; index++) {
      await storage.remove('$key:$index');
    }
    await storage.remove(key);
  }
}
