import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart' show Either, Left;

import '../domain/catalog_repository.dart';
import '../../../core/session/domain/session_repository.dart';
import '../../../core/workspace/domain/workspace_state.dart';

// Only the canonical built-in equipment question with an unambiguous
// catalogue route to the built-in category receives the specialised control.
const builtInQuestionId = 'built-in';

PreviewRoute? _builtInRouteFor(
  PreviewScenario? scenario,
  PublicCatalogue? catalogue,
) {
  if (scenario == null ||
      catalogue == null ||
      !scenario.questions.any(
        (question) =>
            question.id == builtInQuestionId && question.kind == 'boolean',
      )) {
    return null;
  }
  final routes = scenario.routes
      .where(
        (route) => route.when.any(
          (condition) => condition.questionId == builtInQuestionId,
        ),
      )
      .toList(growable: false);
  if (routes.length != 1) return null;
  final route = routes.single;
  if (route.when.length != 1 ||
      route.when.single.equals != true ||
      route.scenarioId == scenario.id) {
    return null;
  }
  final target = catalogue.scenarios
      .where((item) => item.id == route.scenarioId)
      .firstOrNull;
  return target?.categoryId == 'built-in' ? route : null;
}

final class CatalogState {
  const CatalogState({
    this.catalogue,
    this.jobs = const [],
    this.loading = false,
    this.failure,
    this.scenarioId,
    this.answers = const {},
    this.tables = const {},
    this.professional = false,
    this.needsAuthentication = false,
  });
  final PublicCatalogue? catalogue;
  final List<PublicJob> jobs;
  final bool loading;
  final CatalogFailure? failure;
  final String? scenarioId;
  final Map<String, Object> answers;
  final Map<String, List<Map<String, Object>>> tables;
  final bool professional;
  final bool needsAuthentication;
  PreviewScenario? get scenario => catalogue?.scenarios
      .where((scenario) => scenario.id == scenarioId)
      .firstOrNull;
  PreviewRoute? get builtInRoute => _builtInRouteFor(scenario, catalogue);
  bool visible(List<PreviewCondition> conditions, [Map<String, Object>? row]) =>
      conditions.every(
        (condition) =>
            (row ?? answers)[condition.questionId] == condition.equals,
      );
  bool get canStartOrder {
    final form = scenario;
    return !professional &&
        form != null &&
        !form.stops.any((stop) => visible(stop.when)) &&
        !form.routes.any((route) => visible(route.when)) &&
        form.questions.every(
          (question) =>
              !question.required ||
              !visible(question.when) ||
              answers.containsKey(question.id),
        ) &&
        form.tables.every((table) {
          final rows = tables[table.id] ?? const <Map<String, Object>>[];
          return rows.length >= table.minimumRows &&
              (table.fixedRows == null || rows.length == table.fixedRows) &&
              rows.every(
                (row) => table.columns.every(
                  (column) =>
                      !column.required ||
                      !visible(column.when, row) ||
                      row.containsKey(column.id),
                ),
              );
        }) &&
        // F4 has no media upload or server-side photo attachments.
        // Do not pretend that required photos have been supplied.
        !form.photos.any((photo) => visible(photo.when) && photo.minimum > 0);
  }

  Set<String> get commonRuleIds {
    final roles = <String, Set<String>>{};
    for (final item in catalogue?.information ?? const <PublicInformation>[]) {
      if (item.categoryId == null &&
          item.entityId == null &&
          item.scenarioId == null) {
        roles.putIfAbsent(item.id, () => <String>{}).add(item.role);
      }
    }
    return {
      for (final entry in roles.entries)
        if (entry.value.contains('client') && entry.value.contains('master'))
          entry.key,
    };
  }

  List<LocalizedLabel> get generalRules {
    final ids = commonRuleIds;
    final seen = <String>{};
    return [
      for (final item in catalogue?.information ?? const <PublicInformation>[])
        if (ids.contains(item.id) &&
            item.categoryId == null &&
            item.entityId == null &&
            item.scenarioId == null &&
            seen.add(item.id))
          item.label,
    ];
  }

