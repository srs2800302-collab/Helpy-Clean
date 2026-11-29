import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../domain/catalog_repository.dart';
import 'catalog_mapper.dart';

final class CatalogApi implements CatalogRepository {
  CatalogApi({
    required this.baseUrl,
    this.localTest = false,
    this.timeout = const Duration(seconds: 10),
    HttpClient? client,
  }) : _client = client ?? HttpClient();
  final String baseUrl;
  final bool localTest;
  final Duration timeout;
  final HttpClient _client;

  Future<Either<CatalogFailure, T>> _query<T>(
    wire.ApiQuery query,
    T Function(wire.ApiQueryValue) decode,
  ) => _request('/api/v1/queries', wire.QueryEnvelope(query).toJson(), (value) {
    final decoded = wire.ApiQueryValue.fromJson(value);
    if (decoded.type != query.type) {
      throw const FormatException('Wrong query response');
    }
    return decode(decoded);
  });

  Future<Either<CatalogFailure, ({String kind, String? id})>> command(
    wire.CommandEnvelope envelope,
    String session,
  ) => _request(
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
  );

  Future<Either<CatalogFailure, T>> _request<T>(
    String path,
    Map<String, Object?> envelope,
    T Function(Object?) decode, {
    String? session,
  }) async {
    final uri = Uri.tryParse(baseUrl);
    if (uri == null ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        uri.path != '' && uri.path != '/' ||
        uri.scheme != 'https' && !(localTest && uri.scheme == 'http')) {
      return const Left(CatalogFailure.configuration);
    }
    HttpClientRequest? request;
    var expired = false;
    try {
      return await (() async {
        request = await _client.postUrl(uri.resolve(path));
        if (expired) {
          request!.abort();
          throw TimeoutException('Expired request');
        }
        request!.followRedirects = false;
        request!.headers.contentType = ContentType.json;
        if (session != null) {
          request!.headers.set(
            HttpHeaders.authorizationHeader,
            'Bearer $session',
          );
        }
        request!.write(jsonEncode(envelope));
        final response = await request!.close();
        final body = await response.transform(utf8.decoder).join();
        final result = wire.ApiResult<T>.fromJson(jsonDecode(body), decode);
        return switch (result) {
          wire.ApiSuccess<T>(:final value) =>
            response.statusCode == 200
                ? Right<CatalogFailure, T>(value)
                : Left<CatalogFailure, T>(CatalogFailure.invalidResponse),
          wire.ApiFailure<T>(:final code) => Left<CatalogFailure, T>(
            code == wire.ApiErrorCode.Unauthorized
                ? CatalogFailure.denied
                : CatalogFailure.api,
          ),
        };
      })().timeout(timeout);
    } on TimeoutException {
      expired = true;
      request?.abort();
      return const Left(CatalogFailure.timeout);
    } on SocketException {
      return const Left(CatalogFailure.network);
    } on HttpException {
      return const Left(CatalogFailure.network);
    } on HandshakeException {
      return const Left(CatalogFailure.network);
    } on FormatException {
      return const Left(CatalogFailure.invalidResponse);
    } on StateError {
      return const Left(CatalogFailure.invalidResponse);
    }
  }

  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() =>
      _query(const wire.PublicCatalogQuery(), (value) {
        final dto = (value as wire.PublicCatalogQueryView).catalog;
        if (dto == null) return null;
        return mapCatalogue(dto);
      });

  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() => _query(
    const wire.PublicJobsQuery(),
    (value) => (value as wire.PublicJobsQueryView).jobs
        .map(
          (job) => PublicJob(
            job.id,
            job.publishedAt,
            job.catalogKey,
            job.cep.value,
            job.publicAddress,
            job.services
                .map(
                  (service) => LocalizedLabel(
                    '${service.category.th} / ${service.service.th} / ${service.scenario.th}',
                    '${service.category.ru} / ${service.service.ru} / ${service.scenario.ru}',
                    '${service.category.en} / ${service.service.en} / ${service.scenario.en}',
                  ),
                )
                .toList(growable: false),
          ),
        )
        .toList(growable: false),
  );
  void close() => _client.close(force: true);
}
