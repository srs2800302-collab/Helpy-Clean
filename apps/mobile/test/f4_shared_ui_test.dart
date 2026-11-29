import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/shared_dependencies.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_mapper.dart';
import 'package:helpy_mobile/features/catalog/data/preview_catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';

import 'catalog_navigation.dart';

Map<String, Object?> projection(int version, int sequence) {
  Map<String, Object?> question(
    String id,
    String kind, {
    List<Object?>? when,
  }) => {
    'id': id,
    'textId': id,
    'kind': kind,
    'required': true,
    if (kind == 'choice')
      'choices': [
        {'id': 'a', 'textId': 'option'},
      ],
    'when': ?when,
  };
  final fields = [
    question('toggle', 'boolean'),
    question('number', 'integer'),
    question('choice', 'choice'),
    question('text', 'text'),
    question('size', 'dimensions'),
    question(
      'dependent',
      'text',
      when: [
        {'questionId': 'toggle', 'equals': true},
      ],
    ),
  ];
  return {
    'key': 'catalog:$version',
    'id': 'catalog',
    'version': version,
    'sequence': sequence,
    'texts': [
      for (final id in [
        'category',
        'description',
        'entity',
        'scenario',
        'toggle',
        'number',
        'choice',
        'option',
        'text',
        'size',
        'dependent',
        'table',
      ])
        {
          'id': id,
          'editions': {'th': 'TH $id', 'ru': 'RU $id', 'en': 'EN $id'},
        },
    ],
    'categories': [
      {
        'id': 'category',
        'title': 'category',
        'description': 'description',
        'architecture': 'structured',
        'enabled': true,
        'order': 0,
      },
    ],
    'entities': [
      {
        'id': 'entity',
        'categoryId': 'category',
        'title': 'entity',
        'description': 'description',
        'enabled': true,
        'order': 0,
        'scenarioIds': ['scenario'],
      },
    ],
    'scenarios': [
      {
        'id': 'scenario',
        'entityId': 'entity',
        'action': 'service',
        'title': 'scenario',
        'form': {
          'id': 'form',
          'questions': fields,
          'photos': <Object?>[],
          'tables': [
            {
              'id': 'table',
              'textId': 'table',
              'initialRows': 1,
              'minimumRows': 1,
              'columns': fields,
            },
          ],
          'routes': <Object?>[],
          'stops': <Object?>[],
          'linkedCategories': <String>[],
        },
      },
    ],
    'blocks': [],
    'bindings': [],
  };
}

