import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import 'new_operation_id.dart';

enum TransportFailureKind {
  configuration,
  network,
  timeout,
  invalid,
  denied,
  api,
}

final class TransportFailure {
  const TransportFailure(
    this.kind, {
    this.code,
    this.outcomeUnknown = false,
    this.diagnosticId,
  });
  final TransportFailureKind kind;
  final wire.ApiErrorCode? code;
  final bool outcomeUnknown;
  final String? diagnosticId;
}

final class _Cancelled implements Exception {}

/// Native API boundary. The isolated Web preview never imports this library.
final class ApiTransport {
  ApiTransport({
    required this.baseUrl,
    this.localTest = false,
    this.timeout = const Duration(seconds: 10),
    this.mediaTimeout = const Duration(seconds: 60),
    this.maxResponseBytes = 16 * 1024 * 1024,
    HttpClient? client,
    this.interfaceLanguage,
  }) : _client = client ?? HttpClient();

  final String baseUrl;
  final bool localTest;
  final Duration timeout;
  final Duration mediaTimeout;
  final int maxResponseBytes;
  final HttpClient _client;
  final String Function()? interfaceLanguage;
  final Set<void Function()> _cancel = {};
  final Set<void Function()> _unauthorized = {};
  String? _session;
  int _generation = 0;
  bool _closed = false;
  final _localeSource = newOperationId();
  String? _lastLocale;
  int _localeRevision = 0;

  Future<Either<TransportFailure, Unit>> synchronizeInterfaceLanguage() async {
    _lastLocale = interfaceLanguage?.call();
    _localeRevision++;
    return (await post(
      '/api/v1/queries',
      wire.QueryEnvelope(const wire.SessionQuery()).toJson(),
      (value) {
        final decoded = wire.ApiQueryValue.fromJson(value);
        if (decoded is! wire.SessionQueryView) {
          throw const FormatException('Expected session confirmation');
        }
        return decoded;
      },
      synchronizeLocale: true,
    )).map((_) => unit);
  }

  void Function() observeUnauthorized(void Function() observer) {
    _unauthorized.add(observer);
    return () => _unauthorized.remove(observer);
  }

  void openSession(String? session) {
    _generation++;
    _session = session;
    for (final cancel in _cancel.toList()) {
      cancel();
    }
  }

  Future<Either<TransportFailure, wire.ApiQueryValue>> query(
    wire.ApiQuery query,
  ) => post('/api/v1/queries', wire.QueryEnvelope(query).toJson(), (value) {
    final decoded = wire.ApiQueryValue.fromJson(value);
    if (decoded.type != query.type) {
      throw const FormatException('Wrong query response');
    }
    return decoded;
  });

  Future<Either<TransportFailure, ({String kind, String? id})>> command(
    wire.CommandEnvelope envelope, {
    String? session,
  }) => post(
    '/api/v1/commands',
    wire.CommandEnvelope.fromJson(envelope.toJson()).toJson(),
    (value) {
      if (value is! Map<String, Object?> ||
          value.length != 2 ||
          value['kind'] is! String ||
          !value.containsKey('id') ||
          value['id'] != null && value['id'] is! String) {
        throw const FormatException('Invalid command result');
      }
      return (kind: value['kind'] as String, id: value['id'] as String?);
    },
    session: session,
    mutation: true,
  );

  Future<Either<TransportFailure, T>> post<T>(
    String path,
    Map<String, Object?> body,
    T Function(Object?) decode, {
    String? session,
    bool mutation = false,
    bool synchronizeLocale = false,
  }) => _request(
    path,
    utf8.encode(jsonEncode(body)),
    decode,
    session: session,
    mutation: mutation,
    headers: {
      'content-type': ContentType.json.toString(),
      if (synchronizeLocale) 'x-helpy-locale-sync': 'true',
    },
  );

