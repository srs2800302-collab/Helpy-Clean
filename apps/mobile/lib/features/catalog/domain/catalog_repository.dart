import 'package:fpdart/fpdart.dart';

enum CatalogFailure {
  configuration,
  network,
  timeout,
  invalidResponse,
  denied,
  api,
}

final class LocalizedLabel {
  const LocalizedLabel(this.th, this.ru, this.en);
  final String th;
  final String ru;
  final String en;
  String inLanguage(String locale) => switch (locale) {
    'th' => th,
    'ru' => ru,
    _ => en,
  };
}

final class PreviewCondition {
  const PreviewCondition(this.questionId, this.equals);
  final String questionId;
  final Object equals;
}

final class PreviewChoice {
  const PreviewChoice(this.id, this.label);
  final String id;
  final LocalizedLabel label;
}

final class PreviewQuestion {
  const PreviewQuestion({
    required this.id,
    required this.label,
    required this.kind,
    required this.required,
    required this.choices,
    required this.when,
  });
  final String id;
  final LocalizedLabel label;
  final String kind;
  final bool required;
  final List<PreviewChoice> choices;
  final List<PreviewCondition> when;
}

final class PreviewPhoto {
  const PreviewPhoto(
    this.id,
    this.label,
    this.minimum,
    this.maximum,
    this.formats,
    this.when,
  );
  final String id;
  final LocalizedLabel label;
  final int minimum;
  final int? maximum;
  final List<String> formats;
  final List<PreviewCondition> when;
}

final class PreviewTable {
  const PreviewTable(
    this.id,
    this.label,
    this.initialRows,
    this.fixedRows,
    this.columns, {
    required this.minimumRows,
  });
  final String id;
  final LocalizedLabel label;
  final int initialRows;
  final int? fixedRows;
  final int minimumRows;
  final List<PreviewQuestion> columns;
}

final class PreviewStop {
  const PreviewStop(this.label, this.when);
  final LocalizedLabel label;
  final List<PreviewCondition> when;
}

final class PreviewRoute {
  const PreviewRoute(this.scenarioId, this.when);
  final String scenarioId;
  final List<PreviewCondition> when;
}

final class PreviewScenario {
  const PreviewScenario({
    required this.id,
    required this.entityId,
    required this.categoryId,
    required this.category,
    required this.service,
    required this.label,
    required this.description,
    required this.formId,
    required this.linkedCategories,
    required this.questions,
    required this.photos,
    required this.tables,
    required this.stops,
    required this.routes,
  });
  final String id;
  final String entityId;
  final String categoryId;
  final LocalizedLabel category;
  final LocalizedLabel service;
  final LocalizedLabel label;
  final LocalizedLabel description;
  final String formId;
  final List<String> linkedCategories;
  final List<PreviewQuestion> questions;
  final List<PreviewPhoto> photos;
  final List<PreviewTable> tables;
  final List<PreviewStop> stops;
  final List<PreviewRoute> routes;
}

final class PublicCatalogue {
  const PublicCatalogue(
    this.key,
    this.id,
    this.version,
    this.sequence,
    this.scenarios,
    this.information,
    this.categories,
  );
  final String key;
  final String id;
  final int version;
  final int sequence;
  final List<PreviewScenario> scenarios;
  final List<PublicInformation> information;
  final List<PublicCategory> categories;
}

final class PublicInformation {
  const PublicInformation(
    this.id,
    this.label,
    this.role,
    this.categoryId,
    this.entityId,
    this.scenarioId,
  );
  final String id;
  final LocalizedLabel label;
  final String role;
  final String? categoryId;
  final String? entityId;
  final String? scenarioId;
}

final class PublicCategory {
  const PublicCategory(this.id, this.label, this.description);
  final String id;
  final LocalizedLabel label;
  final LocalizedLabel description;
}

final class PublicJob {
  const PublicJob(
    this.id,
    this.publishedAt,
    this.catalogKey,
    this.cep,
    this.publicAddress,
    this.services,
  );
  final String id;
  final int publishedAt;
  final String catalogKey;
  final String cep;
  final String publicAddress;
  final List<LocalizedLabel> services;
}

abstract interface class CatalogRepository {
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue();
  Future<Either<CatalogFailure, List<PublicJob>>> jobs();
}

final class AuthorizedRule {
  const AuthorizedRule(this.id, this.text);
  final String id, text;
}

abstract interface class AuthorizedInformationRepository {
  Future<Either<CatalogFailure, List<AuthorizedRule>>> information(
    String catalogKey,
    String locale, {
    PreviewScenario? scenario,
  });
}
