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

import 'catalog_navigation.dart';
import 'f4_catalog_test.dart' show MemoryCatalogue;
import 'f4_independent_forms_test.dart' show config, label, question;

void main() {
  for (final locale in wire.Language.values) {
    for (final inTable in [false, true]) {
      testWidgets('UI-23 ${locale.name} table=$inTable dimensions', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(390, 1600);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        SharedPreferences.setMockInitialValues({
          SharedPreferencesLanguage.key: locale.name,
        });
        final resources = wire.FoundationCatalog.fromJson(
          jsonDecode(
            (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
          ),
        );
        final size = question('size', 'dimensions');
        final repo = MemoryCatalogue()
          ..value = config(
            1,
            questions: inTable ? [] : [size],
            tables: inTable
                ? [
                    PreviewTable('table', label('Table'), 1, 1, [
                      size,
                    ], minimumRows: 1),
                  ]
                : [],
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
        if (inTable) {
          await tester.tap(find.text('Table'));
          await tester.pumpAndSettle();
        }
        Object? answer() => inTable
            ? cubit.state.tables['table']![0]['size']
            : cubit.state.answers['size'];
        Finder field(wire.UiKey axis) => find.byWidgetPredicate(
          (widget) =>
              widget is TextField &&
              widget.decoration?.labelText ==
                  resources.ui(language.state.language, axis),
        );
        final axes = [wire.UiKey.width, wire.UiKey.height, wire.UiKey.depth];
        TextField input(int i) => tester.widget<TextField>(field(axes[i]));
        String text(int i) => input(i).controller!.text;
        Future<void> enter(int i, String value) async {
          await tester.ensureVisible(field(axes[i]));
          await tester.enterText(field(axes[i]), value);
          await tester.pumpAndSettle();
        }

        final unit = switch (locale.name) {
          'ru' => 'см',
          'th' => 'ซม.',
          _ => 'cm',
        };
        for (var i = 0; i < axes.length; i++) {
          expect(text(i), isEmpty);
          expect(input(i).decoration!.hintText, '00,0');
          expect(input(i).decoration!.suffixText, unit);
        }
        expect(answer(), isNull);
        expect(cubit.state.canStartOrder, false);
        void expectFieldSpacing() {
          final heading = find.text(inTable ? 'size / 1 *' : 'size *');
          expect(heading, findsOneWidget);
          var previous = tester.getRect(heading);
          for (final axis in axes) {
            final current = tester.getRect(field(axis));
            expect(current.top - previous.bottom, greaterThanOrEqualTo(11.9));
            previous = current;
          }
        }

        expectFieldSpacing();
        await enter(0, '67');
        expect(text(0), '67');
        await enter(1, '67,7');
        expectFieldSpacing();
        expect(text(0), '67,0');
        await enter(2, '123.4');
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
        expect(text(1), '67,7');
        expect(text(2), '123,4');
        expect(answer(), [67, 67.7, 123.4]);
        expect(cubit.state.canStartOrder, true);
        final item = wire.ScopeItem(
          id: 'item',
          categoryId: 'category',
          entityId: 'entity',
          scenarioId: 'scenario',
          answers: cubit.state.answers,
          photos: const {},
          tables: cubit.state.tables,
        );
        final decoded = wire.ScopeItem.fromJson(
          jsonDecode(jsonEncode(item.toJson())),
        );
        expect(
          inTable
              ? decoded.tables['table']![0]['size']
              : decoded.answers['size'],
          [67, 67.7, 123.4],
        );
        for (final invalid in ['-7', '67,77', '1e2', '1,2.3', 'abc']) {
          await enter(0, invalid);
          expect(text(0), '67,0');
          expect(answer(), [67, 67.7, 123.4]);
        }
        await enter(0, '0');
        expect(answer(), isNull);
        expect(cubit.state.canStartOrder, false);
        await enter(0, '');
        expect(text(0), isEmpty);
        expect(input(0).decoration!.hintText, '00,0');
        expect(text(1), '67,7');
        expect(text(2), '123,4');
        expect(answer(), isNull);
        await enter(0, '67.7');
        await enter(1, '80');
        await enter(2, '120');
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
        final target = wire.Language.values.firstWhere(
          (value) => value != locale,
        );
        await tester.tap(find.byKey(const ValueKey('language-menu')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(ValueKey(target.name)));
        await tester.pumpAndSettle();
        expect(text(0), '67,7');
        expect(text(1), '80,0');
        expect(text(2), '120,0');
        expect(
          input(0).decoration!.suffixText,
          resources.ui(target, wire.UiKey.centimetre),
        );
        expect(answer(), [67.7, 80, 120]);
        await returnHome(tester);
        await openFirstForm(tester);
        if (inTable && field(axes[0]).evaluate().isEmpty) {
          await tester.tap(find.text('Table'));
          await tester.pumpAndSettle();
        }
        expect(text(0), '67,7');
        expect(text(1), '80,0');
        expect(text(2), '120,0');
        // Existing higher precision is retained, not silently rescaled or rounded.
        if (inTable) {
          cubit.cell('table', 0, 'size', <num>[67.75, 80, 120]);
        } else {
          cubit.answer('size', <num>[67.75, 80, 120]);
        }
        await tester.pumpAndSettle();
        expect(text(0), '67,75');
        expect(answer(), [67.75, 80, 120]);
        await enter(1, '90');
        await enter(2, '130');
        expect(answer(), [67.75, 90, 130]);
        expect(tester.takeException(), isNull);
      });
    }
  }
}
