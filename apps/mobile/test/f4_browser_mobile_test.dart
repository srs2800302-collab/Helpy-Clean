import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_api.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';

import 'f4_catalog_test.dart' show RealHttp;

void main() {
  test('F4 real Chrome Admin publication reaches the Dart Mobile client of the same Backend', () async {
    const external = String.fromEnvironment('HELPY_BROWSER_API');
    Process? backend;
    final errors = StringBuffer();
    var endpoint = external;
    if (endpoint.isEmpty) {
      backend = await Process.start(
        'node',
        ['test/f4-preview.mjs'],
        workingDirectory: '../backend',
        environment: {'NODE_ENV': 'test', 'HELPY_F4_TEST_ONLY': 'true'},
      );
      backend.stderr.transform(utf8.decoder).listen(errors.write);
      final line = await backend.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .first
          .timeout(const Duration(seconds: 20));
      endpoint =
          'http://127.0.0.1:${(jsonDecode(line) as Map<String, dynamic>)['port']}';
    }
    final api = CatalogApi(
      baseUrl: endpoint,
      localTest: true,
      client: RealHttp().createHttpClient(null),
    );
    final cubit = CatalogCubit(api);
    try {
      await cubit.refresh();
      expect(cubit.state.failure, isNull);
      expect(cubit.state.catalogue!.version, external.isEmpty ? 2 : 3);
      expect(cubit.state.jobs.single.catalogKey, 'test-catalog:2');
      if (external.isNotEmpty) {
        for (final locale in ['th', 'ru', 'en']) {
          expect(
            cubit.state.catalogue!.categories.any(
              (category) =>
                  category.label.inLanguage(locale) ==
                  'TEST ONLY $locale: F4 browser edit',
            ),
            true,
          );
        }
      }
    } finally {
      await cubit.close();
      api.close();
      if (backend != null) {
        backend.kill();
        await backend.exitCode.timeout(const Duration(seconds: 5));
      }
    }
    expect(errors.toString(), isEmpty);
  });
}
