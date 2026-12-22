import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'catalog_navigation.dart';
import 'f4_catalog_test.dart' show MemoryCatalogue;
import 'f4_independent_forms_test.dart' show config, question;

void main() {
  for (final locale in wire.Language.values) {
    for (final longForm in [false, true]) {
      testWidgets('UI-21 ${locale.name} longForm=$longForm', (tester) async {
        tester.view.physicalSize = const Size(390, 760);
        tester.view.devicePixelRatio = 1;
        tester.view.viewPadding = const FakeViewPadding(bottom: 16);
        tester.view.padding = const FakeViewPadding(bottom: 16);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPadding);
        addTearDown(tester.view.resetViewPadding);
        addTearDown(tester.view.resetViewInsets);
        SharedPreferences.setMockInitialValues({
          SharedPreferencesLanguage.key: locale.name,
        });
        final resources = wire.FoundationCatalog.fromJson(
          jsonDecode(
            (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
          ),
        );
        final repo = MemoryCatalogue()
          ..value = config(
            1,
            questions: [
              for (var i = 0; i < (longForm ? 16 : 1); i++)
                question('Field $i', 'text'),
            ],
          );
        final cubit = CatalogCubit(repo);
        final language = LanguageCubit(await SharedPreferencesLanguage.open());
        await tester.pumpWidget(
          HelpyApp(
            catalog: resources,
            languageCubit: language,
            catalogCubit: cubit,
            workspaceBuilder: (_) => Scaffold(
              appBar: AppBar(),
              body: const SizedBox(key: ValueKey('test-address-route')),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await openFirstForm(tester);
        final form = find.byKey(const ValueKey('catalog-form-scroll'));
        final address = find.byKey(const ValueKey('order-address-entry'));
        final submit = find.byKey(const ValueKey('submit-order'));
        final field = find.byType(TextFormField).first;
        expect(find.descendant(of: form, matching: submit), findsNothing);
        expect(find.descendant(of: form, matching: address), findsNothing);
        expect(tester.widget<FilledButton>(submit).onPressed, isNull);
        void checkLayout(double bottom) {
          expect(
            tester.getRect(form).bottom,
            lessThanOrEqualTo(tester.getRect(address).top + 0.5),
          );
          expect(
            tester.getRect(address).bottom,
            lessThanOrEqualTo(tester.getRect(submit).top + 0.5),
          );
          expect(tester.getRect(submit).bottom, lessThanOrEqualTo(bottom));
          expect(tester.getRect(form).height, greaterThan(0));
          expect(tester.takeException(), isNull);
        }

        checkLayout(744);
        final initial = tester.getRect(submit);
        await tester.enterText(field, 'initial draft');
        await tester.pumpAndSettle();
        final formWidget = find.byKey(const ValueKey('catalog-form'));
        final stableForm = tester.widget(formWidget);
        final footer = find.byKey(const ValueKey('order-form-footer'));
        expect(footer, findsOneWidget);
        final scaffold = find
            .ancestor(of: formWidget, matching: find.byType(Scaffold))
            .first;
        expect(
          tester.widget<Scaffold>(scaffold).bottomNavigationBar,
          same(tester.widget(footer)),
        );
        final initialFooter = tester.getRect(footer);
        final initialAddress = tester.getRect(address);
        final addressElement = tester.element(address);
        final submitElement = tester.element(submit);
        expect(
          tester.widget<SafeArea>(footer).maintainBottomViewPadding,
          isTrue,
        );
        expect(
          tester.widget<Scaffold>(scaffold).resizeToAvoidBottomInset,
          isNot(false),
        );
        // IME covers a continuously mounted footer. Model realistic system
        // padding as max(viewPadding - viewInsets, 0) during both transitions.
        for (final inset in <double>[
          1,
          80,
          160,
          240,
          280,
          240,
          160,
          80,
          1,
          0,
          80,
          280,
        ]) {
          tester.view.padding = FakeViewPadding(
            bottom: inset < 16 ? 16 - inset : 0,
          );
          tester.view.viewInsets = FakeViewPadding(bottom: inset);
          await tester.pumpAndSettle();
          expect(tester.widget(formWidget), same(stableForm));
          expect(tester.element(address), same(addressElement));
          expect(tester.element(submit), same(submitElement));
          expect(tester.getRect(footer), initialFooter);
          expect(tester.getRect(address), initialAddress);
          expect(tester.getRect(submit), initial);
          final imeTop = 760 - inset;
          final expectedBottom = imeTop < initialFooter.top
              ? imeTop
              : initialFooter.top;
          expect(tester.getRect(form).bottom, closeTo(expectedBottom, 1));
          expect(tester.getRect(form).height, greaterThan(0));
          if (inset == 280) {
            expect(initialAddress.top, greaterThanOrEqualTo(imeTop));
            expect(initial.top, greaterThanOrEqualTo(imeTop));
          }
          expect(tester.takeException(), isNull);
        }
        await tester.enterText(field, 'retained draft');
        await tester.pumpAndSettle();
        expect(cubit.state.answers['Field 0'], 'retained draft');
        expect(tester.takeException(), isNull);
        FocusManager.instance.primaryFocus?.unfocus();
        tester.view.resetViewInsets();
        tester.view.padding = const FakeViewPadding(bottom: 16);
        await tester.pumpAndSettle();
        expect(tester.getRect(submit), initial);
        expect(cubit.state.answers['Field 0'], 'retained draft');
        expect(tester.widget<FilledButton>(submit).onPressed == null, longForm);
        if (longForm) {
          final scrollable = find
              .descendant(of: form, matching: find.byType(Scrollable))
              .first;
          await tester.drag(form, const Offset(0, -300));
          await tester.pumpAndSettle();
          expect(
            tester.state<ScrollableState>(scrollable).position.pixels,
            greaterThan(0),
          );
          expect(tester.getRect(submit), initial);
          checkLayout(744);
        }
        await tester.tap(address);
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('test-address-route')),
          findsOneWidget,
        );
        final back = find.byType(BackButton);
        expect(back, findsOneWidget);
        await tester.tap(back);
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('test-address-route')), findsNothing);
        expect(cubit.state.answers['Field 0'], 'retained draft');
        expect(tester.getRect(submit), initial);
        checkLayout(744);
      });
    }
  }
}