  Future<Either<TransportFailure, Uint8List>> photo(String id) => _request(
    '/api/v1/photos/${Uri.encodeComponent(id)}',
    const [],
    (_) => throw const FormatException('Expected private photo'),
    method: 'GET',
    decodeBytes: (bytes, headers) {
      final cache = (headers.value(HttpHeaders.cacheControlHeader) ?? '')
          .split(',')
          .map((value) => value.trim())
          .toSet();
      if (headers.contentType?.mimeType != 'image/webp' ||
          !cache.containsAll({'private', 'no-store'}) ||
          bytes.length < 12 ||
          String.fromCharCodes(bytes.sublist(0, 4)) != 'RIFF' ||
          String.fromCharCodes(bytes.sublist(8, 12)) != 'WEBP') {
        throw const FormatException('Invalid private photo');
      }
      return bytes;
    },
  );

  Future<Either<TransportFailure, wire.StoredPhotoView>> uploadPhoto(
    String id,
    String operationId,
    wire.PhotoReferenceView reference,
    String mime,
    Uint8List source,
  ) {
    if (!['image/jpeg', 'image/png', 'image/webp'].contains(mime) ||
        source.isEmpty ||
        source.length > 10485760) {
      return Future.value(
        const Left(TransportFailure(TransportFailureKind.invalid)),
      );
    }
    return _request(
      '/api/v1/photos/${Uri.encodeComponent(id)}',
      Uint8List.fromList(source),
      (value) {
        final photo = wire.StoredPhotoView.fromJson(value);
        if (!photo.present ||
            photo.id != id ||
            photo.businessRef.kind != reference.kind ||
            photo.businessRef.id != reference.id) {
          throw const FormatException('Unconfirmed photo registration');
        }
        return photo;
      },
      method: 'PUT',
      mutation: true,
      requestTimeout: mediaTimeout,
      headers: {
        'content-type': mime,
        'idempotency-key': operationId,
        'x-business-ref-kind': reference.kind,
        'x-business-ref-id': reference.id,
      },
    );
  }