  List<LocalizedLabel> informationFor({String? scenarioId}) {
    final selected = catalogue?.scenarios
            .where((item) => item.id == scenarioId)
            .firstOrNull,
        seen = <String>{};
    return (catalogue?.information ?? [])
        .where(
          (item) =>
              item.role == (professional ? 'master' : 'client') &&
              (item.categoryId == null ||
                  item.categoryId == selected?.categoryId) &&
              (item.entityId == null || item.entityId == selected?.entityId) &&
              (item.scenarioId == null || item.scenarioId == selected?.id) &&
              seen.add(item.id),
        )
        .map((item) => item.label)
        .toList(growable: false);
  }
}

final class CatalogCubit extends Cubit<CatalogState> {
  CatalogCubit(
    this.repository, {
    this.allowRevisionSelection = false,
    this.sessions,
  }) : super(const CatalogState());
  final CatalogRepository repository;
  final SessionRepository? sessions;
  final bool allowRevisionSelection;

  Future<Either<CatalogFailure, List<String>>> authorizedInformation(
    String catalogKey,
    String? scenarioId,
    String locale, {
    bool roleOnly = false,
  }) async {
    final access = sessions, port = repository;
    if (access == null ||
        access.current == null ||
        port is! AuthorizedInformationRepository) {
      return const Left(CatalogFailure.denied);
    }
    final catalogue = state.catalogue;
    final scenario = catalogue?.scenarios
        .where((s) => s.id == scenarioId)
        .firstOrNull;
    if (catalogue?.key != catalogKey ||
        scenarioId != null && scenario == null) {
      return const Left(CatalogFailure.invalidResponse);
    }
    final epoch = access.epoch;
    final result = await (port as AuthorizedInformationRepository).information(
      catalogKey,
      locale,
      scenario: scenario,
    );
    if (access.epoch != epoch || access.current == null) {
      return const Left(CatalogFailure.denied);
    }
    if (state.catalogue?.key != catalogKey) {
      return const Left(CatalogFailure.invalidResponse);
    }
    final commonIds = state.commonRuleIds;
    return result.map(
      (rules) => [
        for (final rule in rules)
          if (!roleOnly || !commonIds.contains(rule.id)) rule.text,
      ],
    );
  }

  final Map<String, CatalogState> _forms = {};
  int _request = 0;
  void clear() {
    _request++;
    _forms.clear();
    emit(const CatalogState());
  }

  WorkCatalogue workspaceDraft() {
    final catalogue = state.catalogue;
    final forms = {..._forms};
    if (state.scenarioId case final id?) forms[id] = state;
    return WorkCatalogue(
      catalogue: catalogue?.id,
      selected: state.scenarioId,
      professional: state.professional,
      forms: [
        for (final entry in forms.values)
          if (entry.scenario case final scenario?)
            WorkForm(
              scenario: scenario.id,
              entity: scenario.entityId,
              category: scenario.categoryId,
              form: scenario.formId,
              answers: entry.answers,
              tables: entry.tables,
            ),
      ],
    );
  }

  void resetWorkspace() {
    _forms.clear();
    emit(
      CatalogState(
        catalogue: state.catalogue,
        jobs: state.jobs,
        loading: state.loading,
        failure: state.failure,
      ),
    );
  }

  /// Reconcile with the currently authorized catalogue, not the saved schema.
  void restoreWorkspace(WorkCatalogue saved) {
    _forms.clear();
    final catalogue = state.catalogue;
    if (catalogue != null && catalogue.id == saved.catalogue) {
      for (final form in saved.forms) {
        final scenario = catalogue.scenarios
            .where(
              (s) =>
                  s.id == form.scenario &&
                  s.entityId == form.entity &&
                  s.categoryId == form.category &&
                  s.formId == form.form,
            )
            .firstOrNull;
        if (scenario == null) continue;
        _forms[scenario.id] = CatalogState(
          catalogue: catalogue,
          scenarioId: scenario.id,
          answers: _answers(
            scenario.questions,
            form.answers,
            defaultBuiltIn: _builtInRouteFor(scenario, catalogue) != null,
          ),
          tables: _tables(scenario, form.tables),
        );
      }
    }
    final selected = _forms[saved.selected];
    emit(
      CatalogState(
        catalogue: catalogue,
        jobs: state.jobs,
        failure: state.failure,
        loading: state.loading,
        professional: saved.professional,
        scenarioId: selected?.scenarioId,
        answers: selected?.answers ?? const {},
        tables: selected?.tables ?? const {},
      ),
    );
  }

