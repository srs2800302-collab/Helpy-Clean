import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'f4_catalog_test.dart' show MemoryCatalogue;
import 'catalog_navigation.dart';
import 'f4_independent_forms_test.dart' show config, label, question;

List<PreviewQuestion> fields() => [
  question('Toggle', 'boolean'),
  question('Text', 'text'),
  question('Number', 'integer'),
  question('Choice', 'choice', choices: [PreviewChoice('old', label('Old'))]),
  question('Size', 'dimensions'),
  question(
    'Conditional',
    'text',
    when: [const PreviewCondition('Toggle', true)],
  ),
];

void main() {
  test('F4-D01 required visible photo cannot be treated as attached', () async {
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        questions: [question('Toggle', 'boolean')],
        photos: [
          PreviewPhoto(
            'photo',
            label('Required photo'),
            1,
            1,
            ['image/webp'],
            [const PreviewCondition('Toggle', true)],
          ),
          PreviewPhoto('optional', label('Optional photo'), 0, 1, [
            'image/webp',
          ], []),
        ],
      );
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    cubit.answer('Toggle', false);
    expect(cubit.state.canStartOrder, isTrue);
    cubit.answer('Toggle', true);
    expect(cubit.state.canStartOrder, isFalse);
    cubit.startOrder();
    expect(cubit.state.needsAuthentication, isFalse);
  });

  test(
    'F4-D01 required visible questions and required table cells gate order',
    () async {
      final repo = MemoryCatalogue()
        ..value = config(
          1,
          questions: [
            question('Toggle', 'boolean'),
            question(
              'Dependent',
              'text',
              when: [const PreviewCondition('Toggle', true)],
            ),
          ],
          tables: [
            PreviewTable('table', label('Table'), 1, null, [
              question('Number', 'integer'),
            ], minimumRows: 1),
          ],
        );
      final cubit = CatalogCubit(repo);
      addTearDown(cubit.close);
      await cubit.refresh();
      cubit.select('scenario');
      expect(cubit.state.canStartOrder, isFalse);
      cubit.answer('Toggle', false);
      expect(cubit.state.canStartOrder, isFalse);
      cubit.cell('table', 0, 'Number', 2);
      expect(cubit.state.canStartOrder, isTrue);
      cubit.answer('Toggle', true);
      expect(cubit.state.canStartOrder, isFalse);
      cubit.answer('Dependent', 'filled');
      expect(cubit.state.canStartOrder, isTrue);
      cubit.changeRows('table', 2);
      expect(cubit.state.canStartOrder, isFalse);
      cubit.cell('table', 1, 'Number', 3);
      expect(cubit.state.canStartOrder, isTrue);
      cubit.startOrder();
      expect(cubit.state.needsAuthentication, isTrue);
    },
  );

  test('O-D03 all five answer types, boundaries and transitive conditions for form and row', () async {
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        questions: fields(),
        tables: [
          PreviewTable(
            'table',
            label('Table'),
            3,
            null,
            fields(),
            minimumRows: 2,
          ),
        ],
      );
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    final valid = <String, Object>{
      'Toggle': true,
      'Text': 'Text',
      'Number': 9007199254740991,
      'Choice': 'old',
      'Size': <num>[1.5, 2, 3],
      'Conditional': 'visible',
    };
    for (final entry in valid.entries) {
      cubit.answer(entry.key, entry.value);
      cubit.cell('table', 0, entry.key, entry.value);
    }
    expect(cubit.state.answers, valid);
    expect(cubit.state.tables['table']![0], valid);
    expect(cubit.state.tables['table']![1], isEmpty);
    cubit.answer('Toggle', false);
    cubit.cell('table', 0, 'Toggle', false);
    expect(cubit.state.answers.containsKey('Conditional'), false);
    expect(cubit.state.tables['table']![0].containsKey('Conditional'), false);
    final invalid = <String, List<Object>>{
      'Toggle': ['true', 1],
      'Text': ['', '  ', false],
      'Number': [0, -1, 1.5, 9007199254740992],
      'Choice': ['removed', true],
      'Size': [
        <num>[1, 2],
        <num>[1, 2, 0],
        <num>[1, double.nan, 2],
        '1x2x3',
      ],
    };
    for (final entry in invalid.entries) {
      for (final value in entry.value) {
        cubit.answer(entry.key, value);
        cubit.cell('table', 0, entry.key, value);
        expect(
          cubit.state.answers.containsKey(entry.key),
          false,
          reason: '${entry.key}: $value',
        );
        expect(cubit.state.tables['table']![0].containsKey(entry.key), false);
      }
    }
    cubit.answer('unknown', 'value');
    cubit.cell('table', 0, 'unknown', 'value');
    expect(cubit.state.answers, isEmpty);
    expect(cubit.state.tables['table']![0], isEmpty);
  });

  test('O-D03 refresh reconciles choices, types, removed fields/tables/scenarios and row bounds', () async {
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        questions: fields(),
        tables: [
          PreviewTable(
            'table',
            label('Table'),
            3,
            null,
            fields(),
            minimumRows: 2,
          ),
        ],
      );
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    cubit.answer('Choice', 'old');
    cubit.answer('Number', 7);
    cubit.cell('table', 0, 'Choice', 'old');
    cubit.cell('table', 0, 'Number', 8);
    cubit.changeRows('table', 1);
    expect(cubit.state.tables['table']!.length, 3);
    cubit.changeRows('table', 50);
    expect(cubit.state.tables['table']!.length, 50);
    final changed = [
      question(
        'Choice',
        'choice',
        choices: [PreviewChoice('new', label('New'))],
      ),
      question('Number', 'text'),
    ];
    repo.value = config(
      2,
      questions: changed,
      tables: [
        PreviewTable('table', label('Table'), 4, 4, changed, minimumRows: 4),
      ],
    );
    await cubit.refresh();
    expect(cubit.state.scenarioId, 'scenario');
    expect(cubit.state.answers, isEmpty);
    expect(cubit.state.tables['table']!.length, 4);
    expect(cubit.state.tables['table']!.every((row) => row.isEmpty), true);
    cubit.changeRows('table', 5);
    expect(cubit.state.tables['table']!.length, 4);
    repo.value = config(
      3,
      tables: [
        PreviewTable('table', label('Table'), 6, null, changed, minimumRows: 6),
      ],
    );
    await cubit.refresh();
    expect(cubit.state.tables['table']!.length, 6);
    repo.value = config(4);
    await cubit.refresh();
    expect(cubit.state.tables, isEmpty);
    repo.value = const PublicCatalogue(
      'catalog:5',
      'catalog',
      5,
      1,
      [],
      [],
      [],
    );
    await cubit.refresh();
    expect(cubit.state.scenario, isNull);
    expect(cubit.state.answers, isEmpty);
    expect(cubit.state.tables, isEmpty);
    cubit.select('missing');
    expect(cubit.state.scenarioId, isNull);
  });

  test('O-D03 row conditions never read top-level answers and keep separate row state', () async {
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        questions: fields(),
        tables: [
          PreviewTable(
            'table',
            label('Table'),
            2,
            null,
            fields(),
            minimumRows: 0,
          ),
        ],
      );
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    cubit.answer('Toggle', true);
    cubit.cell('table', 0, 'Conditional', 'hidden');
    expect(cubit.state.tables['table']![0], isEmpty);
    cubit.cell('table', 1, 'Toggle', true);
    cubit.cell('table', 1, 'Conditional', 'row 2');
    expect(cubit.state.tables['table']![0], isEmpty);
    expect(cubit.state.tables['table']![1]['Conditional'], 'row 2');
    cubit.cell('table', 1, 'Toggle', false);
    expect(cubit.state.tables['table']![1].containsKey('Conditional'), false);
    cubit.changeRows('table', 0);
    expect(cubit.state.tables['table'], isEmpty);
    cubit.changeRows('table', 1);
    expect(cubit.state.tables['table']![0], isEmpty);
  });

  test('F4 editing, role change and authentication do not cancel refresh or resurrect old values', () async {
    final repo = MemoryCatalogue()..value = config(1, questions: fields());
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    final delayed = Completer<Either<CatalogFailure, PublicCatalogue?>>();
    repo.queue.add(delayed);
    final refresh = cubit.refresh();
    cubit.answer('Text', 'during request');
    cubit.role(true);
    cubit.protectedAction();
    expect(cubit.state.loading, true);
    expect(cubit.state.needsAuthentication, true);
    delayed.complete(Right(config(2, questions: fields())));
    await refresh;
    expect(cubit.state.answers['Text'], 'during request');
    expect(cubit.state.professional, true);
    expect(cubit.state.needsAuthentication, true);
  });

  testWidgets(
    'F4 related categories, routes, descriptions, conditional photos/stops remain an anonymous preview',
    (tester) async {
      SharedPreferences.setMockInitialValues({
        SharedPreferencesLanguage.key: 'en',
      });
      final resources = wire.FoundationCatalog.fromJson(
        jsonDecode(
          (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
        ),
      );
      final source = PreviewScenario(
        id: 'source',
        entityId: 'source-entity',
        categoryId: 'category',
        category: label('Category'),
        service: label('Source service'),
        label: label('Source action'),
        description: label('Source description'),
        formId: 'source-form',
        linkedCategories: ['related', 'empty'],
        questions: [question('Toggle', 'boolean')],
        photos: [
          PreviewPhoto(
            'photo',
            label('Photo prompt'),
            1,
            2,
            ['image/webp'],
            [const PreviewCondition('Toggle', true)],
          ),
          PreviewPhoto(
            'photo-second',
            label('Second photo'),
            2,
            2,
            ['image/webp'],
            [const PreviewCondition('Toggle', true)],
          ),
          PreviewPhoto(
            'photo-additional',
            label('Additional photo'),
            2,
            3,
            ['image/webp'],
            [const PreviewCondition('Toggle', true)],
          ),
        ],
        tables: [],
        stops: [
          PreviewStop(label('Stop warning'), [
            const PreviewCondition('Toggle', true),
          ]),
        ],
        routes: [
          PreviewRoute('related-scenario', [
            const PreviewCondition('Toggle', true),
          ]),
        ],
      );
      final related = PreviewScenario(
        id: 'related-scenario',
        entityId: 'related-entity',
        categoryId: 'related',
        category: label('Related category'),
        service: label('Related service'),
        label: label('Related action'),
        description: label('Related description'),
        formId: 'related-form',
        linkedCategories: [],
        questions: [],
        photos: [],
        tables: [],
        stops: [],
        routes: [],
      );
      final repo = MemoryCatalogue()
        ..value = PublicCatalogue(
          'catalog:1',
          'catalog',
          1,
          1,
          [source, related],
          [],
          [
            PublicCategory(
              'category',
              label('Category'),
              label('Category description'),
            ),
            PublicCategory(
              'related',
              label('Related category'),
              label('Category description'),
            ),
            PublicCategory(
              'empty',
              label('Empty related category'),
              label('Category description'),
            ),
          ],
        );
      final cubit = CatalogCubit(repo),
          language = LanguageCubit(await SharedPreferencesLanguage.open());
      await tester.pumpWidget(
        HelpyApp(
          catalog: resources,
          languageCubit: language,
          catalogCubit: cubit,
        ),
      );
      await tester.pumpAndSettle();
      await openFirstForm(tester);
      await tester.scrollUntilVisible(find.text('Source description'), 150);
      expect(find.text('Source description'), findsOneWidget);
      expect(find.text('Photo prompt'), findsNothing);
      expect(find.text('Stop warning'), findsNothing);
      await tester.scrollUntilVisible(
        find.text('Empty related category').last,
        150,
      );
      expect(find.text('Empty related category'), findsWidgets);
      cubit.answer('Toggle', true);
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Photo prompt'), -150);
      await tester.ensureVisible(find.text('Photo prompt'));
      expect(
        find.text(
          '${resources.ui(wire.Language.en, wire.UiKey.minimum)}: 1 · ${resources.ui(wire.Language.en, wire.UiKey.maximum)}: 2 · ${resources.ui(wire.Language.en, wire.UiKey.requiredField)}',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('WEBP'), findsNothing);
      final requiredLabel = resources.ui(
        wire.Language.en,
        wire.UiKey.requiredPhotos,
      );
      final photosLabel = resources.ui(wire.Language.en, wire.UiKey.photos);
      expect(find.text('$photosLabel · $requiredLabel: 5'), findsOneWidget);
      expect(find.text('Second photo'), findsOneWidget);
      expect(find.text('Additional photo'), findsOneWidget);
      expect(
        find.byKey(const PageStorageKey('additional-photo-requirements')),
        findsNothing,
      );
      final requirement = cubit.state.scenario!.photos.first;
      expect(requirement.minimum, 1);
      expect(requirement.maximum, 2);
      expect(requirement.formats, ['image/webp']);
      await tester.tap(find.text('Photo prompt'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          resources.ui(wire.Language.en, wire.UiKey.registrationRequired),
        ),
        findsOneWidget,
      );
      await tester.tap(
        find.text(resources.ui(wire.Language.en, wire.UiKey.cancel)),
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(
        find.text(resources.ui(wire.Language.en, wire.UiKey.selectService)),
      );
      await tester.pumpAndSettle();
      expect(find.text('Stop warning'), findsOneWidget);
      expect(cubit.state.canStartOrder, isFalse);
      cubit.startOrder();
      expect(cubit.state.needsAuthentication, isFalse);
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('submit-order')),
        150,
      );
      expect(
        tester
            .widget<FilledButton>(find.byKey(const ValueKey('submit-order')))
            .onPressed,
        isNull,
      );
      await tester.ensureVisible(
        find.text(resources.ui(wire.Language.en, wire.UiKey.selectService)),
      );
      await tester.pumpAndSettle();
      await tester.tap(
        find.text(resources.ui(wire.Language.en, wire.UiKey.selectService)),
      );
      await tester.pumpAndSettle();
      expect(cubit.state.scenarioId, 'related-scenario');
      expect(cubit.state.canStartOrder, isTrue);
      expect(cubit.state.answers, isEmpty);
      expect(find.text('Related description'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  for (final source in wire.Language.values) {
    for (final target in wire.Language.values.where(
      (locale) => locale != source,
    )) {
      testWidgets(
        'F4 typed preview and dimensions ${source.name} to ${target.name} preserve input',
        (tester) async {
          tester.view.physicalSize = const Size(1000, 2600);
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          SharedPreferences.setMockInitialValues({
            SharedPreferencesLanguage.key: source.name,
          });
          final resources = wire.FoundationCatalog.fromJson(
            jsonDecode(
              (await tester.runAsync(
                () => rootBundle.loadString(catalogAsset),
              ))!,
            ),
          );
          final repo = MemoryCatalogue()
            ..value = config(
              1,
              questions: fields(),
              tables: [
                PreviewTable(
                  'table',
                  label('Table'),
                  1,
                  null,
                  fields(),
                  minimumRows: 1,
                ),
              ],
            );
          final cubit = CatalogCubit(repo),
              language = LanguageCubit(await SharedPreferencesLanguage.open());
          await tester.pumpWidget(
            HelpyApp(
              catalog: resources,
              languageCubit: language,
              catalogCubit: cubit,
            ),
          );
          await tester.pumpAndSettle();
          await openFirstForm(tester);
          expect(find.text('Description'), findsWidgets);
          expect(find.text('Text *'), findsOneWidget);
          final dimensions = find.byWidgetPredicate(
            (widget) =>
                widget is TextField &&
                [wire.UiKey.width, wire.UiKey.height, wire.UiKey.depth]
                    .map((key) => resources.ui(source, key))
                    .contains(widget.decoration?.labelText),
          );
          expect(dimensions, findsNWidgets(3));
          for (var index = 0; index < 3; index++) {
            await tester.enterText(dimensions.at(index), '${index + 1}.5');
          }
          expect(cubit.state.answers['Size'], [1.5, 2.5, 3.5]);
          await tester.tap(find.text('Table'));
          await tester.pumpAndSettle();
          expect(find.byKey(const ValueKey('boolean-yes')), findsNWidgets(2));
          expect(
            find.byType(DropdownButtonFormField<String>),
            findsNWidgets(2),
          );
          expect(find.text('Conditional / 1 *'), findsNothing);
          await tester.tap(find.byKey(const ValueKey('boolean-yes')).last);
          await tester.pumpAndSettle();
          expect(find.text('Conditional / 1 *'), findsOneWidget);
          await tester.tap(find.byKey(const ValueKey('language-menu')));
          await tester.pumpAndSettle();
          await tester.tap(find.byKey(ValueKey(target.name)));
          await tester.pumpAndSettle();
          expect(
            find.text(resources.ui(target, wire.UiKey.orderForm)),
            findsOneWidget,
          );
          expect(
            find.text(resources.ui(target, wire.UiKey.width)),
            findsNWidgets(2),
          );
          expect(cubit.state.answers['Size'], [1.5, 2.5, 3.5]);
          expect(cubit.state.tables['table']![0]['Toggle'], true);
          repo.value = config(
            2,
            questions: [
              question(
                'Choice',
                'choice',
                choices: [PreviewChoice('new', label('New'))],
              ),
            ],
          );
          cubit.answer('Choice', 'old');
          await cubit.refresh();
          await tester.pumpAndSettle();
          expect(cubit.state.answers.containsKey('Choice'), false);
          expect(tester.takeException(), isNull);
        },
      );
    }
  }
}
