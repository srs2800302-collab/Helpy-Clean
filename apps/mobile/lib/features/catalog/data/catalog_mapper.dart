import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../domain/catalog_repository.dart';

PublicCatalogue mapCatalogue(wire.CatalogProjection dto) {
  if (dto.id.trim().isEmpty ||
      dto.key != '${dto.id}:${dto.version}' ||
      dto.categories.any((item) => !item.enabled)) {
    throw const FormatException(
      'Invalid display catalogue identity or visibility',
    );
  }
  void unique(Iterable<String> ids) {
    final values = ids.toList();
    if (values.any((id) => id.trim().isEmpty) ||
        values.toSet().length != values.length) {
      throw const FormatException('Invalid display identity');
    }
  }

  unique(dto.categories.map((item) => item.id));
  unique(dto.entities.map((item) => item.id));
  unique(dto.scenarios.map((item) => item.id));
  unique(dto.texts.map((item) => item.id));
  unique(dto.blocks.map((item) => item.id));
  unique(dto.bindings.map((item) => item.id));
  bool conditionValue(wire.CatalogQuestion question, Object value) =>
      switch (question.kind) {
        'text' => value is String && value.trim().isNotEmpty,
        'boolean' => value is bool,
        'integer' => value is int && value > 0 && value <= 9007199254740991,
        'choice' =>
          value is String &&
              (question.choices ?? []).any((item) => item.id == value),
        _ => false,
      };
  void validateConditions(
    List<wire.CatalogCondition> conditions,
    Iterable<wire.CatalogQuestion> known,
  ) {
    for (final condition in conditions) {
      final question = known
          .where((item) => item.id == condition.questionId)
          .firstOrNull;
      if (question == null || !conditionValue(question, condition.equals)) {
        throw const FormatException('Invalid display condition');
      }
    }
  }

  void fields(List<wire.CatalogQuestion> questions) {
    unique(questions.map((item) => item.id));
    final preceding = <wire.CatalogQuestion>[];
    for (final question in questions) {
      validateConditions(question.when ?? [], preceding);
      if (question.kind == 'choice') {
        unique((question.choices ?? []).map((item) => item.id));
        if ((question.choices ?? []).isEmpty) {
          throw const FormatException('Missing display choices');
        }
      }
      preceding.add(question);
    }
  }

  LocalizedLabel label(String id) {
    final text = dto.texts.firstWhere((text) => text.id == id).editions;
    if ([text.th, text.ru, text.en].any((value) => value.trim().isEmpty)) {
      throw const FormatException('Missing translation');
    }
    return LocalizedLabel(text.th, text.ru, text.en);
  }

  for (final entity in dto.entities) {
    if (!entity.enabled ||
        entity.scenarioIds.isEmpty ||
        !dto.categories.any(
          (item) => item.id == entity.categoryId && item.enabled,
        )) {
      throw const FormatException('Invalid display entity');
    }
    unique(entity.scenarioIds);
    for (final id in entity.scenarioIds) {
      dto.scenarios.firstWhere(
        (item) => item.id == id && item.entityId == entity.id,
      );
    }
    label(entity.title);
    label(entity.description);
  }
  for (final block in dto.blocks) {
    if (!block.enabled ||
        block.roles.isEmpty ||
        block.roles.toSet().length != block.roles.length) {
      throw const FormatException('Invalid display block');
    }
    label(block.textId);
  }

  List<PreviewCondition> conditions(List<wire.CatalogCondition>? list) =>
      (list ?? [])
          .map((item) => PreviewCondition(item.questionId, item.equals))
          .toList(growable: false);
  PreviewQuestion question(wire.CatalogQuestion item) => PreviewQuestion(
    id: item.id,
    label: label(item.textId),
    kind: item.kind,
    required: item.required,
    choices:
        (item.kind == 'choice' ? item.choices ?? [] : <wire.CatalogChoice>[])
            .map((choice) => PreviewChoice(choice.id, label(choice.textId)))
            .toList(growable: false),
    when: conditions(item.when),
  );
  final scenarios = dto.scenarios
      .map((scenario) {
        unique([scenario.action]);
        unique([scenario.form.id]);
        fields(scenario.form.questions);
        for (final table in scenario.form.tables) {
          if (table.columns.isEmpty) {
            throw const FormatException('Missing display columns');
          }
          fields(table.columns);
        }
        unique([
          ...scenario.form.questions.map((item) => item.id),
          ...scenario.form.photos.map((item) => item.id),
          ...scenario.form.tables.map((item) => item.id),
          ...scenario.form.routes.map((item) => item.id),
          ...scenario.form.stops.map((item) => item.id),
        ]);
        for (final photo in scenario.form.photos) {
          validateConditions(photo.when ?? [], scenario.form.questions);
          if (photo.formats.isEmpty ||
              !photo.formats.every(
                (format) => RegExp(r'^image/[a-z0-9.+-]+$').hasMatch(format),
              )) {
            throw const FormatException('Invalid display photo formats');
          }
        }
        for (final rule in scenario.form.routes) {
          validateConditions(rule.when, scenario.form.questions);
        }
        for (final stop in scenario.form.stops) {
          validateConditions(stop.when, scenario.form.questions);
        }
        for (final id in scenario.form.linkedCategories) {
          dto.categories.firstWhere((item) => item.id == id);
        }
        final entity = dto.entities.firstWhere(
          (entity) =>
              entity.id == scenario.entityId &&
              entity.scenarioIds.contains(scenario.id),
        );
        final category = dto.categories.firstWhere(
          (category) => category.id == entity.categoryId,
        );
        return PreviewScenario(
          id: scenario.id,
          entityId: entity.id,
          categoryId: category.id,
          category: label(category.title),
          service: label(entity.title),
          label: label(scenario.title),
          description: label(entity.description),
          formId: scenario.form.id,
          linkedCategories: scenario.form.linkedCategories,
          questions: scenario.form.questions
              .map(question)
              .toList(growable: false),
          photos: scenario.form.photos
              .map(
                (photo) => PreviewPhoto(
                  photo.id,
                  label(photo.textId),
                  photo.minimum,
                  photo.maximum,
                  photo.formats,
                  conditions(photo.when),
                ),
              )
              .toList(growable: false),
          tables: scenario.form.tables
              .map(
                (table) => PreviewTable(
                  table.id,
                  label(table.textId),
                  table.initialRows,
                  table.fixedRows,
                  table.columns.map(question).toList(growable: false),
                  minimumRows: table.minimumRows,
                ),
              )
              .toList(growable: false),
          stops: scenario.form.stops
              .map(
                (stop) =>
                    PreviewStop(label(stop.textId), conditions(stop.when)),
              )
              .toList(growable: false),
          routes: scenario.form.routes
              .map((route) {
                final target = dto.scenarios.firstWhere(
                  (item) =>
                      item.id == route.target.scenarioId &&
                      item.entityId == route.target.entityId,
                );
                dto.entities.firstWhere(
                  (item) =>
                      item.id == target.entityId &&
                      item.categoryId == route.target.categoryId,
                );
                return PreviewRoute(target.id, conditions(route.when));
              })
              .toList(growable: false),
        );
      })
      .toList(growable: false);
  return PublicCatalogue(
    dto.key,
    dto.id,
    dto.version,
    dto.sequence,
    scenarios,
    dto.bindings
        .map((binding) {
          final block = dto.blocks.firstWhere(
            (block) =>
                block.id == binding.blockId &&
                block.revision == binding.blockRevision &&
                block.roles.contains(binding.role),
          );
          final category = dto.categories
              .where((item) => item.id == binding.categoryId)
              .firstOrNull;
          final entity = dto.entities
              .where((item) => item.id == binding.entityId)
              .firstOrNull;
          final scenario = dto.scenarios
              .where((item) => item.id == binding.scenarioId)
              .firstOrNull;
          if (binding.categoryId != null && category == null ||
              binding.entityId != null &&
                  (entity == null ||
                      category != null && entity.categoryId != category.id) ||
              binding.scenarioId != null &&
                  (scenario == null ||
                      entity != null && scenario.entityId != entity.id ||
                      category != null &&
                          !dto.entities.any(
                            (item) =>
                                item.id == scenario.entityId &&
                                item.categoryId == category.id,
                          ))) {
            throw const FormatException('Invalid display binding context');
          }
          return PublicInformation(
            binding.blockId,
            label(block.textId),
            binding.role,
            binding.categoryId,
            binding.entityId,
            binding.scenarioId,
          );
        })
        .toList(growable: false),
    dto.categories
        .map(
          (category) => PublicCategory(
            category.id,
            label(category.title),
            label(category.description),
          ),
        )
        .toList(growable: false),
  );
}
