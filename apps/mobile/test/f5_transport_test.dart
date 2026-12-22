import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_api.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';

class _RealHttp extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Future<({HttpServer server, ApiTransport api})> fixture({
    int limit = 512,
    String Function()? interfaceLanguage,
  }) async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final api = ApiTransport(
      baseUrl: 'http://127.0.0.1:${server.port}',
      localTest: true,
      maxResponseBytes: limit,
      client: _RealHttp().createHttpClient(null),
      interfaceLanguage: interfaceLanguage,
    );
    addTearDown(() async {
      api.close();
      await server.close(force: true);
    });
    return (server: server, api: api);
  }

  test('F5 TR-01 common native transport sends only the current valid interface locale without changing the session', () async {
    var locale = 'ru';
    final (:server, :api) = await fixture(interfaceLanguage: () => locale);
    final observed = <String?>[];
    server.listen((request) async {
      observed.add(request.headers.value('x-helpy-interface-locale'));
      await request.drain<void>();
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode({'ok': true, 'value': true}));
      await request.response.close();
    });
    for (final next in ['ru', 'th', 'invalid']) {
      locale = next;
      expect(
        (await api.post(
          '/api/v1/queries',
          {},
          (value) => value == true,
        )).isRight(),
        true,
      );
    }
    expect(observed, ['ru', 'th', null]);
  });

  test('R6 RES-03 explicit reselection advances the source revision, ordinary requests and session changes do not replay a new choice', () async {
    final (:server, :api) = await fixture(
      interfaceLanguage: () => 'ru',
      limit: 2048,
    );
    final revisions = <int>[];
    final sources = <String?>[];
    server.listen((request) async {
      revisions.add(
        int.parse(request.headers.value('x-helpy-interface-revision')!),
      );
      sources.add(request.headers.value('x-helpy-interface-source'));
      await request.drain<void>();
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'ok': true,
          'value': {
            'type': 'session',
            'userId': 'client',
            'role': 'client',
            'displayName': 'Synthetic client',
            'capabilities': {
              'catalog': false,
              'support': false,
              'policy': false,
              'settingsAdmitted': false,
              'audit': false,
            },
          },
        }),
      );
      await request.response.close();
    });
    api.openSession('first-session');
    expect((await api.query(const wire.SessionQuery())).isRight(), true);
    expect((await api.synchronizeInterfaceLanguage()).isRight(), true);
    expect((await api.query(const wire.SessionQuery())).isRight(), true);
    expect((await api.synchronizeInterfaceLanguage()).isRight(), true);
    api.openSession('second-session');
    expect((await api.query(const wire.SessionQuery())).isRight(), true);
    expect(revisions, [1, 2, 2, 3, 3]);
    expect(sources.toSet().length, 1);
  });

  test(
    'F5 API-02 Mobile bounds declared and chunked UTF-8 bytes before decoding',
    () async {
      for (final declared in [false, true]) {
        final (:server, :api) = await fixture(limit: 64);
        server.listen((request) async {
          await request.drain<void>();
          if (declared) request.response.contentLength = 65;
          request.response.add(List.filled(65, 32));
          await request.response.close();
        });
        final result = await api.query(const wire.PublicJobsQuery());
        expect(
          result.getLeft().toNullable()!.kind,
          TransportFailureKind.invalid,
        );
      }
    },
  );

  test('R79 RE34 resource Forbidden never invalidates the session; a confirmed Unauthorized does', () async {
    final (:server, :api) = await fixture();
    final tokens = <String?>[];
    var revoked = 0, calls = 0;
    api.observeUnauthorized(() => revoked++);
    api.openSession('current-session');
    server.listen((request) async {
      tokens.add(request.headers.value(HttpHeaders.authorizationHeader));
      await request.drain<void>();
      final code = calls++ == 0 ? 'Forbidden' : 'Unauthorized';
      request.response.statusCode = code == 'Forbidden' ? 403 : 401;
      request.response.write(
        jsonEncode({
          'ok': false,
          'error': {'code': code},
        }),
      );
      await request.response.close();
    });
    final denied = await api.query(const wire.SessionQuery());
    expect(denied.getLeft().toNullable()!.code, wire.ApiErrorCode.Forbidden);
    expect(revoked, 0);
    await api.query(const wire.SessionQuery());
    expect(tokens, ['Bearer current-session', 'Bearer current-session']);
    expect(revoked, 1);
  });

  test('F5 API-05 Mobile discards an old session response and never sends its token to the next request', () async {
    final (:server, :api) = await fixture();
    final started = Completer<void>(), release = Completer<void>();
    final tokens = <String?>[];
    var calls = 0;
    server.listen((request) async {
      await request.drain<void>();
      tokens.add(request.headers.value(HttpHeaders.authorizationHeader));
      if (calls++ == 0) {
        started.complete();
        await release.future;
      }
      request.response.write(
        jsonEncode({
          'ok': true,
          'value': {'type': 'public_jobs', 'jobs': <Object?>[]},
        }),
      );
      await request.response.close();
    });
    api.openSession('old');
    final pending = api.query(const wire.PublicJobsQuery());
    await started.future;
    api.openSession('new');
    expect(
      (await pending).getLeft().toNullable()!.kind,
      TransportFailureKind.denied,
    );
    release.complete();
    expect((await api.query(const wire.PublicJobsQuery())).isRight(), true);
    expect(tokens, ['Bearer old', 'Bearer new']);
  });

  test(
    'F5 API-09 Mobile never follows a redirect with a bearer token',
    () async {
      final (:server, :api) = await fixture();
      final destination = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        0,
      );
      addTearDown(() => destination.close(force: true));
      var forwarded = false;
      destination.listen((request) async {
        forwarded = true;
        await request.response.close();
      });
      server.listen((request) async {
        await request.drain<void>();
        request.response.statusCode = HttpStatus.temporaryRedirect;
        request.response.headers.set(
          HttpHeaders.locationHeader,
          'http://127.0.0.1:${destination.port}/api/v1/queries',
        );
        await request.response.close();
      });
      api.openSession('private');
      expect(
        (await api.query(const wire.PublicJobsQuery()))
            .getLeft()
            .toNullable()!
            .kind,
        TransportFailureKind.invalid,
      );
      expect(forwarded, false);
    },
  );

  test('F5 API-03 Mobile preserves the operation ID after a committed response is lost', () async {
    final (:server, :api) = await fixture();
    final seen = <String>[];
    final effects = <String>{};
    server.listen((request) async {
      final body = jsonDecode(
        await utf8.decoder.bind(request).join(),
      ) as Map<String, Object?>;
      final id = body['operationId']! as String;
      seen.add(id);
      effects.add(id);
      if (seen.length == 1) {
        final socket = await request.response.detachSocket(writeHeaders: false);
        socket.destroy();
        return;
      }
      request.response.write(
        jsonEncode({
          'ok': true,
          'value': {'kind': 'job', 'id': 'job'},
        }),
      );
      await request.response.close();
    });
    const envelope = wire.CommandEnvelope(
      operationId: 'original-operation',
      command: wire.CompleteCommand(jobId: 'job'),
    );
    final first = await api.command(envelope);
    expect(first.getLeft().toNullable()!.outcomeUnknown, true);
    expect((await api.command(envelope)).isRight(), true);
    expect(seen, ['original-operation', 'original-operation']);
    expect(effects.length, 1);
  });

  test(
    'F5 API-02 common transport retains typed catalogue mapping failures',
    () async {
      final (:server, :api) = await fixture(limit: 4 * 1024 * 1024);
      final fixtures = jsonDecode(
        File('../../packages/contracts/fixtures/f4-api.json')
            .readAsStringSync(),
      ) as Map<String, Object?>;
      final value = fixtures['public_catalog']! as Map<String, Object?>;
      (value['catalog']! as Map<String, Object?>)['texts'] = <Object?>[];
      server.listen((request) async {
        await request.drain<void>();
        request.response.write(jsonEncode({'ok': true, 'value': value}));
        await request.response.close();
      });
      final catalog = CatalogApi(baseUrl: api.baseUrl, transport: api);
      expect(
        (await catalog.catalogue()).getLeft().toNullable(),
        CatalogFailure.invalidResponse,
      );
    },
  );
}
