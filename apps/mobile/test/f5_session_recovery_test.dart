import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/storage/android_protected_storage.dart';
import 'package:helpy_mobile/core/storage/protected_storage.dart';

import 'f5_storage_fixture.dart';

class _RealHttp extends HttpOverrides {}

class _Authority {
  String userId = 'synthetic-user', role = 'client';
  bool denied = false;
  bool unavailable = false;
  int calls = 0;
  Completer<void>? release, started;
  Future<void> handle(HttpRequest request) async {
    await request.drain<void>();
    calls++;
    expect(
      request.headers.value(HttpHeaders.authorizationHeader),
      'Bearer synthetic-session',
    );
    started?.complete();
    await release?.future;
    request.response.headers.contentType = ContentType.json;
    request.response.statusCode = denied
        ? 401
        : unavailable
        ? 503
        : 200;
    request.response.write(
      jsonEncode(
        denied || unavailable
            ? {
                'ok': false,
                'error': {
                  'code': denied ? 'Unauthorized' : 'InfrastructureUnavailable',
                },
              }
            : {
                'ok': true,
                'value': wire.SessionQueryView(
                  userId: userId,
                  role: role,
                  displayName: 'Synthetic display',
                  capabilities: const wire.SessionCapabilities(
                    catalog: false,
                    support: false,
                    policy: false,
                    settingsAdmitted: false,
                    audit: false,
                  ),
                ).toJson(),
              },
      ),
    );
    await request.response.close();
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  Future<({ApiTransport api, _Authority authority})> fixture() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
        authority = _Authority();
    server.listen(authority.handle);
    final api = ApiTransport(
      baseUrl: 'http://127.0.0.1:${server.port}',
      localTest: true,
      client: _RealHttp().createHttpClient(null),
    );
    addTearDown(() async {
      api.close();
      await server.close(force: true);
    });
    return (api: api, authority: authority);
  }

  test('F5 API-05 restored identity remains absent until the server revalidates it; revoked access clears all records', () async {
    final (:api, :authority) = await fixture();
    final storage = TestProtectedStorage();
    var session = ApiSessionRepository(api, storage);
    expect((await session.attach('synthetic-session')).isRight(), true);
    storage.values['address:synthetic'] = 'SYNTHETIC PRIVATE ADDRESS';
    await session.dispose();
    session = ApiSessionRepository(api, storage);
    authority.started = Completer();
    authority.release = Completer();
    final restoring = session.restore();
    await authority.started!.future;
    expect(session.current, isNull);
    authority.release!.complete();
    expect((await restoring).getRight().toNullable()!.role, UserRole.client);
    expect(storage.values['address:synthetic'], isNotNull);
    authority.started = null;
    authority.release = null;
    authority.denied = true;
    expect(
      (await session.restore()).getLeft().toNullable(),
      SessionFailure.denied,
    );
    expect(session.current, isNull);
    // Read is ordered after the 401 observer's asynchronous clear.
    expect(await storage.read('session'), isNull);
    expect(storage.values, isEmpty);
    await session.dispose();
  });

  test('F5 R60 D11 repeated live revalidation preserves epoch and private checkpoints; transient failure is not sign-out', () async {
    final (:api, :authority) = await fixture();
    final storage = TestProtectedStorage();
    final active = ApiSessionRepository(api, storage);
    expect((await active.attach('synthetic-session')).isRight(), true);
    storage.values['draft'] = 'PRIVATE CHECKPOINT';
    final epoch = active.epoch, changes = <CurrentIdentity?>[];
    final subscription = active.changes.listen(changes.add);
    for (var i = 0; i < 4; i++) {
      expect((await active.refresh()).isRight(), true);
    }
    authority.unavailable = true;
    expect((await active.refresh()).isLeft(), true);
    expect(active.current?.userId, authority.userId);
    expect(active.epoch, epoch);
    expect(storage.values['draft'], 'PRIVATE CHECKPOINT');
    expect(changes, isNot(contains(null)));
    authority.unavailable = false;
    expect((await active.refresh()).isRight(), true);
    authority.denied = true;
    await active.refresh();
    expect(active.current, isNull);
    expect(storage.values, isEmpty);
    await subscription.cancel();
    await active.dispose();
  });

