import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/storage/protected_storage.dart';
import 'package:helpy_mobile/features/messaging/data/android_photo_picker.dart';
import 'package:helpy_mobile/features/messaging/data/photo_upload_journal.dart';
import 'package:helpy_mobile/features/messaging/domain/conversation_repository.dart';

import 'f5_storage_fixture.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('F5 CHAT-18 upload journal durably detaches the original source and bounds each protected record before any PUT', () async {
    final storage = TestProtectedStorage(),
        journal = PhotoUploadJournal(storage, 'synthetic-upload'),
        bytes = Uint8List(PhotoUploadJournal.maxBytes);
    bytes[0] = 1;
    bytes[bytes.length - 1] = 2;
    final started = journal.start(
      'confirmed-set',
      SelectedPhoto(bytes, 'image/png'),
    );
    bytes[0] = 99;
    final upload = await started, restored = await journal.read();
    expect(upload.id, restored.id);
    expect(upload.operationId, restored.operationId);
    expect(restored.bytes!.first, 1);
    expect(restored.bytes!.last, 2);
    expect(
      storage.values.values.every((value) => value.length < 1024 * 1024),
      true,
    );
    await expectLater(
      journal.start('another-set', SelectedPhoto(Uint8List(1), 'image/png')),
      throwsFormatException,
    );
    storage.values.remove('synthetic-upload:1');
    await expectLater(journal.read(), throwsFormatException);
    await journal.confirm();
    expect((await journal.read()).bytes, isNull);
    await journal.clear();
    expect(storage.values, isEmpty);
  });
  test('F5 CHAT-18 incomplete source persistence cannot be read as a ready upload and remains explicitly cancellable', () async {
    final storage = TestProtectedStorage(),
        journal = PhotoUploadJournal(storage, 'incomplete');
    storage.beforeWrite = (key, _) async {
      if (key == 'incomplete:1') throw const ProtectedStorageException();
    };
    await expectLater(
      journal.start(
        'set',
        SelectedPhoto(
          Uint8List(PhotoUploadJournal.chunkBytes + 1),
          'image/png',
        ),
      ),
      throwsA(isA<ProtectedStorageException>()),
    );
    expect(await journal.pending(), true);
    await expectLater(journal.read(), throwsFormatException);
    storage.beforeWrite = null;
    await journal.clear();
    expect(await journal.pending(), false);
  });
  test(
    'UI-05 Android picker cancellation, single chat photo and platform errors',
    () async {
      const channel = MethodChannel('org.helpy/photo-picker'),
          picker = AndroidPhotoPicker(channel: channel);
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <String>[];
      Object? selection;
      Object? payload;
      String? error;
      messenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call.method);
        if (call.method == 'select') {
          expect(call.arguments, 1);
          if (error != null) throw PlatformException(code: error);
          return selection;
        }
        expect(call.arguments, 'selection');
        if (call.method == 'read') return payload;
        expect(call.method, 'release');
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      expect((await picker.pick()).getRight().toNullable(), isNull);
      expect(calls, ['select']);
      calls.clear();
      selection = {'id': 'selection', 'count': 1};
      payload = {
        'bytes': Uint8List.fromList([1, 2]),
        'mime': 'image/png',
      };
      expect((await picker.pick()).getRight().toNullable()!.mime, 'image/png');
      expect(calls, ['select', 'read', 'release']);
      calls.clear();
      payload = {'bytes': Uint8List(1), 'mime': 'text/plain'};
      expect(
        (await picker.pick()).getLeft().toNullable(),
        ConversationFailure.invalidPhoto,
      );
      expect(calls, ['select', 'read', 'release']);
      error = 'denied';
      expect(
        (await picker.pick()).getLeft().toNullable(),
        ConversationFailure.unavailable,
      );
      error = 'PhotoPickerInvalidPhoto';
      expect(
        (await picker.pick()).getLeft().toNullable(),
        ConversationFailure.invalidPhoto,
      );
    },
  );

  test('UI-05 multi-selection reads bounded photos sequentially and releases the selection', () async {
    const channel = MethodChannel('org.helpy/photo-picker'),
        picker = AndroidPhotoPicker(channel: channel);
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <String>[];
    var reads = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'select') {
        expect(call.arguments, 3);
        return {'id': 'batch', 'count': 2};
      }
      expect(call.arguments, 'batch');
      if (call.method == 'read') {
        reads++;
        return {
          'bytes': Uint8List.fromList([reads]),
          'mime': 'image/webp',
        };
      }
      expect(call.method, 'release');
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final received = <int>[];
    await for (final item in picker.pickMany(3)) {
      final photo = item.getRight().toNullable()!;
      received.add(photo.bytes.single);
    }
    expect(received, [1, 2]);
    expect(calls, ['select', 'read', 'read', 'release']);
    calls.clear();
    await for (final item in picker.pickMany(3)) {
      expect(item.isRight(), true);
      break;
    }
    expect(calls, ['select', 'read', 'release']);
  });

  test('UI-05 invalid selection count never reads any photo and releases selection', () async {
    const channel = MethodChannel('org.helpy/photo-picker'),
        picker = AndroidPhotoPicker(channel: channel);
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'select') return {'id': 'batch', 'count': 3};
      expect(call.method, 'release');
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final items = await picker.pickMany(2).toList();
    expect(
      items.single.getLeft().toNullable(),
      ConversationFailure.invalidPhoto,
    );
    expect(calls, ['select', 'release']);
    calls.clear();
    expect(
      (await picker.pickMany(0).toList()).single.getLeft().toNullable(),
      ConversationFailure.invalidPhoto,
    );
    expect(calls, isEmpty);
  });

  test(
    'UI-05 Android boundary enforces per-photo bytes and MIME after selection',
    () async {
      const channel = MethodChannel('org.helpy/photo-picker'),
          picker = AndroidPhotoPicker(channel: channel);
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <String>[];
      Object? payload;
      messenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call.method);
        if (call.method == 'select') return {'id': 'batch', 'count': 2};
        if (call.method == 'read') return payload;
        expect(call.method, 'release');
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      for (final invalid in [
        {'bytes': Uint8List(0), 'mime': 'image/png'},
        {'bytes': Uint8List(10485761), 'mime': 'image/jpeg'},
        {'bytes': Uint8List(1), 'mime': 'image/gif'},
      ]) {
        payload = invalid;
        calls.clear();
        final items = await picker.pickMany(2).toList();
        expect(
          items.single.getLeft().toNullable(),
          ConversationFailure.invalidPhoto,
        );
        expect(calls, ['select', 'read', 'release']);
      }
      payload = {'bytes': Uint8List(10485760), 'mime': 'image/jpeg'};
      calls.clear();
      await for (final item in picker.pickMany(2)) {
        expect(item.getRight().toNullable()!.bytes.length, 10485760);
        break;
      }
      expect(calls, ['select', 'read', 'release']);
    },
  );
}
