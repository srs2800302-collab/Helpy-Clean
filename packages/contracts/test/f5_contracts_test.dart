import 'dart:convert';
import 'dart:io';

import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:test/test.dart';

void main() {
  test('F5 optional nullable dialog identity generates one nullable Dart type and accepts absent/null/string values', () {
    final dialog = const DialogProjection(
      id: 'support',
      context: 'support',
      mode: 'support',
      jobId: null,
      basis: 'repayment',
      basisId: 'request',
      userRole: 'master',
      canSend: true,
      canPhoto: false,
      canTerminate: false,
      canClose: true,
      deadline: null,
      reminderAt: null,
      languageNotice: null,
      lastMessageAt: null,
    ).toJson();
    expect(DialogProjection.fromJson(dialog).masterId, isNull);
    expect(
      DialogProjection.fromJson({...dialog, 'masterId': null}).masterId,
      isNull,
    );
    expect(
      DialogProjection.fromJson({...dialog, 'masterId': 'master'}).masterId,
      'master',
    );
    expect(
      () => DialogProjection.fromJson({...dialog, 'masterId': 7}),
      throwsFormatException,
    );
  });
  test('F5 ADR-08 standalone public job DTO matches query DTO optional address fields and still reads legacy records', () {
    final legacy = <String, Object?>{
      'id': 'j',
      'state': 'published',
      'items': <Object?>[],
      'cep': '1000',
      'fap': null,
      'publicAddress': 'District, Street',
      'address': null,
      'chatId': null,
      'completedAt': null,
      'acceptedAt': null,
    };
    expect(PublicJobView.fromJson(legacy).toJson(), legacy);
    final extended = {
      ...legacy,
      'point': {'latitude': 13.7, 'longitude': 100.5},
      'details': {'building': 'Synthetic building'},
    };
    expect(PublicJobView.fromJson(extended).toJson(), extended);
    expect(
      JobQueryView.fromJson({'type': 'job', 'job': extended}).job.toJson(),
      extended,
    );
    expect(
      () => PublicJobView.fromJson({
        ...extended,
        'point': {'latitude': 91, 'longitude': 0},
      }),
      throwsFormatException,
    );
  });
  test(
    'F5 API-02 every nested view round-trips and rejects a malformed child',
    () {
      final fixtures = jsonDecode(
        File('fixtures/f3-api.json').readAsStringSync(),
      ) as Map<String, Object?>;
      for (final input in fixtures['queryViews']! as List<Object?>) {
        final fixture = input! as Map<String, Object?>;
        expect(ApiQueryValue.fromJson(fixture).toJson(), fixture);
        for (final entry in fixture.entries) {
          final value = entry.value;
          if (entry.key == 'type' ||
              value == null ||
              value is! List<Object?> && value is! Map<String, Object?>)
            continue;
          final malformed = {
            ...fixture,
            entry.key: value is List<Object?>
                ? <Object?>[<String, Object?>{}]
                : <String, Object?>{'unexpected': true},
          };
          expect(
            () => ApiQueryValue.fromJson(malformed),
            throwsFormatException,
            reason: '${fixture['type']}.${entry.key}',
          );
        }
      }
    },
  );

  test('F5 API-02 generated finance and message DTOs preserve exact values and reject malformed leaves', () {
    final debt = <String, Object?>{
      'outstandingDebt': '9007199254740993123456789',
      'effectiveMasterDebtThreshold': '1000',
      'cashAvailable': false,
      'mode': 'noncash_only',
      'currency': 'THB',
    };
    final parsed = DebtQueryView.fromJson({'type': 'debt', 'view': debt});
    expect(
      parsed.view.outstandingDebt.integer,
      BigInt.parse('9007199254740993123456789'),
    );
    for (final extra in <Map<String, Object?>>[
      {'outstandingDebt': 1},
      {'outstandingDebt': '1.5'},
      {'currency': 'USD'},
      {'cashAvailable': 'true'},
    ]) {
      expect(
        () => DebtQueryView.fromJson({
          'type': 'debt',
          'view': {...debt, ...extra},
        }),
        throwsFormatException,
      );
    }
    final original = <String, Object?>{
      'id': 'm',
      'chatId': 'c',
      'authorId': 'u',
      'sender': 'user',
      'original': 'original',
      'originalLanguage': null,
      'photoIds': <Object?>[],
      'at': 100,
    };
    for (final extra in <Map<String, Object?>>[
      {
        'photoIds': <Object?>[2],
      },
      {'sender': 'system'},
      {'at': 1.5},
      {'secret': 'private'},
    ]) {
      expect(
        () => ChatHistoryQueryView.fromJson({
          'type': 'chat_history',
          'messages': <Object?>[
            {...original, ...extra},
          ],
        }),
        throwsFormatException,
      );
    }
    final reputation = ReputationQueryView.fromJson({
      'type': 'reputation',
      'summary': {
        'workQuality': 4.5,
        'reliability': 0.5,
        'reviewsCount': 2,
        'experience': 3,
        'reviews': <Object?>[],
      },
    });
    expect(reputation.summary.workQuality, 4.5);
    expect(
      ContactsQueryView.fromJson({
        'type': 'contacts',
        'contacts': {'email': null, 'phone': 'synthetic'},
      }).contacts['email'],
      isNull,
    );
  });

  test('F5 API-02 generated commands reject malformed nested inputs', () {
    final fixtures = jsonDecode(
      File('fixtures/f3-api.json').readAsStringSync(),
    ) as Map<String, Object?>;
    for (final input in fixtures['commands']! as List<Object?>) {
      final command = input! as Map<String, Object?>;
      expect(ApiCommand.fromJson(command).toJson(), command);
      for (final entry in command.entries) {
        final value = entry.value;
        if (value == null ||
            value is! List<Object?> && value is! Map<String, Object?>)
          continue;
        final malformed = {
          ...command,
          entry.key: value is List<Object?>
              ? <Object?>[<String, Object?>{}]
              : <String, Object?>{'unexpected': true},
        };
        expect(
          () => ApiCommand.fromJson(malformed),
          throwsFormatException,
          reason: '${command['type']}.${entry.key}',
        );
      }
    }
  });
}
