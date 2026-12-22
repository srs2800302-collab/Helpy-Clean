import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_mapper.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'f4_catalog_test.dart' show MemoryCatalogue;
import 'f4_independent_forms_test.dart' show label, question;

void main() {
  final fixtures = jsonDecode(
    File('../../packages/contracts/fixtures/f4-api.json').readAsStringSync(),
  ) as Map<String, Object?>;
  final catalogue = mapCatalogue(
    wire.PublicCatalogQueryView.fromJson(fixtures['public_catalog']).catalog!,
  );
  for (final entity in ['washer', 'dishwasher']) {
    for (final action in ['install_connect', 'replace']) {
      for (final locale in wire.Language.values) {
        testWidgets('UI-22 $entity:$action ${locale.name} preserves draft', (
          tester,
        ) async {
          tester.view.physicalSize = const Size(390, 844);
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          SharedPreferences.setMockInitialValues({
            SharedPreferencesLanguage.key: locale.name,
          });
          final resources = wire.FoundationCatalog.fromJson(
            jsonDecode(
              (await tester.runAsync(
                () => rootBundle.loadString(catalogAsset),
              ))!,
            ),
          );
          final original = catalogue.scenarios.singleWhere(
            (item) => item.id == '$entity:$action',
          );
          final destination = catalogue.scenarios.singleWhere(
            (item) => item.id == 'bi-$entity:$action',
          );
          // Use the real catalogue route, with an additional dependent field
          // to verify that opening another form does not discard source data.
          final source = PreviewScenario(
            id: original.id,
            entityId: original.entityId,
            categoryId: original.categoryId,
            category: label('Source'),
            service: original.service,
            label: original.label,
            description: original.description,
            formId: original.formId,
            linkedCategories: original.linkedCategories,
            questions: [
              ...original.questions,
              question(
                'draft',
                'text',
                when: [const PreviewCondition('built-in', false)],
              ),
            ],
            photos: original.photos,
            tables: original.tables,
            stops: original.stops,
            routes: original.routes,
          );
          final repo = MemoryCatalogue()
            ..value = PublicCatalogue(
              catalogue.key,
              catalogue.id,
              catalogue.version,
              catalogue.sequence,
              [source, destination],
              [],
              [
                PublicCategory(
                  source.categoryId,
                  label('Source'),
                  label('Source'),
                ),
                PublicCategory(
                  destination.categoryId,
                  label('Target'),
                  label('Target'),
                ),
              ],
            );
          final cubit = CatalogCubit(repo);
          final language = LanguageCubit(
            await SharedPreferencesLanguage.open(),
          );
          await tester.pumpWidget(
            HelpyApp(
              catalog: resources,
              languageCubit: language,
              catalogCubit: cubit,
            ),
          );
          await tester.pumpAndSettle();
          await tester.tap(
            find.byKey(ValueKey('category-${source.categoryId}')),
          );
          await tester.pumpAndSettle();
          expect(cubit.state.scenarioId, source.id);
          expect(cubit.state.answers['built-in'], false);
          expect(cubit.state.builtInRoute?.scenarioId, destination.id);
          final control = find.byKey(
            const ValueKey('built-in-equipment-switch'),
          );
          expect(control, findsOneWidget);
          expect(tester.widget<SwitchListTile>(control).value, false);
          expect(
            find.descendant(
              of: control,
              matching: find.text(
                resources.ui(locale, wire.UiKey.builtInEquipment),
              ),
            ),
            findsOneWidget,
          );
          expect(find.byKey(const ValueKey('boolean-yes')), findsNothing);
          cubit.answer('draft', 'retained');
          await tester.pumpAndSettle();
          await tester.ensureVisible(control);
          await tester.tap(control);
          await tester.pumpAndSettle();
          expect(cubit.state.scenarioId, destination.id);
          expect(control, findsNothing);
          await tester.tap(find.byType(BackButton));
          await tester.pumpAndSettle();
          expect(cubit.state.scenarioId, source.id);
          expect(cubit.state.answers['built-in'], false);
          expect(cubit.state.answers['draft'], 'retained');
          expect(tester.widget<SwitchListTile>(control).value, false);
          expect(
            find.text(resources.ui(locale, wire.UiKey.selectService)),
            findsNothing,
          );
          expect(cubit.state.canStartOrder, false);
          await tester.ensureVisible(control);
          await tester.tap(control);
          await tester.pumpAndSettle();
          expect(cubit.state.scenarioId, destination.id);
          expect(tester.takeException(), isNull);
        });
      }
    }
  }
}
