import 'dart:async';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';

import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_page.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'f4_catalog_test.dart' show MemoryCatalogue;
import 'f5_visual_evidence.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final language in wire.Language.values) {
    for (final professional in [false, true]) {
      for (final mode in ['full', 'reduced', 'compact']) {
        testWidgets('UI-02 ${language.name}/$professional/$mode', (
          tester,
        ) async {
          await prepareVisuals(tester);
          final compact = mode == 'compact';
          final full = mode != 'reduced';
          tester.view.devicePixelRatio = 1;
          tester.view.physicalSize = compact
              ? const Size(320, 300)
              : const Size(400, 900);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetPhysicalSize);
          SharedPreferences.setMockInitialValues({
            SharedPreferencesLanguage.key: language.name,
          });
          final resources = wire.FoundationCatalog.fromJson(
            jsonDecode(
              (await tester.runAsync(
                () => rootBundle.loadString(catalogAsset),
              ))!,
            ),
          );
          final languageCubit = LanguageCubit(
            await SharedPreferencesLanguage.open(),
          );
          final catalogCubit = CatalogCubit(MemoryCatalogue());
          await catalogCubit.refresh();
          catalogCubit.role(professional);
          await tester.pumpWidget(
            MultiBlocProvider(
              providers: [
                BlocProvider<LanguageCubit>(create: (_) => languageCubit),
                BlocProvider<CatalogCubit>(create: (_) => catalogCubit),
              ],
              child: MaterialApp(
                debugShowCheckedModeBanner: false,
                theme: evidenceTheme,
                locale: Locale(language.name),
                supportedLocales: wire.Language.values
                    .map((l) => Locale(l.name))
                    .toList(),
                localizationsDelegates: GlobalMaterialLocalizations.delegates,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: TextScaler.linear(compact ? 1.5 : 1)),
                  child: child!,
                ),
                home: CatalogPage(
                  catalog: resources,
                  screen: CatalogScreen.settings,
                  sessionAvailable: () => true,
                  workspaceBuilder: full ? (_) => const Scaffold() : null,
                  notificationBuilder: full ? (_) => const Scaffold() : null,
                  supportBuilder: full
                      ? (_) => const Scaffold(body: Text('support route'))
                      : null,
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();
          expect(find.byType(RefreshIndicator), findsOneWidget);
          expect(find.byType(LinearProgressIndicator), findsNothing);
          final viewport = find.byKey(const ValueKey('settings-scroll'));
          final group = find.byKey(const ValueKey('settings-group'));
          final cards = find.descendant(of: group, matching: find.byType(Card));
          expect(cards, findsNWidgets(full ? 6 : 3));
          for (var i = 1; i < (full ? 6 : 3); i++) {
            expect(
              tester.getRect(cards.at(i)).top -
                  tester.getRect(cards.at(i - 1)).bottom,
              closeTo(8, 0.1),
            );
          }
          if (compact) {
            final scroll = tester.state<ScrollableState>(
              find.descendant(of: viewport, matching: find.byType(Scrollable)),
            );
            expect(scroll.position.maxScrollExtent, greaterThan(0));
            final support = find.byKey(const ValueKey('settings-support'));
            await tester.ensureVisible(support);
            await tester.pumpAndSettle();
            expect(support.hitTestable(), findsOneWidget);
            await tester.tap(support);
            await tester.pumpAndSettle();
            expect(find.text('support route'), findsOneWidget);
          } else {
            expect(
              tester.getCenter(group).dy,
              closeTo(tester.getCenter(viewport).dy, 0.5),
            );
          }
          expect(tester.takeException(), isNull);
          if (mode == 'full') {
            await captureVisual(
              tester,
              'r70-fix-settings-${language.name}-$professional',
            );
          }
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pumpAndSettle();
        });
      }
    }
  }
  testWidgets(
    'R70 settings pull refresh uses one indicator and preserves the centered menu',
    (tester) async {
      await prepareVisuals(tester);
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      SharedPreferences.setMockInitialValues({
        SharedPreferencesLanguage.key: 'en',
      });
      final resources = wire.FoundationCatalog.fromJson(
        jsonDecode(
          (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
        ),
      );
      final repository = MemoryCatalogue();
      final languageCubit = LanguageCubit(
        await SharedPreferencesLanguage.open(),
      );
      final catalogCubit = CatalogCubit(repository);
      await catalogCubit.refresh();
      await tester.pumpWidget(
        MultiBlocProvider(
          providers: [
            BlocProvider.value(value: languageCubit),
            BlocProvider.value(value: catalogCubit),
          ],
          child: EvidenceApp(
            home: CatalogPage(
              catalog: resources,
              screen: CatalogScreen.settings,
              sessionAvailable: () => true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final group = find.byKey(const ValueKey('settings-group'));
      final before = tester.getCenter(group);
      final pending = Completer<Either<CatalogFailure, PublicCatalogue?>>();
      repository.queue.add(pending);
      final scroll = find.byKey(const ValueKey('settings-scroll'));
      final gesture = await tester.startGesture(
        tester.getTopLeft(scroll) + const Offset(100, 30),
      );
      await gesture.moveBy(const Offset(0, 180));
      await tester.pump();
      await gesture.moveBy(const Offset(0, 180));
      await tester.pump();
      await gesture.up();
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pump(const Duration(milliseconds: 450));
      expect(repository.queue, isEmpty);
      expect(find.byType(RefreshProgressIndicator), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsNothing);
      await captureVisual(tester, 'r70-fix-settings-refresh', settle: false);
      pending.complete(Right(repository.value));
      await tester.pumpAndSettle();
      expect(tester.getCenter(group).dy, closeTo(before.dy, 1));
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await catalogCubit.close();
      await languageCubit.close();
    },
  );
}
