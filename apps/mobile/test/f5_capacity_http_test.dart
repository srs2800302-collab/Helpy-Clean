import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_api.dart';
import 'package:helpy_mobile/features/catalog/data/preview_catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'f5_stand_fixture.dart' show RealHttp;

void main() {
  testWidgets(
    'F5 PORT-09 fifty new roots reach real Mobile and Preview components without rebuild and keep linked forms and TH/RU/EN',
    (tester) async {
      final errors = StringBuffer();
      final process = await tester.runAsync(() async {
        final child = await Process.start('node', [
          'test/f5-capacity-server.mjs',
        ], workingDirectory: '../backend');
        child.stderr.transform(utf8.decoder).listen(errors.write);
        return child;
      });
      CatalogApi? api;
      try {
        final ready = await tester.runAsync(
          () => process!.stdout
              .transform(utf8.decoder)
              .transform(const LineSplitter())
              .first
              .timeout(const Duration(seconds: 60)),
        );
        final port =
            (jsonDecode(ready!) as Map<String, Object?>)['port']! as int;
        api = CatalogApi(
          baseUrl: 'http://127.0.0.1:$port',
          localTest: true,
          client: RealHttp().createHttpClient(null),
        );
        final mobile = CatalogCubit(api);
        await tester.runAsync(mobile.refresh);
        expect(mobile.state.failure, isNull);
        expect(mobile.state.catalogue!.categories.length, 58);
        expect(
          mobile.state.jobs.every((job) => job.catalogKey == 'test-catalog:1'),
          true,
        );
        // Preview receives the same authorized public projection through its
        // established display-only port, with no transport or session capability.
        final http = RealHttp().createHttpClient(null);
        final projection = await tester.runAsync(() async {
          final request = await http.postUrl(
            Uri.parse('http://127.0.0.1:$port/api/v1/queries'),
          );
          request.headers.contentType = ContentType.json;
          request.write(
            jsonEncode({
              'query': {'type': 'public_catalog'},
            }),
          );
          final response = await request.close();
          return (jsonDecode(await response.transform(utf8.decoder).join())
                  as Map<String, Object?>)['value']!
              as Map<String, Object?>;
        });
        http.close(force: true);
        final previewRepository = PreviewCatalogRepository()
          ..replace(projection!['catalog'], 1);
        final preview = CatalogCubit(
          previewRepository,
          allowRevisionSelection: true,
        );
        await preview.refresh();
        final resources = wire.FoundationCatalog.fromJson(
          jsonDecode(
            (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
          ),
        );
        for (final cubit in [mobile, preview]) {
          SharedPreferences.setMockInitialValues({});
          final language = LanguageCubit(
            await SharedPreferencesLanguage.open(),
          );
          await tester.pumpWidget(
            HelpyApp(
              key: UniqueKey(),
              catalog: resources,
              languageCubit: language,
              catalogCubit: cubit,
            ),
          );
          await tester.runAsync(cubit.refresh);
          await tester.pumpAndSettle();
          for (final locale in wire.Language.values) {
            await language.select(locale);
            await tester.pumpAndSettle();
            final category = find.byKey(const ValueKey('category-capacity-49'));
            await tester.scrollUntilVisible(
              category,
              600,
              scrollable: find.byType(Scrollable).first,
            );
            expect(
              find.text('SYNTHETIC ${locale.name} capacity-49'),
              findsOneWidget,
            );
          }
          await tester.tap(find.byKey(const ValueKey('category-capacity-49')));
          await tester.pumpAndSettle();
          expect(cubit.state.scenarioId, 'capacity-49-entity:service');
          expect(find.byKey(const ValueKey('catalog-form')), findsOneWidget);
          expect(cubit.state.scenario!.questions, isNotEmpty);
          expect(
            cubit.state.informationFor(scenarioId: cubit.state.scenarioId),
            isNotEmpty,
          );
          expect(cubit.state.canStartOrder, false);
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pumpAndSettle();
        }
      } finally {
        api?.close();
        await tester.runAsync(() async {
          process!.kill();
          await process.exitCode.timeout(const Duration(seconds: 15));
        });
      }
      expect(errors.toString(), isEmpty);
    },
  );
}