  Future<Either<TransportFailure, T>> _request<T>(
    String path,
    List<int> body,
    T Function(Object?) decode, {
    String? session,
    bool mutation = false,
    String method = 'POST',
    Map<String, String> headers = const {},
    T Function(Uint8List, HttpHeaders)? decodeBytes,
    Duration? requestTimeout,
  }) async {
    final origin = Uri.tryParse(baseUrl);
    final route = Uri.tryParse(path);
    if (_closed) {
      return const Left(TransportFailure(TransportFailureKind.network));
    }
    if (origin == null ||
        origin.host.isEmpty ||
        origin.userInfo.isNotEmpty ||
        origin.hasQuery ||
        origin.hasFragment ||
        origin.path != '' && origin.path != '/' ||
        origin.scheme != 'https' && !(localTest && origin.scheme == 'http') ||
        route == null ||
        route.hasAuthority ||
        route.hasScheme ||
        route.hasQuery ||
        route.hasFragment ||
        !path.startsWith('/api/v1/') ||
        route.normalizePath().toString() != path ||
        headers.values.any(
          (value) => value.contains('\r') || value.contains('\n'),
        ) ||
        maxResponseBytes <= 0 ||
        (requestTimeout ?? timeout) <= Duration.zero) {
      return const Left(TransportFailure(TransportFailureKind.configuration));
    }
    // Detach the wire body and session before the first asynchronous boundary.
    final encoded = Uint8List.fromList(body), token = session ?? _session;
    final locale = interfaceLanguage?.call();
    if (locale != _lastLocale) {
      _lastLocale = locale;
      _localeRevision++;
    }
    final localeRevision = _localeRevision;
    final generation = _generation;
    final cancellation = Completer<Never>();
    HttpClientRequest? request;
    var inactive = false, sent = false;
    String? diagnosticId;
    void cancel() {
      inactive = true;
      if (!cancellation.isCompleted) cancellation.completeError(_Cancelled());
      request?.abort();
    }

    _cancel.add(cancel);
    try {
      return await Future.any([
        (() async {
          request = method == 'POST'
              ? await _client.postUrl(origin.resolve(path))
              : await _client.openUrl(method, origin.resolve(path));
          if (inactive || generation != _generation) {
            request!.abort();
            throw _Cancelled();
          }
          request!.followRedirects = false;
          headers.forEach(request!.headers.set);
          if (const ['th', 'ru', 'en'].contains(locale)) {
            request!.headers.set('x-helpy-interface-locale', locale!);
            request!.headers.set('x-helpy-interface-source', _localeSource);
            request!.headers.set(
              'x-helpy-interface-revision',
              '$localeRevision',
            );
          }
          if (token != null) {
            request!.headers.set(
              HttpHeaders.authorizationHeader,
              'Bearer $token',
            );
          }
          sent = true;
          if (encoded.isNotEmpty) request!.add(encoded);
          final response = await request!.close();
          final reported = response.headers['x-helpy-diagnostic-id'];
          if (reported?.length == 1 &&
              RegExp(r'^[a-f0-9]{32}$').hasMatch(reported!.single)) {
            diagnosticId = reported.single;
          }
          if (response.isRedirect ||
              response.statusCode >= 300 && response.statusCode < 400 ||
              response.contentLength > maxResponseBytes) {
            request!.abort();
            throw const FormatException('Invalid response');
          }
          final bytes = <int>[];
          await for (final chunk in response) {
            if (chunk.length > maxResponseBytes - bytes.length) {
              request!.abort();
              throw const FormatException('Response exceeds limit');
            }
            bytes.addAll(chunk);
          }
          if (inactive || generation != _generation) throw _Cancelled();
          if (decodeBytes != null && response.statusCode == HttpStatus.ok) {
            return Right<TransportFailure, T>(
              decodeBytes(Uint8List.fromList(bytes), response.headers),
            );
          }
          final result = wire.ApiResult<T>.fromJson(
            jsonDecode(utf8.decode(bytes)),
            decode,
          );
          if (result case wire.ApiFailure<T>(:final code)) {
            if (code == wire.ApiErrorCode.Unauthorized) {
              _cancel.remove(cancel);
              openSession(null);
              for (final observer in _unauthorized.toList()) {
                observer();
              }
            }
            return Left<TransportFailure, T>(
              TransportFailure(
                code == wire.ApiErrorCode.Unauthorized ||
                        code == wire.ApiErrorCode.Forbidden
                    ? TransportFailureKind.denied
                    : TransportFailureKind.api,
                code: code,
                diagnosticId: diagnosticId,
                outcomeUnknown:
                    mutation &&
                    code == wire.ApiErrorCode.RepositoryOutcomeUnknown,
              ),
            );
          }
          if (response.statusCode != HttpStatus.ok) {
            throw const FormatException('Invalid success status');
          }
          return Right<TransportFailure, T>(
            (result as wire.ApiSuccess<T>).value,
          );
        })(),
        cancellation.future,
      ]).timeout(requestTimeout ?? timeout);
    } on _Cancelled {
      return Left(
        TransportFailure(
          TransportFailureKind.denied,
          outcomeUnknown: mutation && sent,
        ),
      );
    } on TimeoutException {
      return Left(
        TransportFailure(
          TransportFailureKind.timeout,
          diagnosticId: diagnosticId,
          outcomeUnknown: mutation && sent,
        ),
      );
    } on FormatException {
      return Left(
        TransportFailure(
          TransportFailureKind.invalid,
          diagnosticId: diagnosticId,
          outcomeUnknown: mutation && sent,
        ),
      );
    } on IOException {
      return Left(
        TransportFailure(
          generation != _generation
              ? TransportFailureKind.denied
              : TransportFailureKind.network,
          diagnosticId: generation == _generation ? diagnosticId : null,
          outcomeUnknown: mutation && sent,
        ),
      );
    } on StateError {
      return Left(
        TransportFailure(
          generation != _generation
              ? TransportFailureKind.denied
              : TransportFailureKind.network,
          diagnosticId: generation == _generation ? diagnosticId : null,
          outcomeUnknown: mutation && sent,
        ),
      );
    } finally {
      inactive = true;
      _cancel.remove(cancel);
      request?.abort();
    }
  }

  void close() {
    _closed = true;
    openSession(null);
    _client.close(force: true);
  }
}