class MemoryLanguage implements LanguagePreference {
  wire.Language? value;
  @override
  Either<PreferenceFailure, wire.Language?> read() => Right(value);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async {
    value = language;
    return const Right(unit);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late wire.FoundationCatalog resources;
  setUpAll(() async {
    const supplied = String.fromEnvironment('HELPY_TEST_CATALOG');
    resources = wire.FoundationCatalog.fromJson(
      jsonDecode(
        supplied.isEmpty
            ? await rootBundle.loadString(catalogAsset)
            : utf8.decode(base64Decode(supplied)),
      ),
    );
  });
  test('R11 one typed mapping; stale messages and bad references cannot replace a display snapshot', () async {
    final source = projection(2, 3),
        dto = wire.CatalogProjection.fromJson(source),
        expected = mapCatalogue(dto);
    final repo = PreviewCatalogRepository()..replace(source, 1);
    final cubit = CatalogCubit(repo, allowRevisionSelection: true);
    addTearDown(cubit.close);
    await cubit.refresh();
    expect(
      cubit.state.catalogue!.scenarios.first.questions.map((item) => item.kind),
      expected.scenarios.first.questions.map((item) => item.kind),
    );
    expect(() => repo.replace(projection(2, 2), 2), throwsFormatException);
    expect(() => repo.replace(source, 1), throwsFormatException);
    final duplicate = projection(3, 1);
    final scenarios = duplicate['scenarios']! as List<Object?>;
    final form =
        (scenarios.first! as Map<String, Object?>)['form']!
            as Map<String, Object?>;
    final questions = form['questions']! as List<Map<String, Object?>>;
    questions.add(questions.first);
    expect(() => repo.replace(duplicate, 2), throwsFormatException);
    repo.replace(projection(1, 1), 3);
    await cubit.refresh();
    expect(cubit.state.catalogue!.version, 1);
    final invalid = projection(3, 1);
    (invalid['entities']! as List).clear();
    expect(() => repo.replace(invalid, 4), throwsStateError);
    await cubit.refresh();
    expect(cubit.state.catalogue!.version, 1);
    expect((await repo.jobs()).getOrElse((_) => []), isEmpty);
    repo.clear(5);
    cubit.clear();
    expect(cubit.state.catalogue, isNull);
    expect(cubit.state.answers, isEmpty);
    expect(cubit.state.tables, isEmpty);
    expect(
      (await repo.catalogue()).getOrElse(
        (_) => throw StateError('clear failed'),
      ),
      isNull,
    );
  });

  test('Third O-D04 Android/Web mapper rejects malformed display references and condition types without replacing last success', () async {
    final mutations = <void Function(Map<String, Object?>)>[
      (value) => value['key'] = 'wrong:2',
      (value) => (value['categories'] as List).first['order'] = -1,
      (value) => (value['entities'] as List).first['categoryId'] = 'missing',
      (value) => (value['entities'] as List).first['scenarioIds'] = ['missing'],
      (value) => (value['scenarios'] as List).first['entityId'] = 'missing',
      (value) => (value['scenarios'] as List).first['action'] = '',
      (value) => (value['scenarios'] as List).first['form']['id'] = '',
      (value) =>
          (value['scenarios'] as List).first['form']['questions'][0]['when'] = [
            {'questionId': 'toggle', 'equals': true},
          ],
      (value) =>
          (value['scenarios'] as List).first['form']['questions'][5]['when'] = [
            {'questionId': 'toggle', 'equals': 'wrong type'},
          ],
      (value) =>
          (value['scenarios'] as List).first['form']['tables'][0]['columns'] =
              <Object?>[],
      (value) =>
          (value['scenarios'] as List).first['form']['linkedCategories'] = [
            'missing',
          ],
      (value) => (value['scenarios'] as List).first['form']['photos'] = [
        {
          'id': 'photo',
          'textId': 'text',
          'minimum': 1,
          'formats': ['text/plain'],
        },
      ],
      (value) => (value['scenarios'] as List).first['form']['routes'] = [
        {
          'id': 'route',
          'when': <Object?>[],
          'target': {
            'categoryId': 'missing',
            'entityId': 'entity',
            'scenarioId': 'scenario',
          },
        },
      ],
      (value) => (value['scenarios'] as List).first['form']['stops'] = [
        {
          'id': 'stop',
          'textId': 'text',
          'when': [
            {'questionId': 'missing', 'equals': true},
          ],
        },
      ],
      (value) {
        value['blocks'] = [
          {
            'id': 'block',
            'revision': 1,
            'textId': 'text',
            'enabled': true,
            'roles': ['client'],
          },
        ];
        value['bindings'] = [
          {
            'id': 'binding',
            'blockId': 'block',
            'blockRevision': 1,
            'role': 'client',
            'categoryId': 'missing',
            'order': 0,
          },
        ];
      },
    ];
    final repository = PreviewCatalogRepository()..replace(projection(1, 1), 1);
    for (final mutate in mutations) {
      final value = projection(2, 1);
      mutate(value);
      expect(
        () => repository.replace(value, 2),
        throwsA(anyOf(isA<FormatException>(), isA<StateError>())),
      );
      expect((await repository.catalogue()).getOrElse((_) => null)!.version, 1);
    }
  });

  for (final width in [320.0, 390.0]) {
    testWidgets(
      'R11 shared Android/Web form at $width retains navigation, types and all six language directions',
      (tester) async {
        tester.view.physicalSize = Size(width, width == 320 ? 568 : 844);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final repo = PreviewCatalogRepository()..replace(projection(1, 1), 1),
            cubit = CatalogCubit(repo, allowRevisionSelection: true),
            language = LanguageCubit(MemoryLanguage());
        await tester.pumpWidget(
          HelpyApp(
            catalog: resources,
            languageCubit: language,
            catalogCubit: cubit,
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byType(TextField), findsNothing);
        expect(find.text('EN entity'), findsNothing);
        await openFirstForm(tester);
        expect(cubit.state.answers.containsKey('toggle'), false);
        await tester.tap(find.byKey(const ValueKey('boolean-no')).first);
        await tester.pumpAndSettle();
        expect(cubit.state.answers['toggle'], false);
        await tester.tap(find.byKey(const ValueKey('boolean-yes')).first);
        await tester.pumpAndSettle();
        cubit.answer('dependent', 'retained');
        cubit.answer('number', 3);
        cubit.answer('choice', 'a');
        cubit.answer('text', 'answer');
        cubit.answer('size', <num>[1, 2, 3]);
        cubit.cell('table', 0, 'toggle', true);
        cubit.cell('table', 0, 'dependent', 'row');
        for (final source in wire.Language.values) {
          for (final target in wire.Language.values.where(
            (item) => item != source,
          )) {
            await language.select(source);
            await tester.pumpAndSettle();
            await tester.tap(find.byKey(const ValueKey('language-menu')));
            await tester.pumpAndSettle();
            await tester.tap(find.byKey(ValueKey(target.name)));
            await tester.pumpAndSettle();
            expect(cubit.state.answers['dependent'], 'retained');
            expect(cubit.state.tables['table']![0]['dependent'], 'row');
            expect(
              find.text(resources.ui(target, wire.UiKey.orderForm)),
              findsOneWidget,
            );
            expect(tester.takeException(), isNull);
          }
        }
        await returnHome(tester);
        await openFirstForm(tester);
        expect(cubit.state.answers['text'], 'answer');
        cubit.answer('toggle', false);
        cubit.cell('table', 0, 'toggle', false);
        await tester.pumpAndSettle();
        expect(cubit.state.answers.containsKey('dependent'), false);
        expect(cubit.state.tables['table']![0].containsKey('dependent'), false);
        repo.replace(projection(1, 2), 2);
        await cubit.refresh();
        await tester.pumpAndSettle();
        expect(cubit.state.answers['size'], [1, 2, 3]);
        expect(tester.takeException(), isNull);
        await returnHome(tester);
        await selectMaster(tester);
        expect(cubit.state.professional, true);
        expect(navigationItem('category-'), findsNothing);
        expect(find.byType(TextField), findsNothing);
      },
    );
  }
}
