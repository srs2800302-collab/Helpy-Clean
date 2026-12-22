import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/features/messaging/data/api_conversation_repository.dart';
import 'package:helpy_mobile/features/messaging/domain/conversation_repository.dart';
import 'package:helpy_mobile/core/storage/protected_storage.dart';
import 'package:helpy_mobile/features/messaging/presentation/support_cubit.dart';

import 'f5_stand_fixture.dart';
import 'f5_storage_fixture.dart';

class _BoundaryStorage extends TestProtectedStorage {
  _BoundaryStorage(super.directory);
  bool? failAfterWrite;
  wire.CommandEnvelope? interrupted;
  @override
  Future<void> write(String key, String value) async {
    final after = failAfterWrite;
    final record = after == null ? null : jsonDecode(value);
    if (after != null &&
        record is Map<String, Object?> &&
        record['confirmedOperation'] != null) {
      failAfterWrite = null;
      final pending =
          jsonDecode((await super.read(key))!) as Map<String, Object?>;
      interrupted = wire.CommandEnvelope.fromJson(pending['command']);
      if (after) await super.write(key, value);
      throw const ProtectedStorageException();
    }
    await super.write(key, value);
  }
}

class _LateStorage extends TestProtectedStorage {
  _LateStorage(super.directory);
  bool timeoutConfirmation = false;
  @override
  Future<void> write(String key, String value) {
    final writing = super.write(key, value);
    return timeoutConfirmation &&
            key.startsWith('support:') &&
            (jsonDecode(value) as Map<String, Object?>)['confirmedOperation'] !=
                null
        ? writing.timeout(
            const Duration(milliseconds: 10),
            onTimeout: () => throw const ProtectedStorageException(),
          )
        : writing;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('PASS5 RES-02 the real repository reads task photos from the immutable job, not copied chat messages, for both roles', () async {
    final stand = await ControlledStand.open();
    try {
      for (final role in ['client', 'master']) {
        final api = stand.transport(), storage = TestProtectedStorage();
        final session = ApiSessionRepository(api, storage);
        final actual = ApiConversationRepository(api, session, storage);
        try {
          expect(
            (await session.attach(await stand.token(api, role))).isRight(),
            true,
          );
          final before = (await actual.dialogs()).getRight().toNullable()!;
          final dialog = before.firstWhere(
            (value) =>
                value.jobId == 'conversation-job' && value.masterId == 'master',
          );
          await actual.checkpoint(dialog.id, 'Synthetic retained draft');
          final record = (await actual.read(dialog.id))
              .getRight()
              .toNullable()!;
          expect(record.dialog.mode, ConversationMode.temporary);
          expect(record.dialog.canPhoto, false);
          expect(record.jobPhotoIds, isNotEmpty);
          expect(record.jobPhotosDenied, false);
          final job =
              (await api.query(const wire.JobQuery(jobId: 'conversation-job')))
                      .getRight()
                      .toNullable()!
                  as wire.JobQueryView;
          expect(
            record.jobPhotoIds.toSet(),
            job.job.items
                .expand((item) => item.photos.values.expand((ids) => ids))
                .toSet(),
          );
          expect(
            record.messages.expand((message) => message.photoIds),
            isEmpty,
          );
          expect(
            (await actual.photo(record.jobPhotoIds.first)).isRight(),
            true,
          );
          final again = (await actual.read(dialog.id)).getRight().toNullable()!;
          expect(again.draft, 'Synthetic retained draft');
          expect(again.jobPhotoIds, record.jobPhotoIds);
          expect(again.messages.length, record.messages.length);
          expect(
            (await actual.dialogs()).getRight().toNullable()!.map(
              (value) => value.id,
            ),
            before.map((value) => value.id),
          );
        } finally {
          await session.signOut();
          await session.dispose();
          api.close();
        }
      }
    } finally {
      await stand.close();
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
  test('R79 resume parent HTTP denial purges its pending, receipt and upload scope without dropping the session', () async {
    final stand = await ControlledStand.open(),
        proxy = await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
        forwarding = RealHttp().createHttpClient(null);
    String? deniedQuery;
    bool failNextDialogs = false;
    final queryCounts = <String, int>{};
    proxy.listen((request) async {
      final body = await utf8.decoder.bind(request).join();
      final payload = jsonDecode(body) as Map<String, Object?>;
      final queryType = (payload['query'] as Map<String, Object?>?)?['type'];
      if (queryType is String) {
        queryCounts.update(queryType, (count) => count + 1, ifAbsent: () => 1);
      }
      if (queryType == 'dialogs' && failNextDialogs) {
        failNextDialogs = false;
        request.response.statusCode = HttpStatus.serviceUnavailable;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'ok': false,
            'error': {'code': 'RepositoryUnavailable'},
          }),
        );
      } else if (deniedQuery != null && queryType == deniedQuery) {
        request.response.statusCode = HttpStatus.forbidden;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'ok': false,
            'error': {'code': 'Forbidden'},
          }),
        );
      } else {
        final next = await forwarding.postUrl(
          Uri.parse('${stand.origin}${request.uri}'),
        );
        next.headers.contentType = ContentType.json;
        final authorization = request.headers.value(
          HttpHeaders.authorizationHeader,
        );
        if (authorization != null) {
          next.headers.set(HttpHeaders.authorizationHeader, authorization);
        }
        next.write(body);
        final response = await next.close();
        request.response.statusCode = response.statusCode;
        request.response.headers.contentType = ContentType.json;
        await request.response.addStream(response);
      }
      await request.response.close();
    });
    final api = ApiTransport(
          baseUrl: 'http://127.0.0.1:${proxy.port}',
          localTest: true,
          client: RealHttp().createHttpClient(null),
        ),
        storage = TestProtectedStorage();
    final session = ApiSessionRepository(api, storage);
    final actual = ApiConversationRepository(api, session, storage);
    try {
      expect(
        (await session.attach(await stand.token(api, 'master'))).isRight(),
        true,
      );
      final chat = (await actual.dialogs()).getRight().toNullable()!.first;
      final chatSlot = actual.key(chat.id), supportSlot = actual.supportKey();
      for (final slot in [chatSlot, supportSlot]) {
        await storage.write(
          slot,
          slot == supportSlot
              ? actual.encodeSupport(
                  'Protected form',
                  [],
                  null,
                  null,
                  confirmedOperation: 'confirmed',
                )
              : actual.encode(
                  'Protected chat',
                  null,
                  confirmedOperation: 'confirmed',
                ),
        );
        await storage.write('$slot:confirmed', 'legacy-confirmed');
      }
      await actual
          .chatUpload(chat.id)
          .start(chat.id, SelectedPhoto(syntheticImage(), 'image/png'));
      await actual.supportUpload().start(
        'synthetic-set',
        SelectedPhoto(syntheticImage(), 'image/png'),
      );
      // P01 R5: a refresh of an open chat uses one fresh admission list,
      // not a cached list and not a second list read inside the detail path.
      queryCounts.clear();
      final cycle = actual.readCycle(chat.id);
      expect((await cycle.dialogs).isRight(), true);
      final selected = (await cycle.selected!).getRight().toNullable()!;
      expect(selected.dialog.id, chat.id);
      expect(selected.draft, 'Protected chat');
      expect(queryCounts['dialogs'], 1);
      expect(queryCounts['chat_history'], 1);
      queryCounts.clear();
      final listOnly = actual.readCycle(null);
      expect((await listOnly.dialogs).isRight(), true);
      expect(listOnly.selected, isNull);
      expect(queryCounts, {'dialogs': 1});

      // D04: a transient failure of the collection still permits an
      // independently admitted history read, without a cached result.
      failNextDialogs = true;
      queryCounts.clear();
      final recovered = actual.readCycle(chat.id);
      expect(
        (await recovered.dialogs).getLeft().toNullable(),
        ConversationFailure.unavailable,
      );
      expect(
        (await recovered.selected!).getRight().toNullable()?.draft,
        'Protected chat',
      );
      expect(queryCounts['dialogs'], 2);
      expect(queryCounts['chat_history'], 1);

      // A denial of the shared admission read does not authorize detail
      // loading or permit reuse of a previous successful result.
      deniedQuery = 'dialogs';
      queryCounts.clear();
      final denied = actual.readCycle(chat.id);
      expect(
        (await denied.dialogs).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      expect(
        (await denied.selected!).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      expect(queryCounts, {'dialogs': 1});
      expect(await storage.read(chatSlot), isNotNull);

      // Independent authoritative history denial still purges the same
      // protected chat scope, even with a successful shared admission list.
      deniedQuery = 'chat_history';
      queryCounts.clear();
      final historyDenied = actual.readCycle(chat.id);
      expect((await historyDenied.dialogs).isRight(), true);
      expect(
        (await historyDenied.selected!).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      expect(queryCounts['dialogs'], 1);
      expect(queryCounts['chat_history'], 1);
      expect(await storage.read(chatSlot), isNull);
      expect(await storage.read('$chatSlot:confirmed'), isNull);
      expect(await actual.chatUpload(chat.id).pending(), false);
      expect(await actual.supportUpload().pending(), true);
      expect(await storage.read(supportSlot), isNotNull);
      expect(session.current?.userId, 'master');
      deniedQuery = 'support_requests';
      expect(
        (await actual.support()).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      expect(await storage.read(supportSlot), isNull);
      expect(await storage.read('$supportSlot:confirmed'), isNull);
      expect(await actual.supportUpload().pending(), false);
      expect(session.current?.userId, 'master');
      deniedQuery = null;
      expect((await actual.support()).isRight(), true);
      queryCounts.clear();
      expect((await actual.read(chat.id)).isRight(), true);
      expect(queryCounts['dialogs'], 1);
      expect(queryCounts['chat_history'], 1);
    } finally {
      await session.signOut();
      await session.dispose();
      api.close();
      forwarding.close(force: true);
      await proxy.close(force: true);
      await stand.close();
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
  test('R79 resume a timed-out confirmation completes later without a previously observed pending ID or another submit', () async {
    final stand = await ControlledStand.open(),
        directory = await Directory.systemTemp.createTemp(
          'helpy-f5-late-journal-',
        );
    final api = stand.transport(),
        storage = _LateStorage(directory),
        barrier = Completer<void>();
    final session = ApiSessionRepository(api, storage);
    final repository = ApiConversationRepository(api, session, storage),
        cubit = SupportCubit(
          ApiConversationRepository(api, session, storage),
          session,
        );
    try {
      expect(
        (await session.attach(await stand.token(api, 'client'))).isRight(),
        true,
      );
      await cubit.refresh();
      cubit.edit('Original late-confirmed form');
      await pumpEventQueue();
      storage.timeoutConfirmation = true;
      storage.beforeWrite = (key, value) async {
        if (key.startsWith('support:') &&
            (jsonDecode(value) as Map<String, Object?>)['confirmedOperation'] !=
                null) {
          await barrier.future;
        }
      };
      await cubit.apply(SupportAction.submit);
      expect(cubit.state.pending, true);
      expect(cubit.state.desk!.pendingOperation, isNull);
      expect(cubit.state.reason, 'Original late-confirmed form');
      final refreshing = cubit.refresh(background: true);
      barrier.complete();
      await refreshing;
      expect(cubit.state.pending, false);
      expect(cubit.state.form, false);
      expect(cubit.state.reason, isEmpty);
      final confirmed = (await repository.support()).getRight().toNullable()!;
      expect(confirmed.requests.length, 1);
      expect(confirmed.confirmedOperation, isNotNull);
      // A late confirmation must not enable a second voluntary request.
      expect(confirmed.requests.single.status, SupportRequestStatus.pending);
      expect(confirmed.canRequest, false);
      cubit.openForm();
      cubit.edit('Must not become a second draft');
      expect(cubit.state.form, false);
      expect(cubit.state.reason, isEmpty);
      // End the injected storage failure, then use the real withdrawal
      // operation before exercising an independent next draft.
      storage.timeoutConfirmation = false;
      storage.beforeWrite = null;
      await cubit.apply(
        SupportAction.withdraw,
        requestId: confirmed.requests.single.id,
      );
      expect(cubit.state.failure, isNull);
      expect(
        cubit.state.desk!.requests.single.status,
        SupportRequestStatus.withdrawn,
      );
      expect(cubit.state.desk!.canRequest, true);
      cubit.openForm();
      cubit.edit('Independent next form');
      await pumpEventQueue();
      await cubit.refresh(background: true);
      expect(cubit.state.reason, 'Independent next form');
      expect(cubit.state.form, true);
      expect(
        (await repository.support()).getRight().toNullable()!.requests.length,
        1,
      );
      await session.signOut();
      expect(await directory.list().isEmpty, true);
    } finally {
      if (!barrier.isCompleted) barrier.complete();
      await cubit.close();
      await session.dispose();
      api.close();
      await stand.close();
      await directory.delete(recursive: true);
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
  for (final after in [false, true]) {
    test(
      'R79 resume durable receipt and cleared intent share one write (after=$after)',
      () async {
        final stand = await ControlledStand.open(),
            directory = await Directory.systemTemp.createTemp(
              'helpy-f5-journal-boundary-',
            );
        final api = stand.transport(), storage = _BoundaryStorage(directory);
        final session = ApiSessionRepository(api, storage);
        var repository = ApiConversationRepository(api, session, storage);
        try {
          expect(
            (await session.attach(await stand.token(api, 'client'))).isRight(),
            true,
          );
          for (final action in [
            SupportAction.prepareAttachments,
            SupportAction.cancel,
            SupportAction.submit,
            SupportAction.withdraw,
          ]) {
            await repository.checkpointSupport('Independent form');
            final before = (await repository.support())
                .getRight()
                .toNullable()!;
            storage.failAfterWrite = after;
            String? attempted;
            final result = await repository.applySupport(
              action,
              reason: 'Durable request',
              requestId: before.requests.firstOrNull?.id,
              onPrepared: (id) => attempted = id,
            );
            expect(
              result.getLeft().toNullable(),
              ConversationFailure.unknownOutcome,
            );
            expect(storage.interrupted!.operationId, attempted);
            repository = ApiConversationRepository(api, session, storage);
            final recovered = (await repository.support())
                .getRight()
                .toNullable()!;
            expect(recovered.pendingOperation, after ? null : attempted);
            expect(recovered.confirmedOperation, after ? attempted : null);
            final count = recovered.requests.length;
            final completed = after
                ? recovered
                : (await repository.applySupport(SupportAction.retry))
                      .getRight()
                      .toNullable()!;
            expect(completed.confirmedOperation, attempted);
            expect(completed.pendingOperation, isNull);
            expect(completed.requests.length, count);
            if (action == SupportAction.withdraw) {
              expect(
                completed.requests.single.status,
                SupportRequestStatus.withdrawn,
              );
              expect(completed.reason, 'Independent form');
            }
          }
          expect(
            (await session.attach(await stand.token(api, 'master'))).isRight(),
            true,
          );
          for (final action in [
            ConversationAction.send,
            ConversationAction.terminateNegotiation,
            ConversationAction.closeSupport,
          ]) {
            final chat = action == ConversationAction.closeSupport
                ? 'fixture-support'
                : (await repository.dialogs())
                      .getRight()
                      .toNullable()!
                      .firstWhere(
                        (dialog) =>
                            dialog.jobId == 'conversation-job' &&
                            dialog.masterId == 'master',
                      )
                      .id;
            await repository.checkpoint(chat, 'Independent chat draft');
            storage.failAfterWrite = after;
            String? attempted;
            final result = await repository.apply(
              chat,
              action,
              text: 'Durable message',
              onPrepared: (id) => attempted = id,
            );
            expect(
              result.getLeft().toNullable(),
              ConversationFailure.unknownOutcome,
            );
            expect(storage.interrupted!.operationId, attempted);
            repository = ApiConversationRepository(api, session, storage);
            final recovered = (await repository.read(chat))
                .getRight()
                .toNullable()!;
            expect(recovered.pendingOperation, after ? null : attempted);
            expect(recovered.confirmedOperation, after ? attempted : null);
            final count = recovered.messages.length;
            final completed = after
                ? recovered
                : (await repository.apply(
                    chat,
                    ConversationAction.retry,
                  )).getRight().toNullable()!;
            expect(completed.confirmedOperation, attempted);
            expect(completed.messages.length, count);
            expect(completed.pendingOperation, isNull);
            expect(completed.draft, isEmpty);
            if (action != ConversationAction.send) {
              expect(completed.dialog.mode, ConversationMode.closed);
            }
            await repository.checkpoint(chat, 'Unrelated next draft');
            expect(
              (await repository.read(chat))
                  .getRight()
                  .toNullable()!
                  .confirmedOperation,
              isNull,
            );
          }
          final old = repository.key('inaccessible-chat');
          await storage.write(old, repository.encode('Not authorized', null));
          await storage.write('$old:confirmed', 'legacy-confirmation');
          expect(
            (await repository.read('inaccessible-chat')).getLeft().toNullable(),
            ConversationFailure.denied,
          );
          expect(await storage.read(old), isNull);
          expect(await storage.read('$old:confirmed'), isNull);
          await session.signOut();
          expect(await directory.list().isEmpty, true);
        } finally {
          await session.dispose();
          api.close();
          await stand.close();
          await directory.delete(recursive: true);
        }
        expect(stand.errors.toString(), isEmpty);
      },
      timeout: const Timeout(Duration(minutes: 3)),
    );
  }
  test('F5 CHAT-15/17/18/19 native support intent survives a lost response and Backend/client recreation without duplicate requests; each role owns only its own requests', () async {
    final stand = await ControlledStand.open(),
        directory = await Directory.systemTemp.createTemp(
          'helpy-f5-contact-client-',
        );
    ApiTransport api = stand.transport();
    ApiSessionRepository session = ApiSessionRepository(
      api,
      TestProtectedStorage(directory),
    );
    ApiConversationRepository repository = ApiConversationRepository(
      api,
      session,
      TestProtectedStorage(directory),
    );
    try {
      expect(
        (await session.attach(await stand.token(api, 'client'))).isRight(),
        true,
      );
      final empty = (await repository.support()).getRight().toNullable()!;
      expect(empty.requests, isEmpty);
      expect(empty.photoLimit, 5);
      await repository.checkpointSupport('Cancelled unsent reason');
      expect(
        (await repository.support()).getRight().toNullable()!.requests,
        isEmpty,
      );
      expect(
        (await repository.applySupport(SupportAction.cancel)).isRight(),
        true,
      );
      expect(
        (await repository.support()).getRight().toNullable()!.reason,
        isEmpty,
      );
      expect(
        (await repository.applySupport(SupportAction.prepareAttachments))
            .isRight(),
        true,
      );
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      final upload = await repository.attachSupportPhoto(
        SelectedPhoto(syntheticImage(), 'image/png'),
      );
      expect(upload.getLeft().toNullable(), ConversationFailure.unknownOutcome);
      final uploadId = (await repository.supportUpload().read()).id;
      expect(
        (await repository.support()).getRight().toNullable()!.pendingUpload,
        true,
      );
      await session.dispose();
      api.close();
      await stand.restart();
      api = stand.transport();
      session = ApiSessionRepository(api, TestProtectedStorage(directory));
      expect((await session.restore()).isRight(), true);
      repository = ApiConversationRepository(
        api,
        session,
        TestProtectedStorage(directory),
      );
      expect((await repository.supportUpload().read()).id, uploadId);
      final photoReplay = (await repository.attachSupportPhoto(null))
          .getRight()
          .toNullable()!;
      expect(photoReplay.photoIds, [uploadId]);
      expect(photoReplay.pendingUpload, false);
      expect((await repository.photo(uploadId)).isRight(), true);
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      final sent = await repository.applySupport(
        SupportAction.submit,
        reason: 'Original durable support reason',
      );
      expect(sent.getLeft().toNullable(), ConversationFailure.unknownOutcome);
      final original = (await repository.support()).getRight().toNullable()!;
      expect(original.requests.length, 1);
      expect(original.requests.single.photoIds, [uploadId]);
      expect(original.requests.single.chatId, isNull);
      expect(original.pendingOperation, isNotNull);
      final pendingId = original.pendingOperation,
          requestId = original.requests.single.id;
      await session.dispose();
      api.close();
      await stand.restart();
      api = stand.transport();
      session = ApiSessionRepository(api, TestProtectedStorage(directory));
      expect((await session.restore()).isRight(), true);
      repository = ApiConversationRepository(
        api,
        session,
        TestProtectedStorage(directory),
      );
      final restored = (await repository.support()).getRight().toNullable()!;
      expect(restored.pendingOperation, pendingId);
      expect(restored.reason, 'Original durable support reason');
      final replay = (await repository.applySupport(SupportAction.retry))
          .getRight()
          .toNullable()!;
      expect(replay.requests.length, 1);
      expect(replay.requests.single.id, requestId);
      expect(replay.pendingOperation, isNull);
      expect(replay.confirmedOperation, pendingId);
      expect(
        (await repository.support())
            .getRight()
            .toNullable()!
            .confirmedOperation,
        pendingId,
      );
      expect(
        (await repository.dialogs()).getRight().toNullable()!.where(
          (dialog) => dialog.id == requestId,
        ),
        isEmpty,
      );
      final withdrawn = (await repository.applySupport(
        SupportAction.withdraw,
        requestId: requestId,
      )).getRight().toNullable()!;
      expect(withdrawn.requests.single.status, SupportRequestStatus.withdrawn);
      await session.attach(await stand.token(api, 'master'));
      expect(
        (await repository.support()).getRight().toNullable()!.requests,
        isEmpty,
      );
      expect(
        (await repository.applySupport(
          SupportAction.withdraw,
          requestId: requestId,
        )).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      expect(
        (await repository.applySupport(
          SupportAction.submit,
          reason: 'Master support reason',
        )).getLeft().toNullable(),
        ConversationFailure.conflict,
      );
      expect(
        (await repository.apply(
          'fixture-support',
          ConversationAction.closeSupport,
        )).isRight(),
        true,
      );
      expect(
        (await repository.applySupport(
          SupportAction.submit,
          reason: 'Master support reason',
        )).getRight().toNullable()!.requests.single.chatId,
        isNull,
      );
      await session.signOut();
      expect(await directory.list().isEmpty, true);
    } finally {
      await session.dispose();
      api.close();
      await stand.close();
      await directory.delete(recursive: true);
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
  test('F5 CHAT/API real native repositories restore dialogs, retain the original message key across forced Backend restart and enforce chat actions', () async {
    final stand = await ControlledStand.open(),
        clientDirectory = await Directory.systemTemp.createTemp(
          'helpy-f5-message-client-',
        );
    ApiTransport api = stand.transport();
    final storage = TestProtectedStorage(clientDirectory);
    ApiSessionRepository session = ApiSessionRepository(api, storage);
    ApiConversationRepository repository = ApiConversationRepository(
      api,
      session,
      storage,
    );
    try {
      expect(
        (await session.attach(await stand.token(api, 'client'))).isRight(),
        true,
      );
      final dialogs = (await repository.dialogs()).getRight().toNullable()!;
      final temporary = dialogs
          .where((value) => value.jobId == 'conversation-job')
          .toList();
      expect(temporary.length, 2);
      expect(temporary.map((item) => item.masterId).toSet(), {
        'master',
        'master2',
      });
      final chat = temporary.firstWhere((item) => item.masterId == 'master');
      final before = (await repository.read(chat.id)).getRight().toNullable()!;
      expect(before.dialog.canSend, true);
      expect(before.messages.length, 2);
      await storage.write(
        repository.key(chat.id),
        jsonEncode({
          'version': 1,
          'text': 'Legacy protected composer',
          'command': null,
        }),
      );
      expect(
        (await repository.read(chat.id)).getRight().toNullable()!.draft,
        'Legacy protected composer',
      );
      await repository.checkpoint(chat.id, 'Unsent preserved draft');
      expect(
        (jsonDecode((await storage.read(repository.key(chat.id)))!)
            as Map<String, Object?>)['version'],
        3,
      );
      expect(
        (await repository.read(chat.id)).getRight().toNullable()!.draft,
        'Unsent preserved draft',
      );
      final rejected = await repository.apply(
        chat.id,
        ConversationAction.send,
        text: 'Reach me person@example.test',
      );
      expect(rejected.getLeft().toNullable(), ConversationFailure.textRejected);
      expect(
        (await repository.read(chat.id))
            .getRight()
            .toNullable()!
            .messages
            .length,
        before.messages.length,
      );
      final armed = await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => (value! as Map<String, Object?>)['armed'],
      );
      expect(armed.getRight().toNullable(), true);
      final lost = await repository.apply(
        chat.id,
        ConversationAction.send,
        text: 'Original native message',
      );
      expect(lost.getLeft().toNullable(), ConversationFailure.unknownOutcome);
      final checkpoint = jsonDecode(
        (await storage.read(repository.key(chat.id)))!,
      ) as Map<String, Object?>;
      final original = checkpoint['command']! as Map<String, Object?>,
          command = original['command']! as Map<String, Object?>;
      final operationId = original['operationId'], messageId = command['id'];
      expect(command['original'], 'Original native message');
      await session.dispose();
      api.close();
      await stand.restart();
      api = stand.transport();
      session = ApiSessionRepository(
        api,
        TestProtectedStorage(clientDirectory),
      );
      expect((await session.restore()).isRight(), true);
      repository = ApiConversationRepository(
        api,
        session,
        TestProtectedStorage(clientDirectory),
      );
      final restored = (await repository.read(chat.id))
          .getRight()
          .toNullable()!;
      expect(restored.pendingOperation, operationId);
      expect(restored.messages.where((item) => item.id == messageId).length, 1);
      final replayed = await repository.apply(
        chat.id,
        ConversationAction.retry,
      );
      expect(replayed.isRight(), true);
      expect(replayed.getRight().toNullable()!.pendingOperation, isNull);
      expect(
        replayed
            .getRight()
            .toNullable()!
            .messages
            .where((item) => item.id == messageId)
            .length,
        1,
      );
      final message = replayed.getRight().toNullable()!.messages.firstWhere(
        (item) => item.id == messageId,
      );
      expect(
        (await repository.translate(message, 'th')).getRight().toNullable(),
        'th:Original native message',
      );
      expect(
        (await repository.translate(message, 'en')).getRight().toNullable(),
        'Original native message',
      );
      await session.dispose();
      api.close();
      await stand.restart(translationOutage: true);
      api = stand.transport();
      session = ApiSessionRepository(
        api,
        TestProtectedStorage(clientDirectory),
      );
      expect((await session.restore()).isRight(), true);
      repository = ApiConversationRepository(
        api,
        session,
        TestProtectedStorage(clientDirectory),
      );
      expect(
        (await repository.translate(message, 'th')).getRight().toNullable(),
        'th:Original native message',
      );
      expect(
        (await repository.translate(message, 'ru')).getLeft().toNullable(),
        ConversationFailure.unavailable,
      );
      final working = (await repository.dialogs())
          .getRight()
          .toNullable()!
          .firstWhere((item) => item.jobId == 'address-working');
      final uploaded = await api.uploadPhoto(
        'native:photo/0',
        'native:photo:operation',
        wire.PhotoReferenceView(kind: 'chat', id: working.id),
        'image/png',
        syntheticImage(),
      );
      expect(
        uploaded.isRight(),
        true,
        reason:
            '${uploaded.getLeft().toNullable()?.kind} ${uploaded.getLeft().toNullable()?.code} ${uploaded.getLeft().toNullable()?.outcomeUnknown}',
      );
      expect(uploaded.getRight().toNullable()!.businessRef.id, working.id);
      final beforeUpload = (await repository.read(working.id))
          .getRight()
          .toNullable()!
          .messages
          .length;
      await repository.checkpoint(working.id, 'Protected image draft');
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      final uncertainPhoto = await repository.attachPhoto(
        working.id,
        SelectedPhoto(syntheticImage(), 'image/png'),
      );
      expect(
        uncertainPhoto.getLeft().toNullable(),
        ConversationFailure.unknownOutcome,
      );
      final photoId = (await repository.chatUpload(working.id).read()).id;
      expect(
        (await repository.read(working.id))
            .getRight()
            .toNullable()!
            .pendingUpload,
        true,
      );
      await session.dispose();
      api.close();
      await stand.restart(translationOutage: true);
      api = stand.transport();
      session = ApiSessionRepository(
        api,
        TestProtectedStorage(clientDirectory),
      );
      expect((await session.restore()).isRight(), true);
      repository = ApiConversationRepository(
        api,
        session,
        TestProtectedStorage(clientDirectory),
      );
      expect((await repository.chatUpload(working.id).read()).id, photoId);
      final attached = (await repository.attachPhoto(
        working.id,
        null,
      )).getRight().toNullable()!;
      expect(attached.pendingUpload, false);
      expect(attached.draftPhotoIds, [photoId]);
      expect(attached.messages.length, beforeUpload);
      expect(attached.draft, 'Protected image draft');
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      final lostPhotoMessage = await repository.apply(
        working.id,
        ConversationAction.send,
      );
      expect(
        lostPhotoMessage.getLeft().toNullable(),
        ConversationFailure.unknownOutcome,
      );
      final delivered = (await repository.read(working.id))
          .getRight()
          .toNullable()!;
      expect(delivered.pendingOperation, isNotNull);
      expect(delivered.messages.length, beforeUpload + 1);
      final photoMessage = await repository.apply(
        working.id,
        ConversationAction.retry,
      );
      expect(photoMessage.isRight(), true);
      expect(
        photoMessage.getRight().toNullable()!.confirmedOperation,
        delivered.pendingOperation,
      );
      expect(
        (await repository.read(working.id))
            .getRight()
            .toNullable()!
            .confirmedOperation,
        delivered.pendingOperation,
      );
      expect(
        photoMessage.getRight().toNullable()!.messages.length,
        beforeUpload + 1,
      );
      expect(photoMessage.getRight().toNullable()!.draftPhotoIds, isEmpty);
      expect(photoMessage.getRight().toNullable()!.messages.last.photoIds, [
        photoId,
      ]);
      final image = await repository.photo('native:photo/0');
      expect(image.isRight(), true);
      expect(
        String.fromCharCodes(image.getRight().toNullable()!.take(4)),
        'RIFF',
      );
      expect(
        (await repository.apply(
          chat.id,
          ConversationAction.send,
          photoIds: ['native:photo/0'],
        )).getLeft().toNullable(),
        ConversationFailure.invalidPhoto,
      );
      expect(
        (await repository.attachPhoto(
          chat.id,
          SelectedPhoto(syntheticImage(), 'image/png'),
        )).getLeft().toNullable(),
        ConversationFailure.invalidPhoto,
      );
      expect(await repository.chatUpload(chat.id).pending(), false);
      expect(
        (await session.attach(await stand.token(api, 'master'))).isRight(),
        true,
      );
      expect(
        (await repository.read(
          temporary.firstWhere((item) => item.masterId == 'master2').id,
        )).getLeft().toNullable(),
        ConversationFailure.denied,
      );
      final ended = (await repository.apply(
        chat.id,
        ConversationAction.terminateNegotiation,
      )).getRight().toNullable()!;
      expect(ended.dialog.mode, ConversationMode.closed);
      expect(ended.dialog.canSend, false);
      expect(
        (await repository.apply(
          chat.id,
          ConversationAction.send,
          text: 'Not allowed',
        )).getLeft().toNullable(),
        ConversationFailure.closed,
      );
      final support = (await repository.read('fixture-support'))
          .getRight()
          .toNullable()!;
      expect(support.messages.single.fromHelpy, true);
      expect(support.messages.single.mine, false);
      expect(
        (await repository.apply(
          support.dialog.id,
          ConversationAction.send,
          text: 'Support original message',
        )).isRight(),
        true,
      );
      final closed = (await repository.apply(
        support.dialog.id,
        ConversationAction.closeSupport,
      )).getRight().toNullable()!;
      expect(closed.dialog.mode, ConversationMode.closed);
      expect(closed.messages.length, 2);
      await session.signOut();
      expect(await clientDirectory.list().isEmpty, true);
      expect(
        (await repository.dialogs()).getLeft().toNullable(),
        ConversationFailure.denied,
      );
    } finally {
      await session.dispose();
      api.close();
      await stand.close();
      await clientDirectory.delete(recursive: true);
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
}
