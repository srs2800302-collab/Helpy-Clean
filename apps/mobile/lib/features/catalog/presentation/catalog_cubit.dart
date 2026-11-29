import 'package:flutter_bloc/flutter_bloc.dart';

import '../domain/catalog_repository.dart';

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
  CatalogCubit(this.repository, {this.allowRevisionSelection = false})
    : super(const CatalogState());
  final CatalogRepository repository;
  final bool allowRevisionSelection;
  final Map<String, CatalogState> _forms = {};
  int _request = 0;
  void clear() {
    _request++;
    _forms.clear();
    emit(const CatalogState());
  }

  Map<String, Object> _answers(
    List<PreviewQuestion> questions,
    Map<String, Object> previous,
  ) {
    final result = <String, Object>{};
    for (final question in questions) {
      if (!question.when.every(
        (condition) => result[condition.questionId] == condition.equals,
      )) {
        continue;
      }
      final value = previous[question.id];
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
        answers: form?.answers ?? const {},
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
        answers: _answers(state.scenario?.questions ?? [], answers),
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
