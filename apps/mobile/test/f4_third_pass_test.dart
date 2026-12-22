import 'catalog_navigation.dart';
import 'f4_catalog_fixture.dart';

import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';

LocalizedLabel label(String value) => LocalizedLabel(value, value, value);

class MemoryLanguage implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.en);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

PreviewScenario scenario(
  String id, {
  String? target,
  bool fields = true,
  String? formId,
}) => PreviewScenario(
  id: id,
  entityId: 'entity-$id',
  categoryId: 'category-$id',
  category: label('Category $id'),
  service: label('Service $id'),
  label: label('Scenario $id'),
  description: label('Description $id'),
  formId: formId ?? 'form-$id',
  linkedCategories: target == null ? [] : ['category-$target'],
  questions: fields
      ? [
          PreviewQuestion(
            id: 'answer-$id',
            label: label('Answer $id'),
            kind: 'text',
            required: true,
            choices: [],
            when: [],
          ),
        ]
      : [],
  photos: [],
  stops: [],
  tables: [
    PreviewTable('table-$id', label('Table $id'), 1, null, [
      PreviewQuestion(
        id: 'cell-$id',
        label: label('Cell $id'),
        kind: 'text',
        required: false,
        choices: [],
        when: [],
      ),
    ], minimumRows: 1),
  ],
  routes: target == null ? [] : [PreviewRoute(target, [])],
);

PublicCatalogue configuration({
  int version = 1,
  bool fields = true,
  bool replaceForm = false,
  bool removeFirst = false,
  String catalogId = 'catalog',
}) => PublicCatalogue(
  '$catalogId:$version',
  catalogId,
  version,
  1,
  [
    if (!removeFirst)
      scenario(
        'first',
        target: 'second',
        fields: fields,
        formId: replaceForm ? 'replaced' : null,
      ),
    scenario('second', target: 'third'),
    scenario('third'),
  ],
  [
    for (final role in ['client', 'master']) ...[
      PublicInformation(
        'general-$role',
        label('General $role'),
        role,
        null,
        null,
        null,
      ),
      PublicInformation(
        'category-$role',
        label('Category rules $role'),
        role,
        'category-first',
        null,
        null,
      ),
      PublicInformation(
        'entity-$role',
        label('Service rules $role'),
        role,
        null,
        'entity-first',
        null,
      ),
      PublicInformation(
        'scenario-$role',
        label('Specific form $role'),
        role,
        'category-first',
        'entity-first',
        'first',
      ),
    ],
  ],
  [
    for (final id in ['first', 'second', 'third'])
      PublicCategory(
        'category-$id',
        label('Category $id'),
        label('Description'),
      ),
  ],
);

class Repository implements CatalogRepository {
  PublicCatalogue? config = configuration();
  CatalogFailure? jobsFailure;
  List<PublicJob> publicJobs = [
    PublicJob('independent-job', 100, 'catalog:1', '1000', 'District, Street', [
      label('Independent public job'),
    ]),
  ];
  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async =>
      Right(config);
  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async =>
      jobsFailure == null ? Right(List.of(publicJobs)) : Left(jobsFailure!);
}

