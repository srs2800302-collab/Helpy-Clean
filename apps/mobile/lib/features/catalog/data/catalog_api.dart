import 'dart:io';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../../core/api_transport.dart';
import '../domain/catalog_repository.dart';
import 'catalog_mapper.dart';

final class CatalogApi
    implements CatalogRepository, AuthorizedInformationRepository {
  CatalogApi({
    required this.baseUrl,
    this.localTest = false,
    this.timeout = const Duration(seconds: 10),
    HttpClient? client,
    ApiTransport? transport,
  }) : _transport =
           transport ??
           ApiTransport(
             baseUrl: baseUrl,
             localTest: localTest,
             timeout: timeout,
             client: client,
           );
  final String baseUrl;
  final bool localTest;
  final Duration timeout;
  final ApiTransport _transport;

  Either<CatalogFailure, T> _catalogResult<T>(
    Either<TransportFailure, T> result,
  ) => result.mapLeft(
    (failure) => switch (failure.kind) {
      TransportFailureKind.configuration => CatalogFailure.configuration,
      TransportFailureKind.network => CatalogFailure.network,
      TransportFailureKind.timeout => CatalogFailure.timeout,
      TransportFailureKind.invalid => CatalogFailure.invalidResponse,
      TransportFailureKind.denied => CatalogFailure.denied,
      TransportFailureKind.api => CatalogFailure.api,
    },
  );

  Future<Either<CatalogFailure, T>> _query<T>(
    wire.ApiQuery query,
    T Function(wire.ApiQueryValue) decode,
  ) async {
    try {
      return _catalogResult((await _transport.query(query)).map(decode));
    } on FormatException {
      return const Left(CatalogFailure.invalidResponse);
    } on StateError {
      return const Left(CatalogFailure.invalidResponse);
    }
  }

  Future<Either<CatalogFailure, ({String kind, String? id})>> command(
    wire.CommandEnvelope envelope,
    String session,
  ) async =>
      _catalogResult(await _transport.command(envelope, session: session));

  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() =>
      _query(const wire.PublicCatalogQuery(), (value) {
        final dto = (value as wire.PublicCatalogQueryView).catalog;
        if (dto == null) return null;
        return mapCatalogue(dto);
      });

  @override
  Future<Either<CatalogFailure, List<AuthorizedRule>>> information(
    String catalogKey,
    String locale, {
    PreviewScenario? scenario,
  }) => _query(
    wire.InformationQuery(
      catalogKey: catalogKey,
      locale: locale,
      targets: [
        if (scenario != null)
          wire.CatalogTarget(
            categoryId: scenario.categoryId,
            entityId: scenario.entityId,
            scenarioId: scenario.id,
          ),
      ],
    ),
    (value) {
      final seen = <String>{};
      return [
        for (final block in (value as wire.InformationQueryView).blocks)
          if (seen.add(block.id)) AuthorizedRule(block.id, block.text),
      ];
    },
  );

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
  void close() => _transport.close();
}
