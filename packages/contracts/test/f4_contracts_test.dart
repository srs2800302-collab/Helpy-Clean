import 'dart:convert';
import 'dart:io';

import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:test/test.dart';

void main() {
  test(
    'F4 Dart validates and round-trips the same nested fixtures as TypeScript',
    () {
      final fixtures = jsonDecode(
        File('fixtures/f4-api.json').readAsStringSync(),
      ) as Map<String, dynamic>;
      for (final value in fixtures.values) {
        expect(ApiQueryValue.fromJson(value).toJson(), value);
      }
      final catalogue = fixtures['public_catalog'] as Map<String, dynamic>;
      final mutations = <void Function(Map<String, dynamic>)>[
        (value) =>
            (value['catalog']['texts'][0]['editions']
                    as Map<String, dynamic>)['ru'] =
                42,
        (value) =>
            (value['catalog']['scenarios'][0]['form']['questions'][0]
                    as Map<String, dynamic>)['required'] =
                'yes',
        (value) =>
            (value['catalog']['scenarios'][0]['form']['questions'][0]
                    as Map<String, dynamic>)['secret'] =
                'no',
        (value) =>
            (value['catalog']['texts'][0]
                    as Map<String, dynamic>)['approvedBy'] =
                'private',
        (value) =>
            (value['catalog']['categories'][0]
                    as Map<String, dynamic>)['architecture'] =
                'unknown',
        (value) => value['catalog']['version'] = 0,
        (value) => value['catalog']['sequence'] = -1,
        (value) => value['catalog']['categories'][0]['order'] = -1,
        (value) => value['catalog']['entities'][0]['order'] = -1,
        (value) => value['catalog']['bindings'][0]['order'] = -1,
        (value) {
          final scenario = (value['catalog']['scenarios'] as List<dynamic>)
              .firstWhere(
                (dynamic item) =>
                    (item['form']['tables'] as List<dynamic>).isNotEmpty,
              );
          scenario['form']['tables'][0]['minimumRows'] = -1;
        },
        (value) {
          final scenario = (value['catalog']['scenarios'] as List<dynamic>)
              .firstWhere(
                (dynamic item) =>
                    (item['form']['tables'] as List<dynamic>).isNotEmpty,
              );
          final table = scenario['form']['tables'][0] as Map<String, dynamic>;
          table['minimumRows'] = (table['initialRows'] as int) + 1;
        },
        (value) {
          final scenario = (value['catalog']['scenarios'] as List<dynamic>)
              .firstWhere(
                (dynamic item) =>
                    (item['form']['tables'] as List<dynamic>).isNotEmpty,
              );
          final table = scenario['form']['tables'][0] as Map<String, dynamic>;
          table['fixedRows'] = (table['initialRows'] as int) + 1;
        },
        (value) {
          final scenario = (value['catalog']['scenarios'] as List<dynamic>)
              .firstWhere(
                (dynamic item) =>
                    (item['form']['photos'] as List<dynamic>).isNotEmpty,
              );
          scenario['form']['photos'][0]['minimum'] = -1;
        },
      ];
      for (final mutate in mutations) {
        final value = jsonDecode(jsonEncode(catalogue)) as Map<String, dynamic>;
        mutate(value);
        expect(() => ApiQueryValue.fromJson(value), throwsFormatException);
      }
      final jobs = fixtures['public_jobs'] as Map<String, dynamic>;
      (jobs['jobs'][0] as Map<String, dynamic>)['address'] = 'private';
      expect(() => ApiQueryValue.fromJson(jobs), throwsFormatException);
    },
  );
}