void main() {
  late wire.FoundationCatalog resources;
  setUpAll(() async {
    resources = await loadF4Catalog(
      'packages/helpy_contracts/src/catalog.json',
    );
  });
  String ui(wire.UiKey key) => resources.ui(wire.Language.en, key);
  Future<({CatalogCubit cubit, LanguageCubit language})> mount(
    WidgetTester tester,
    Repository repository,
    double width, {
    bool preview = false,
  }) async {
    tester.view.physicalSize = Size(width, width == 320 ? 568 : 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final cubit = CatalogCubit(repository, allowRevisionSelection: preview),
        language = LanguageCubit(MemoryLanguage());
    await tester.pumpWidget(
      HelpyApp(
        catalog: resources,
        languageCubit: language,
        catalogCubit: cubit,
      ),
    );
    await tester.pumpAndSettle();
    return (cubit: cubit, language: language);
  }

  Future<void> openForm(WidgetTester tester) => openFirstForm(tester);

  Future<void> back(WidgetTester tester) async {
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  // RE-03: a pull must be held at the armed threshold before release.
  Future<void> refreshPublicJob(WidgetTester tester) async {
    final list = find.byType(ListView).last;
    final gesture = await tester.startGesture(
      tester.getTopLeft(list) + const Offset(40, 40),
    );
    await gesture.moveBy(const Offset(0, 180));
    await tester.pump();
    await gesture.moveBy(const Offset(0, 180));
    await tester.pump(const Duration(milliseconds: 300));
    await gesture.up();
    await tester.pumpAndSettle();
  }

  for (final width in [320.0, 390.0]) {
    testWidgets(
      'Third M01/O-D05 route Back restores form, answers and tables at $width',
      (tester) async {
        final app = await mount(tester, Repository(), width);
        await openForm(tester);
        await tester.enterText(
          find.byType(TextFormField).first,
          'retained answer',
        );
        app.cubit.cell('table-first', 0, 'cell-first', 'retained row');
        app.cubit.changeRows('table-first', 3);
        await tap(tester, find.text(ui(wire.UiKey.selectService)));
        expect(app.cubit.state.scenarioId, 'second');
        await back(tester);
        expect(app.cubit.state.scenarioId, 'first');
        expect(app.cubit.state.answers['answer-first'], 'retained answer');
        expect(app.cubit.state.tables['table-first']!.length, 3);
        expect(
          app.cubit.state.tables['table-first']![0]['cell-first'],
          'retained row',
        );
        expect(find.text(ui(wire.UiKey.orderForm)), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
    for (final professional in [false, true]) {
      testWidgets(
        'Third M02/O-D06 removed public job cannot remain actionable role=$professional at $width',
        (tester) async {
          final repository = Repository();
          await mount(tester, repository, width);
          if (professional) {
            await selectMaster(tester);
          } else {
            await tap(tester, find.byKey(const ValueKey('open-jobs')));
          }
          await tap(tester, find.text('Independent public job'));
          expect(find.text('independent-job'), findsOneWidget);
          repository.publicJobs = [];
          await refreshPublicJob(tester);
          expect(find.text(ui(wire.UiKey.respond)), findsNothing);
          expect(find.text(ui(wire.UiKey.noJobs)), findsOneWidget);
          expect(tester.takeException(), isNull);
        },
      );
    }
    testWidgets(
      'Third M03/O-D07 home information never inherits form context at $width',
      (tester) async {
        final app = await mount(tester, Repository(), width, preview: true);
        await openForm(tester);
        app.cubit.answer('answer-first', 'still retained');
        await tap(tester, find.byKey(const ValueKey('service-information')));
        for (final text in [
          'General client',
          'Category rules client',
          'Service rules client',
          'Specific form client',
        ]) {
          expect(find.text(text), findsOneWidget);
        }
        await back(tester);
        await returnHome(tester);
        await tap(tester, find.byKey(const ValueKey('settings')));
        await tap(tester, find.byKey(const ValueKey('general-information')));
        expect(find.text('General client'), findsOneWidget);
        expect(find.text('Specific form client'), findsNothing);
        expect(find.text('Category rules client'), findsNothing);
        expect(find.text('Service rules client'), findsNothing);
        expect(app.cubit.state.answers['answer-first'], 'still retained');
        await returnHome(tester);
        await selectMaster(tester);
        expect(find.byKey(const ValueKey('general-information')), findsNothing);
        await tap(tester, find.byKey(const ValueKey('settings')));
        await tap(tester, find.byKey(const ValueKey('general-information')));
        expect(find.text('General master'), findsOneWidget);
        expect(find.text('General client'), findsNothing);
        expect(find.text('Specific form master'), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final linkedCategory in [false, true]) {
    testWidgets(
      'Third O-D05 nested navigation, six language directions and cached form reconciliation linked=$linkedCategory',
      (tester) async {
        final app = await mount(tester, Repository(), 390);
        final repository = app.cubit.repository as Repository;
        await openForm(tester);
        app.cubit.answer('answer-first', 'first');
        app.cubit.cell('table-first', 0, 'cell-first', 'first row');
        await tap(
          tester,
          linkedCategory
              ? find.text('Service second / Scenario second')
              : find.text(ui(wire.UiKey.selectService)),
        );
        app.cubit.answer('answer-second', 'second');
        app.cubit.cell('table-second', 0, 'cell-second', 'second row');
        await tap(tester, find.text(ui(wire.UiKey.selectService)));
        expect(app.cubit.state.scenarioId, 'third');
        for (final from in wire.Language.values) {
          for (final to in wire.Language.values.where((item) => item != from)) {
            await app.language.select(from);
            await app.language.select(to);
            await tester.pumpAndSettle();
            expect(app.cubit.state.scenarioId, 'third');
            expect(tester.takeException(), isNull);
          }
        }
        repository.config = configuration(version: 2, fields: false);
        await app.cubit.refresh();
        await tester.pumpAndSettle();
        await back(tester);
        expect(app.cubit.state.scenarioId, 'second');
        expect(app.cubit.state.answers['answer-second'], 'second');
        expect(
          app.cubit.state.tables['table-second']![0]['cell-second'],
          'second row',
        );
        await back(tester);
        expect(app.cubit.state.scenarioId, 'first');
        expect(app.cubit.state.answers, isEmpty);
        expect(
          app.cubit.state.tables['table-first']![0]['cell-first'],
          'first row',
        );
        repository.config = configuration(version: 3);
        await app.cubit.refresh();
        expect(app.cubit.state.answers, isEmpty);
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final professional in [false, true]) {
    testWidgets(
      'Third O-D06 changed details, failed refresh, retry, foreground and return role=$professional',
      (tester) async {
        final app = await mount(tester, Repository(), 390);
        final source = app.cubit.repository as Repository;
        if (professional) {
          await selectMaster(tester);
        } else {
          await tap(tester, find.byKey(const ValueKey('open-jobs')));
        }
        await tap(tester, find.text('Independent public job'));
        source.publicJobs = [
          PublicJob(
            'independent-job',
            200,
            'catalog:2',
            '2000',
            'New district',
            [label('Changed service')],
          ),
        ];
        await refreshPublicJob(tester);
        expect(find.text('2000 THB'), findsOneWidget);
        expect(find.text('New district'), findsOneWidget);
        expect(find.text('Changed service'), findsOneWidget);
        source.jobsFailure = CatalogFailure.network;
        source.publicJobs = [];
        await refreshPublicJob(tester);
        expect(find.byKey(const ValueKey('transport-error')), findsOneWidget);
        expect(find.text('2000 THB'), findsOneWidget);
        source.jobsFailure = null;
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(find.text(ui(wire.UiKey.respond)), findsNothing);
        expect(find.byKey(const ValueKey('transport-error')), findsNothing);
        await back(tester);
        expect(find.text('Changed service'), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final replacement in ['form', 'scenario', 'catalogue']) {
    test(
      'Third O-D05 cached state cannot resurrect after $replacement replacement or clear',
      () async {
        final cubit = CatalogCubit(Repository());
        addTearDown(cubit.close);
        final source = cubit.repository as Repository;
        await cubit.refresh();
        cubit.select('first');
        cubit.answer('answer-first', 'obsolete');
        cubit.cell('table-first', 0, 'cell-first', 'obsolete row');
        cubit.select('second');
        source.config = configuration(
          version: 2,
          replaceForm: replacement == 'form',
          removeFirst: replacement == 'scenario',
          catalogId: replacement == 'catalogue' ? 'replacement' : 'catalog',
        );
        await cubit.refresh();
        cubit.select('first');
        expect(cubit.state.answers, isEmpty);
        expect(
          cubit.state.tables.values
              .expand((rows) => rows)
              .every((row) => !row.containsValue('obsolete row')),
          true,
        );
        source.config = configuration(version: 3);
        await cubit.refresh();
        cubit.select('first');
        expect(cubit.state.answers, isEmpty);
        cubit.clear();
        source.config = configuration(version: 4);
        await cubit.refresh();
        cubit.select('first');
        expect(cubit.state.answers, isEmpty);
      },
    );
  }
}
