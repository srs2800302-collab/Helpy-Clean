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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final language in wire.Language.values) {
    for (final professional in [false, true]) {
      testWidgets('UI-03 settings order ${language.name}/$professional', (
        tester,
      ) async {
        SharedPreferences.setMockInitialValues({
          SharedPreferencesLanguage.key: language.name,
        });
        final resources = wire.FoundationCatalog.fromJson(
          jsonDecode(
            (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
          ),
        );
        final languageCubit = LanguageCubit(
          await SharedPreferencesLanguage.open(),
        );
        final catalogCubit = CatalogCubit(MemoryCatalogue());
        await catalogCubit.refresh();
        catalogCubit.role(professional);
        final notifications = find.byKey(
          const ValueKey('settings-notifications'),
        );
        final support = find.byKey(const ValueKey('settings-support'));
        await tester.pumpWidget(
          MultiBlocProvider(
            providers: [
              BlocProvider<LanguageCubit>(create: (_) => languageCubit),
              BlocProvider<CatalogCubit>(create: (_) => catalogCubit),
            ],
            child: MaterialApp(
              home: CatalogPage(
                catalog: resources,
                screen: CatalogScreen.settings,
                sessionAvailable: () => true,
                notificationBuilder: (_) => Scaffold(
                  appBar: AppBar(),
                  body: const Text('notification route'),
                ),
                supportBuilder: (_) => Scaffold(
                  appBar: AppBar(),
                  body: const Text('support route'),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(notifications, findsOneWidget);
        expect(support, findsOneWidget);
        expect(
          tester.getTopLeft(notifications).dy,
          lessThan(tester.getTopLeft(support).dy),
        );
        expect(
          tester.widgetList<ListTile>(find.byType(ListTile)).last.key,
          const ValueKey('settings-support'),
        );
        await tester.tap(notifications);
        await tester.pumpAndSettle();
        expect(find.text('notification route'), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.tap(support);
        await tester.pumpAndSettle();
        expect(find.text('support route'), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();
        expect(support, findsOneWidget);
        expect(notifications, findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
      });
    }
  }
}