  test('F5 API-05 confirmed server role changes remove the old workspace without granting client-selected roles', () async {
    final (:api, :authority) = await fixture();
    final storage = TestProtectedStorage();
    final session = ApiSessionRepository(api, storage);
    expect((await session.attach('synthetic-session')).isRight(), true);
    final epoch = session.epoch;
    storage.values['address:synthetic'] = 'OLD PRIVATE ADDRESS';
    authority.role = 'master';
    expect(
      (await session.refresh()).getRight().toNullable()!.role,
      UserRole.master,
    );
    expect(session.epoch, greaterThan(epoch));
    expect(storage.values.keys, ['session']);
    expect((jsonDecode(storage.values['session']!) as Map)['role'], 'master');
    await session.dispose();
  });

  test('F5 API-09 stored sessions are origin-bound and malformed storage never supplies authority', () async {
    final (:api, :authority) = await fixture();
    final storage = TestProtectedStorage();
    final session = ApiSessionRepository(api, storage);
    for (final stored in [
      'not-json',
      jsonEncode({
        'version': 1,
        'origin': 'https://other.test',
        'token': 'synthetic-session',
        'userId': 'synthetic-user',
        'role': 'client',
      }),
    ]) {
      storage.values['session'] = stored;
      expect(
        (await session.restore()).getLeft().toNullable(),
        SessionFailure.invalid,
      );
      expect(session.current, isNull);
      expect(authority.calls, 0);
    }
    storage.unavailable = true;
    expect(
      (await session.restore()).getLeft().toNullable(),
      SessionFailure.storage,
    );
    expect(authority.calls, 0);
    await session.dispose();
  });

  test('F5 API-05 sign-out during durable credential storage cannot publish or resurrect the former identity', () async {
    final (:api, :authority) = await fixture();
    final storage = TestProtectedStorage();
    final session = ApiSessionRepository(api, storage);
    final writing = Completer<void>(), release = Completer<void>();
    storage.beforeWrite = (_, _) async {
      writing.complete();
      await release.future;
    };
    final attaching = session.attach('synthetic-session');
    await writing.future;
    final closing = session.signOut();
    expect(session.current, isNull);
    release.complete();
    expect((await attaching).getLeft().toNullable(), SessionFailure.denied);
    expect((await closing).isRight(), true);
    expect(storage.values, isEmpty);
    expect(authority.calls, 1);
    await session.dispose();
  });

  test('F5 protected-storage bridge serializes write/clear, bounds data and maps native errors without private details', () async {
    const channel = MethodChannel('helpy-test-protected-storage');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final events = <String>[];
    final writing = Completer<void>(), release = Completer<void>();
    messenger.setMockMethodCallHandler(channel, (call) async {
      events.add(call.method);
      if (call.method == 'write') {
        writing.complete();
        await release.future;
      }
      if (call.method == 'read') {
        throw PlatformException(
          code: 'private path or exception',
          message: 'SYNTHETIC SECRET',
        );
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final storage = AndroidProtectedStorage(channel: channel);
    final saving = storage.write('session', 'synthetic-session');
    await writing.future;
    final clearing = storage.clear();
    await pumpEventQueue();
    expect(events, ['write']);
    release.complete();
    await saving;
    await clearing;
    expect(events, ['write', 'clear']);
    await expectLater(
      storage.read('session'),
      throwsA(isA<ProtectedStorageException>()),
    );
    await expectLater(
      storage.write('session', 'x' * (AndroidProtectedStorage.maxBytes + 1)),
      throwsA(isA<ProtectedStorageException>()),
    );
    expect(events, ['write', 'clear', 'read']);
  });
}