  Map<String, Object> _answers(
    List<PreviewQuestion> questions,
    Map<String, Object> previous, {
    bool defaultBuiltIn = false,
  }) {
    final result = <String, Object>{};
    for (final question in questions) {
      if (!question.when.every(
        (condition) => result[condition.questionId] == condition.equals,
      )) {
        continue;
      }
      final value =
          previous[question.id] ??
          (defaultBuiltIn && question.id == builtInQuestionId ? false : null);
      final valid = switch (question.kind) {
        'text' => value is String && value.trim().isNotEmpty,
        'boolean' => value is bool,
        'integer' => value is int && value > 0 && value <= 9007199254740991,
        'choice' =>
          value is String &&
              question.choices.any((choice) => choice.id == value),
        'dimensions' =>
          value is List<num> &&
              value.length == 3 &&
              value.every((n) => n.isFinite && n > 0),
        _ => false,
      };
      if (valid) result[question.id] = value!;
    }
    return result;
  }

  Map<String, List<Map<String, Object>>> _tables(
    PreviewScenario? scenario,
    Map<String, List<Map<String, Object>>> previous,
  ) => {
    for (final table in scenario?.tables ?? <PreviewTable>[])
      table.id: List.generate(
        table.fixedRows ??
            ((previous[table.id]?.length ?? table.initialRows) <
                    table.minimumRows
                ? table.minimumRows
                : previous[table.id]?.length ?? table.initialRows),
        (index) => _answers(
          table.columns,
          index < (previous[table.id]?.length ?? 0)
              ? previous[table.id]![index]
              : {},
        ),
      ),
  };
  CatalogState _reconcile(CatalogState previous, PublicCatalogue? next) {
    final selected = next?.scenarios
        .where((item) => item.id == previous.scenarioId)
        .firstOrNull;
    final old = previous.scenario;
    final compatible =
        selected != null &&
        old != null &&
        next?.id == previous.catalogue?.id &&
        selected.entityId == old.entityId &&
        selected.categoryId == old.categoryId &&
        selected.formId == old.formId;
    return CatalogState(
      catalogue: next,
      scenarioId: selected?.id,
      answers: _answers(
        selected?.questions ?? [],
        compatible ? previous.answers : {},
        defaultBuiltIn: _builtInRouteFor(selected, next) != null,
      ),
      tables: _tables(selected, compatible ? previous.tables : {}),
    );
  }

  Future<void> refresh() async {
    final request = ++_request;
    emit(
      CatalogState(
        catalogue: state.catalogue,
        jobs: state.jobs,
        loading: true,
        scenarioId: state.scenarioId,
        answers: state.answers,
        tables: state.tables,
        professional: state.professional,
        needsAuthentication: state.needsAuthentication,
      ),
    );
    final catalogue = await repository.catalogue();
    final jobs = await repository.jobs();
    if (isClosed || request != _request) return;
    var next = state.catalogue;
    CatalogFailure? failure;
    catalogue.match((error) => failure = error, (value) {
      if (value == null) {
        if (allowRevisionSelection) next = null;
        return;
      }
      if (allowRevisionSelection ||
          next == null ||
          (value.id != next!.id ||
              value.version > next!.version ||
              value.version == next!.version &&
                  value.sequence >= next!.sequence)) {
        next = value;
      }
    });
    var cards = state.jobs;
    jobs.match((error) => failure ??= error, (value) => cards = value);
    _forms.updateAll((_, previous) => _reconcile(previous, next));
    _forms.removeWhere((_, previous) => previous.scenarioId == null);
    final form = _reconcile(state, next);
    emit(
      CatalogState(
        catalogue: next,
        jobs: cards,
        failure: failure,
        scenarioId: form.scenarioId,
        answers: form.answers,
        tables: form.tables,
        professional: state.professional,
        needsAuthentication: state.needsAuthentication,
      ),
    );
  }

