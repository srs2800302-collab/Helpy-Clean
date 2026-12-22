import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/api_transport.dart';

import 'f5_stand_fixture.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  Future<({HttpServer server, ApiTransport api})> fixture() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final api = ApiTransport(
      baseUrl: 'http://127.0.0.1:${server.port}',
      localTest: true,
      maxResponseBytes: 128,
      client: RealHttp().createHttpClient(null),
    );
    addTearDown(() async {
      api.close();
      await server.close(force: true);
    });
    return (server: server, api: api);
  }

  test('F5 API-02/09 common binary GET enforces private no-store MIME, response bounds, redirects and encoded identifiers', () async {
    for (final variant in ['valid', 'cache', 'mime', 'large', 'redirect']) {
      final (:server, :api) = await fixture();
      api.openSession('synthetic-session');
      server.listen((request) async {
        expect(request.method, 'GET');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer synthetic-session',
        );
        expect(request.uri.toString(), '/api/v1/photos/id%3Aphoto%2Fone');
        request.response.headers.contentType = ContentType.parse(
          variant == 'mime' ? 'image/png' : 'image/webp',
        );
        if (variant != 'cache') {
          request.response.headers.set(
            HttpHeaders.cacheControlHeader,
            'private, no-store',
          );
        }
        if (variant == 'redirect') {
          request.response.statusCode = 307;
          request.response.headers.set(
            HttpHeaders.locationHeader,
            '/redirected',
          );
        }
        final bytes = variant == 'large'
            ? List<int>.filled(129, 1)
            : ascii.encode('RIFF0000WEBP');
        request.response.add(bytes);
        await request.response.close();
      });
      final result = await api.photo('id:photo/one');
      expect(result.isRight(), variant == 'valid');
      if (variant != 'valid') {
        expect(
          result.getLeft().toNullable()!.kind,
          TransportFailureKind.invalid,
        );
      }
    }
  });

  test('F5 API-03 common binary PUT detaches source bytes, uses the existing photo route/headers and validates nested metadata', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final api = ApiTransport(
      baseUrl: 'http://127.0.0.1:${server.port}',
      localTest: true,
      client: RealHttp().createHttpClient(null),
    );
    addTearDown(() async {
      api.close();
      await server.close(force: true);
    });
    final reference = wire.PhotoReferenceView(kind: 'chat', id: 'working');
    server.listen((request) async {
      expect(request.method, 'PUT');
      expect(request.headers.contentType!.mimeType, 'image/png');
      expect(request.headers.value('idempotency-key'), 'original-operation');
      expect(request.headers.value('x-business-ref-id'), 'working');
      final body = await request.fold<List<int>>(
        [],
        (bytes, chunk) => bytes..addAll(chunk),
      );
      expect(body, [1, 2, 3]);
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'ok': true,
          'value': wire.StoredPhotoView(
            id: 'photo',
            ownerId: 'client',
            format: 'image/webp',
            businessRef: reference,
            present: true,
          ).toJson(),
        }),
      );
      await request.response.close();
    });
    final source = Uint8List.fromList([1, 2, 3]);
    final pending = api.uploadPhoto(
      'photo',
      'original-operation',
      reference,
      'image/png',
      source,
    );
    source[0] = 9;
    expect((await pending).getRight().toNullable()!.businessRef.id, 'working');
    expect(
      (await api.uploadPhoto(
        'photo',
        'invalid',
        reference,
        'image/png',
        Uint8List(0),
      )).getLeft().toNullable()!.outcomeUnknown,
      false,
    );
  });
}
