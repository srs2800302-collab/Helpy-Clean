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
import 'f4_independent_forms_test.dart' show config, question;

PreviewPhoto photo(
  String id,
  int minimum,
  int? maximum, {
  bool conditional = false,
}) => PreviewPhoto(
  id,
  LocalizedLabel('TH $id', 'RU $id', 'EN $id'),
  minimum,
  maximum,
  const ['image/webp'],
  conditional ? const [PreviewCondition('Toggle', true)] : const [],
);

Finder row(String id) => find.byKey(ValueKey('photo-$id'));

void main() {
  for (final locale in wire.Language.values) {
    for (final optionalOnly in [false, true]) {
      testWidgets('UI-20 ${locale.name} optionalOnly=$optionalOnly', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(390, 1800);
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
        final photos = [
          photo('optional-a', 0, 3),
          if (!optionalOnly) ...[
            photo('required-a', 1, 2),
            photo('required-b', 2, null),
            photo('required-c', 1, 1),
            photo('required-d', 3, 5, conditional: true),
          ],
          photo('optional-b', 0, 1, conditional: true),
        ];
        final repo = MemoryCatalogue()
          ..value = config(
            1,
            questions: [question('Toggle', 'boolean')],
            photos: photos,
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
        cubit.answer('Toggle', false);
        await tester.pumpAndSettle();
        final extra = find.byKey(
          const PageStorageKey('additional-photo-requirements'),
        );
        expect(extra, findsOneWidget);
        expect(row('optional-a'), findsNothing);
        expect(row('optional-b'), findsNothing);
        expect(row('required-d'), findsNothing);
        if (!optionalOnly) {
          for (final id in ['required-a', 'required-b', 'required-c']) {
            expect(row(id), findsOneWidget);
          }
          expect(
            tester.getTopLeft(row('required-a')).dy,
            lessThan(tester.getTopLeft(row('required-b')).dy),
          );
          expect(
            tester.getTopLeft(row('required-b')).dy,
            lessThan(tester.getTopLeft(row('required-c')).dy),
          );
          expect(
            find.descendant(of: extra, matching: row('required-c')),
            findsNothing,
          );
          expect(
            find.descendant(
              of: row('required-a'),
              matching: find.text('${locale.name.toUpperCase()} required-a'),
            ),
            findsOneWidget,
          );
        }
        expect(cubit.state.canStartOrder, optionalOnly);
        cubit.answer('Toggle', true);
        await tester.pumpAndSettle();
        if (!optionalOnly) {
          expect(row('required-d'), findsOneWidget);
          expect(
            find.descendant(of: extra, matching: row('required-d')),
            findsNothing,
          );
          final lower = resources.ui(locale, wire.UiKey.minimum);
          final upper = resources.ui(locale, wire.UiKey.maximum);
          final required = resources.ui(locale, wire.UiKey.requiredField);
          expect(
            find.descendant(
              of: row('required-d'),
              matching: find.text('$lower: 3 · $upper: 5 · $required'),
            ),
            findsOneWidget,
          );
          expect(
            find.descendant(
              of: row('required-b'),
              matching: find.text('$lower: 2 · $required'),
            ),
            findsOneWidget,
          );
          expect(cubit.state.canStartOrder, isFalse);
          cubit.startOrder();
          expect(cubit.state.needsAuthentication, isFalse);
        }
        final more = resources.ui(locale, wire.UiKey.morePhotos);
        expect(find.text('$more (2)'), findsOneWidget);
        expect(row('optional-a'), findsNothing);
        await tester.ensureVisible(extra);
        await tester.tap(find.text('$more (2)'));
        await tester.pumpAndSettle();
        expect(row('optional-a'), findsOneWidget);
        expect(row('optional-b'), findsOneWidget);
        expect(
          tester.getTopLeft(row('optional-a')).dy,
          lessThan(tester.getTopLeft(row('optional-b')).dy),
        );
        cubit.answer('Toggle', false);
        await tester.pumpAndSettle();
        expect(row('optional-b'), findsNothing);
        expect(row('required-d'), findsNothing);
        expect(row('optional-a'), findsOneWidget);
        expect(find.text('$more (1)'), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }
}