  void select(String id) {
    if (state.scenarioId == id) return;
    if (state.scenarioId case final previous?) _forms[previous] = state;
    final scenario = state.catalogue?.scenarios
        .where((scenario) => scenario.id == id)
        .firstOrNull;
    final previous = _forms[id];
    final form = previous == null
        ? null
        : _reconcile(previous, state.catalogue);
    emit(
      CatalogState(
        catalogue: state.catalogue,
        jobs: state.jobs,
        failure: state.failure,
        scenarioId: scenario?.id,
        answers:
            form?.answers ??
            _answers(
              scenario?.questions ?? [],
              const {},
              defaultBuiltIn:
                  _builtInRouteFor(scenario, state.catalogue) != null,
            ),
        tables: form?.tables ?? _tables(scenario, {}),
        loading: state.loading,
        professional: state.professional,
        needsAuthentication: state.needsAuthentication,
      ),
    );
  }

  void answer(String id, Object? value) {
    final answers = {...state.answers};
    if (value == null) {
      answers.remove(id);
    } else {
      answers[id] = value;
    }
    emit(
      CatalogState(
        catalogue: state.catalogue,
        jobs: state.jobs,
        failure: state.failure,
        scenarioId: state.scenarioId,
        answers: _answers(
          state.scenario?.questions ?? [],
          answers,
          defaultBuiltIn: state.builtInRoute != null,
        ),
        tables: state.tables,
        loading: state.loading,
        professional: state.professional,
        needsAuthentication: state.needsAuthentication,
      ),
    );
  }

  void cell(String tableId, int row, String id, Object? value) {
    final table = state.scenario?.tables
        .where((table) => table.id == tableId)
        .firstOrNull;
    final rows = state.tables[tableId];
    if (table == null || rows == null || row < 0 || row >= rows.length) return;
    final cells = {...rows[row]};
    if (value == null) {
      cells.remove(id);
    } else {
      cells[id] = value;
    }
    _formTables({
      ...state.tables,
      tableId: [
        for (var index = 0; index < rows.length; index++)
          index == row ? _answers(table.columns, cells) : rows[index],
      ],
    });
  }

  void changeRows(String tableId, int count) {
    final table = state.scenario?.tables
        .where((table) => table.id == tableId)
        .firstOrNull;
    final rows = state.tables[tableId];
    if (table == null ||
        rows == null ||
        table.fixedRows != null ||
        count < table.minimumRows) {
      return;
    }
    _formTables({
      ...state.tables,
      tableId: List.generate(
        count,
        (index) => index < rows.length ? rows[index] : {},
      ),
    });
  }

  void _formTables(Map<String, List<Map<String, Object>>> tables) => emit(
    CatalogState(
      catalogue: state.catalogue,
      jobs: state.jobs,
      failure: state.failure,
      loading: state.loading,
      scenarioId: state.scenarioId,
      answers: state.answers,
      tables: tables,
      professional: state.professional,
      needsAuthentication: state.needsAuthentication,
    ),
  );

  void role(bool professional) => emit(
    CatalogState(
      catalogue: state.catalogue,
      jobs: state.jobs,
      failure: state.failure,
      scenarioId: state.scenarioId,
      answers: state.answers,
      tables: state.tables,
      loading: state.loading,
      professional: professional,
      needsAuthentication: state.needsAuthentication,
    ),
  );
  void startOrder() {
    if (state.canStartOrder) protectedAction();
  }

  void protectedAction() => emit(
    CatalogState(
      catalogue: state.catalogue,
      jobs: state.jobs,
      failure: state.failure,
      scenarioId: state.scenarioId,
      answers: state.answers,
      tables: state.tables,
      loading: state.loading,
      professional: state.professional,
      needsAuthentication: true,
    ),
  );
  void dismissAuthentication() => emit(
    CatalogState(
      catalogue: state.catalogue,
      jobs: state.jobs,
      failure: state.failure,
      scenarioId: state.scenarioId,
      answers: state.answers,
      tables: state.tables,
      loading: state.loading,
      professional: state.professional,
    ),
  );
}
