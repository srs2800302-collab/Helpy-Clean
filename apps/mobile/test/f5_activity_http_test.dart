import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/storage/protected_storage.dart';
import 'package:helpy_mobile/features/activity/data/api_activity_repository.dart';
import 'package:helpy_mobile/features/activity/domain/activity_repository.dart';

import 'f5_stand_fixture.dart';
import 'f5_storage_fixture.dart';

class _LocalePreference implements LanguagePreference {
  wire.Language value = wire.Language.en;
  @override
  Either<PreferenceFailure, wire.Language?> read() => Right(value);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async {
    value = language;
    return const Right(unit);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('PASS5 RES-03 changing the existing Mobile LanguageCubit changes the next durable controlled payload for Client and Master without a locale command', () async {
    final stand = await ControlledStand.open(), admin = stand.transport();
    try {
      admin.openSession(await stand.token(admin, 'superadmin'));
      for (final role in ['client', 'master']) {
        late LanguageCubit language;
        final api = ApiTransport(
          baseUrl: stand.origin,
          localTest: true,
          client: RealHttp().createHttpClient(null),
          interfaceLanguage: () => language.state.language.name,
        );
        final preference = _LocalePreference(),
            sessions = ApiSessionRepository(api, TestProtectedStorage());
        language = LanguageCubit(
          preference,
          synchronize: () async => (await api.synchronizeInterfaceLanguage())
              .mapLeft((_) => PreferenceFailure.unavailable),
        );
        try {
          expect(
            (await sessions.attach(await stand.token(api, role))).isRight(),
            true,
          );
          if (role == 'master') {
            // The seeded repayment conversation blocks voluntary contact
            // until explicitly closed. Keep the financial record intact.
            expect(
              (await api.command(
                const wire.CommandEnvelope(
                  operationId: 'close-fixture-support-before-locale',
                  command: wire.CloseSupportCommand(chatId: 'fixture-support'),
                ),
              )).isRight(),
              true,
            );
          }
          final chat = 'native-locale-$role';
          expect(
            (await api.command(
              wire.CommandEnvelope(
                operationId: 'contact-$role',
                command: wire.RequestSupportCommand(
                  id: 'contact-$role',
                  reason: 'SYNTHETIC LOCALE CONTACT',
                  photoIds: const [],
                  attachmentSetId: null,
                ),
              ),
            )).isRight(),
            true,
          );
          expect(
            (await admin.command(
              wire.CommandEnvelope(
                operationId: 'open-$role',
                command: wire.SupportCommand(
                  id: chat,
                  userId: role,
                  userRole: role,
                  basis: 'contact',
                  basisId: 'contact-$role',
                ),
              ),
            )).isRight(),
            true,
          );
          expect(
            (await api.command(
              wire.CommandEnvelope(
                operationId: 'settings-$role',
                command: wire.PreferencesCommand(
                  preference: wire.NotificationPreference(
                    userId: role,
                    role: role,
                    eventTypes: const ['chat_message'],
                    channels: const ['test-channel'],
                    soundRequested: true,
                  ),
                ),
              ),
            )).isRight(),
            true,
          );
          for (final locale in wire.Language.values) {
            await language.select(locale);
            expect(language.state.failure, isNull);
            final before =
                (await api.query(
                      const wire.PlatformInboxQuery(cursor: null, limit: 50),
                    )).getRight().toNullable()!
                    as wire.PlatformInboxQueryView;
            final id = 'native-$role-${locale.name}';
            expect(
              (await admin.command(
                wire.CommandEnvelope(
                  operationId: id,
                  command: wire.MessageCommand(
                    id: id,
                    chatId: chat,
                    original: 'SYNTHETIC PRIVATE NOTIFICATION BODY',
                    photoIds: const [],
                    sender: 'helpy',
                  ),
                ),
              )).isRight(),
              true,
            );
            final inbox =
                (await api.query(
                      const wire.PlatformInboxQuery(cursor: null, limit: 50),
                    )).getRight().toNullable()!
                    as wire.PlatformInboxQueryView;
            final event = inbox.events.singleWhere(
              (value) =>
                  value.type == 'chat_message' &&
                  value.resource?.id == chat &&
                  !before.events.any((old) => old.id == value.id),
            );
            Map<String, Object?>? payload;
            for (var attempt = 0; attempt < 8 && payload == null; attempt++) {
              await admin.post('/api/v1/test/background', {}, (value) => value);
              await for (final file in Directory(
                '${stand.directory.path}/notifications',
              ).list()) {
                if (file is! File ||
                    file.uri.pathSegments.last.startsWith('.')) {
                  continue;
                }
                final stored = jsonDecode(
                  await file.readAsString(),
                ) as Map<String, Object?>;
                final effect = jsonDecode(
                  utf8.decode(base64Decode(stored['bytes']! as String)),
                ) as Map<String, Object?>;
                final message = effect['message'];
                if (message is Map<String, Object?> &&
                    message['id'] == event.id) {
                  payload = message;
                }
              }
            }
            expect(payload, isNotNull);
            expect(payload!['locale'], locale.name);
            expect(payload['recipientId'], role);
            expect(payload['recipientRole'], role);
            expect(jsonEncode(payload), isNot(contains('SYNTHETIC PRIVATE')));
            await language.select(locale);
            expect(language.state.failure, isNull);
          }
          await Future.wait([
            language.select(wire.Language.th),
            language.select(wire.Language.ru),
            language.select(wire.Language.en),
          ]);
          expect(language.state.language, wire.Language.en);
          final cold = LanguageCubit(preference);
          expect(cold.state.language, wire.Language.en);
          await cold.close();
          api.close();
          await language.select(wire.Language.th);
          expect(language.state.failure, PreferenceFailure.unavailable);
          expect(sessions.current?.userId, role);
        } finally {
          await language.close();
          await sessions.dispose();
          api.close();
        }
      }
    } finally {
      admin.close();
      await stand.close();
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 3)));
  test('F5 FIN-07 NOT-03/04 native shared API restores the original repayment/preference intent after lost commit reply and Backend/client recreation', () async {
    final stand = await ControlledStand.open(),
        directory = await Directory.systemTemp.createTemp(
          'helpy-f5-activity-client-',
        );
    ApiTransport api = stand.transport();
    var storage = TestProtectedStorage(directory),
        sessions = ApiSessionRepository(api, storage);
    var repository = ApiActivityRepository(api, sessions, storage);
    try {
      expect(
        (await sessions.attach(await stand.token(api, 'master'))).isRight(),
        true,
      );
      final before = (await repository.load()).getRight().toNullable()!;
      expect(before.debt!.amount, '300');
      expect(
        before.financial.where((entry) => entry.kind == 'repayment').length,
        1,
      );
      expect(before.channels, contains('test-channel'));
      expect(before.sound, true);
      expect(before.activeRepaymentId, 'support-repayment');
      final admin = stand.transport();
      admin.openSession(await stand.token(admin, 'superadmin'));
      expect(
        (await admin.command(
          const wire.CommandEnvelope(
            operationId: 'close-existing-repayment-before-recovery',
            command: wire.CloseRepaymentCommand(
              requestId: 'support-repayment',
              reason: 'Synthetic authorized reconciliation',
            ),
          ),
        )).isRight(),
        true,
      );
      admin.close();
      expect(
        (await repository.load()).getRight().toNullable()!.activeRepaymentId,
        isNull,
      );
      storage.beforeWrite = (key, value) async {
        if (key.startsWith('activity-finance:')) {
          throw const ProtectedStorageException();
        }
      };
      expect(
        (await repository.requestRepayment('50')).getLeft().toNullable(),
        ActivityFailure.storage,
      );
      storage.beforeWrite = null;
      expect(
        (await repository.load()).getRight().toNullable()!.financial.length,
        before.financial.length,
      );
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      expect(
        (await repository.requestRepayment('50')).getLeft().toNullable(),
        ActivityFailure.uncertain,
      );
      final pending = (await repository.load())
          .getRight()
          .toNullable()!
          .pendingOperation;
      expect(pending, isNotNull);
      final slot = repository.key(ActivitySection.finance),
          original = await storage.read(slot);
      expect(
        (jsonDecode(original!) as Map<String, Object?>)['operationId'],
        pending,
      );
      expect(
        (await repository.load(section: ActivitySection.preferences))
            .getRight()
            .toNullable()!
            .pendingOperation,
        isNull,
      );
      // A prior combined-screen checkpoint migrates without changing its ID.
      await storage.write(repository.key(), original);
      await storage.remove(slot);
      await sessions.dispose();
      api.close();
      await stand.restart();
      api = stand.transport();
      storage = TestProtectedStorage(directory);
      sessions = ApiSessionRepository(api, storage);
      expect((await sessions.restore()).isRight(), true);
      repository = ApiActivityRepository(api, sessions, storage);
      final restored = (await repository.load()).getRight().toNullable()!;
      expect(restored.pendingOperation, pending);
      expect(await storage.read(repository.key()), isNull);
      expect(
        await storage.read(repository.key(ActivitySection.finance)),
        original,
      );
      expect(
        restored.financial.where((entry) => entry.amount == '50').length,
        1,
      );
      expect((await repository.requestRepayment('999')).isRight(), true);
      final reconciled = (await repository.load()).getRight().toNullable()!;
      expect(
        reconciled.financial.where((entry) => entry.amount == '50').length,
        1,
      );
      expect(reconciled.pendingOperation, isNull);
      expect(reconciled.debt!.amount, '300');
      final exact = (await repository.resource(
        'repayment',
        'support-repayment',
      )).getRight().toNullable()!;
      expect(exact.id, 'support-repayment');
      expect(exact.financialRecord!.kind, 'repayment');
      expect(exact.financialRecord!.amount, '100');
      await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value,
      );
      expect(
        (await repository.preferences(
          ['payment_status'],
          [],
          true,
        )).getLeft().toNullable(),
        ActivityFailure.uncertain,
      );
      final preferenceId = (await repository.load())
          .getRight()
          .toNullable()!
          .pendingOperation;
      expect(preferenceId, isNotNull);
      expect((await repository.retry()).isRight(), true);
      final settings = (await repository.load()).getRight().toNullable()!;
      expect(settings.events, ['payment_status']);
      expect(settings.channels, isEmpty);
      expect(settings.sound, true);
      await sessions.signOut();
      expect(
        (await repository.load()).getLeft().toNullable(),
        ActivityFailure.denied,
      );
      expect(
        (await sessions.attach(await stand.token(api, 'client'))).isRight(),
        true,
      );
      final client = (await repository.load()).getRight().toNullable()!;
      expect(client.financial, isEmpty);
      expect(client.debt, isNull);
      expect(client.events, contains('payment_status'));
      expect(client.pendingOperation, isNull);
      expect(
        (await repository.resource(
          'repayment',
          'support-repayment',
        )).getLeft().toNullable(),
        ActivityFailure.denied,
      );
      expect(
        (await repository.requestRepayment('10')).getLeft().toNullable(),
        ActivityFailure.denied,
      );
      expect(stand.errors.toString(), isEmpty);
    } finally {
      await sessions.dispose();
      api.close();
      await stand.close();
      await directory.delete(recursive: true);
    }
  }, timeout: const Timeout(Duration(minutes: 2)));
}
