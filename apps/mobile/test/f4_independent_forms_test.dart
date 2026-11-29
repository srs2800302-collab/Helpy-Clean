import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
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

LocalizedLabel label(String value) => LocalizedLabel(value, value, value);

PreviewQuestion question(
  String id,
  String kind, {
  List<PreviewChoice> choices = const [],
  List<PreviewCondition> when = const [],
}) => PreviewQuestion(
  id: id,
  label: label(id),
  kind: kind,
  required: true,
  choices: choices,
  when: when,
);

PublicCatalogue config(
  int version, {
  List<PreviewQuestion> questions = const [],
  List<PreviewTable> tables = const [],
  List<PreviewPhoto> photos = const [],
}) => PublicCatalogue(
  'catalog:$version',
  'catalog',
  version,
  1,
  [
    PreviewScenario(
      id: 'scenario',
      entityId: 'entity',
      categoryId: 'category',
      category: label('Category'),
      service: label('Service'),
      label: label('Action'),
      description: label('Description'),
      formId: 'form',
      linkedCategories: [],
      questions: questions,
      photos: photos,
      tables: tables,
      stops: [],
      routes: [],
    ),
  ],
  [],
  [PublicCategory('category', label('Category'), label('Description'))],
);

void main() {
  test('O-D03 removed choice must not survive catalogue revision', () async {
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        questions: [
          question(
            'choice',
            'choice',
            choices: [PreviewChoice('old', label('Old'))],
          ),
        ],
      );
    final cubit = CatalogCubit(repo);
    addTearDown(cubit.close);
    await cubit.refresh();
    cubit.select('scenario');
    cubit.answer('choice', 'old');
    repo.value = config(
      2,
      questions: [
        question(
          'choice',
          'choice',
          choices: [PreviewChoice('new', label('New'))],
        ),
      ],
    );
    await cubit.refresh();
    expect(cubit.state.catalogue?.version, 2);
    expect(
      cubit.state.answers['choice'],
      isNot('old'),
      reason: 'Removed choice cannot remain an active form answer',
    );
  });

  testWidgets('O-D03 table respects column types and conditional visibility', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1000, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    SharedPreferences.setMockInitialValues({
      SharedPreferencesLanguage.key: 'en',
    });
    final resources = wire.FoundationCatalog.fromJson(
      jsonDecode(
        (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
      ),
    );
    final repo = MemoryCatalogue()
      ..value = config(
        1,
        tables: [
          PreviewTable('table', label('Test table'), 1, 1, [
            question('Toggle', 'boolean'),
            question(
              'Conditional',
              'text',
              when: [const PreviewCondition('Toggle', true)],
            ),
            question(
              'Option',
              'choice',
              choices: [PreviewChoice('a', label('A'))],
            ),
          ], minimumRows: 1),
        ],
      );
    final cubit = CatalogCubit(repo);
    final language = LanguageCubit(await SharedPreferencesLanguage.open());
    await tester.pumpWidget(
      HelpyApp(
        catalog: resources,
        languageCubit: language,
        catalogCubit: cubit,
      ),
    );
    await tester.pumpAndSettle();
    await openFirstForm(tester);
    await tester.scrollUntilVisible(find.text('Test table'), 150);
    await tester.tap(find.text('Test table'));
    await tester.pumpAndSettle();
    final hidden = find.byWidgetPredicate(
      (widget) =>
          widget is TextField &&
          (widget.decoration?.labelText ?? '').contains('Conditional'),
    );
    final checkboxes = find
        .byKey(const ValueKey('boolean-yes'))
        .evaluate()
        .length;
    final dropdowns = find
        .byType(DropdownButtonFormField<String>)
        .evaluate()
        .length;
    final hiddenCount = hidden.evaluate().length;
    // Record every observed discrepancy before asserting, not just the first.
    debugPrint(
      'TABLE checkbox=$checkboxes dropdown=$dropdowns conditionalVisible=$hiddenCount',
    );
    expect(
      [checkboxes > 0, dropdowns > 0, hiddenCount == 0],
      [true, true, true],
      reason: 'Boolean, choice and conditional columns must follow the form',
    );
  });
}
