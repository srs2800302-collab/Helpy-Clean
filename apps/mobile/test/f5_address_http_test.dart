import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/storage/protected_storage.dart';
import 'package:helpy_mobile/features/address/data/api_address_repository.dart';
import 'package:helpy_mobile/features/address/domain/address_repository.dart';
import 'package:helpy_mobile/features/address/presentation/address_cubit.dart';

import 'f5_storage_fixture.dart';
import 'f5_stand_fixture.dart';

class _RealHttp extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('PASS5 RES-07 a real concurrent scope edit defeats a stale address envelope, while a lost-result retry keeps its exact saved revision', () async {
    final stand = await ControlledStand.open(),
        api = stand.transport(),
        storage = TestProtectedStorage();
    final sessions = ApiSessionRepository(api, storage);
    final actual = ApiAddressRepository(api, sessions, storage);
    try {
      expect(
        (await sessions.attach(await stand.token(api, 'client'))).isRight(),
        true,
      );
      final record = (await actual.read('address-draft'))
          .getRight()
          .toNullable()!;
      storage.beforeWrite = (key, value) async {
        if (!key.startsWith('address:') ||
            (jsonDecode(value) as Map<String, Object?>)['envelope'] == null) {
          return;
        }
        storage.beforeWrite = null;
        final current =
            (await api.query(const wire.JobQuery(jobId: 'address-draft')))
                    .getRight()
                    .toNullable()!
                as wire.JobQueryView;
        final newer = wire.JobDraft(
          items: current.job.items,
          cep: wire.DecimalMoney('7777'),
          publicAddress: current.job.publicAddress,
          address: current.job.address!,
          point: current.job.point,
          details: const wire.PrivateAddressDetails(
            building: 'CONCURRENT BUILDING',
          ),
        );
        expect(
          (await api.command(
            wire.CommandEnvelope(
              operationId: 'independent-scope-edit',
              command: wire.EditDraftCommand(
                jobId: 'address-draft',
                draft: newer,
                expectedDraftRevision: current.job.draftRevision,
              ),
            ),
          )).isRight(),
          true,
        );
      };
      expect(
        (await actual.save(
          'address-draft',
          record.input.copyWith(
            publicAddress: 'STALE PUBLIC STREET',
            building: 'CONCURRENT BUILDING',
          ),
          'stale-address',
          baseline: AddressBaseline.fromRecord(record),
        )).getLeft().toNullable(),
        AddressFailure.conflict,
      );
      final newer =
          (await api.query(const wire.JobQuery(jobId: 'address-draft')))
                  .getRight()
                  .toNullable()!
              as wire.JobQueryView;
      expect(newer.job.cep.value, '7777');
      expect(newer.job.draftRevision, 'independent-scope-edit');
      expect(newer.job.publicAddress, isNot('STALE PUBLIC STREET'));
      expect(
        (await actual.save(
          'address-draft',
          record.input,
          'stale-again',
          baseline: AddressBaseline.fromRecord(record),
        )).getLeft().toNullable(),
        AddressFailure.conflict,
      );
      final latest = (await actual.read('address-draft'))
          .getRight()
          .toNullable()!;
      await actual.discardDraft('address-draft');
      expect(
        (await actual.checkpoint(
          'address-draft',
          latest.input.copyWith(publicAddress: 'Temporary street'),
          baseline: AddressBaseline.fromRecord(latest),
        )).isRight(),
        true,
      );
      expect(
        (await actual.checkpoint(
          'address-draft',
          latest.input,
          baseline: AddressBaseline.fromRecord(latest),
        )).isRight(),
        true,
      );
      final reopened = ApiAddressRepository(api, sessions, storage);
      expect(
        (await reopened.recover('address-draft'))
            .getRight()
            .toNullable()!
            .input
            .sameAs(latest.input),
        true,
      );
      expect(
        (await api.command(
          wire.CommandEnvelope(
            operationId: 'scope-only-edit',
            command: wire.EditDraftCommand(
              jobId: 'address-draft',
              expectedDraftRevision: newer.job.draftRevision,
              draft: wire.JobDraft(
                items: newer.job.items,
                cep: wire.DecimalMoney('8888'),
                publicAddress: newer.job.publicAddress,
                address: newer.job.address!,
                point: newer.job.point,
                details: newer.job.details,
              ),
            ),
          ),
        )).isRight(),
        true,
      );
      await api.post('/api/v1/test/drop-next-response', {}, (value) => value);
      expect(
        (await actual.save(
          'address-draft',
          record.input.copyWith(
            publicAddress: 'CURRENT PUBLIC STREET',
            building: 'CONCURRENT BUILDING',
          ),
          'unknown-address',
          baseline: AddressBaseline.fromRecord(latest),
        )).getLeft().toNullable(),
        AddressFailure.unknownOutcome,
      );
      final restored = ApiAddressRepository(api, sessions, storage);
      expect(
        (await restored.recover('address-draft'))
            .getRight()
            .toNullable()!
            .operationId,
        'unknown-address',
      );
      expect(
        (await restored.save(
          'address-draft',
          record.input,
          'unknown-address',
        )).isRight(),
        true,
      );
      final saved =
          (await api.query(const wire.JobQuery(jobId: 'address-draft')))
                  .getRight()
                  .toNullable()!
              as wire.JobQueryView;
      expect(saved.job.cep.value, '8888');
      expect(saved.job.publicAddress, 'CURRENT PUBLIC STREET');
      final count = await api.post('/api/v1/test/operation-count', {
        'operationId': 'unknown-address',
      }, (value) => (value as Map<String, Object?>)['events']);
      expect(count.getRight().toNullable(), 1);
      await restored.dispose();
    } finally {
      await actual.dispose();
      await sessions.dispose();
      api.close();
      await stand.close();
    }
    expect(stand.errors.toString(), isEmpty);
  }, timeout: const Timeout(Duration(minutes: 2)));
  test('F5 ADR/API real Flutter repositories share persistent Backend HTTP, preserve a committed mutation key after response loss and enforce master view', () async {
    final backendDirectory = await Directory.systemTemp.createTemp(
      'helpy-f5-server-',
    );
    final errors = StringBuffer();
    Process? process;
    Future<int> start([int port = 0]) async {
      final started = await Process.start(
        'node',
        ['test/f5-mobile-address-server.mjs'],
        workingDirectory: '../backend',
        environment: {
          'NODE_ENV': 'test',
          'HELPY_F5_TEST_ONLY': 'true',
          'HELPY_F5_STORAGE': backendDirectory.path,
          'PORT': '$port',
        },
      );
      process = started;
      started.stderr.transform(utf8.decoder).listen(errors.write);
      final ready = await started.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .first
          .timeout(const Duration(seconds: 30));
      return (jsonDecode(ready) as Map<String, Object?>)['port']! as int;
    }

    ApiTransport? api;
    ApiSessionRepository? sessions;
    ApiAddressRepository? addresses;
    AddressCubit? cubit;
    final directory = await Directory.systemTemp.createTemp('helpy-f5-client-');
    try {
      final port = await start();
      api = ApiTransport(
        baseUrl: 'http://127.0.0.1:$port',
        localTest: true,
        client: _RealHttp().createHttpClient(null),
      );
      final storage = TestProtectedStorage(directory);
      sessions = ApiSessionRepository(api, storage);
      addresses = ApiAddressRepository(api, sessions, storage);
      cubit = AddressCubit(addresses, sessions);
      Future<String> token(String fixture) async {
        final value = await api!.post(
          '/api/v1/test/session',
          {'fixture': fixture},
          (value) {
            if (value is! Map<String, Object?> ||
                value.length != 2 ||
                value['token'] is! String ||
                value['expiresAt'] is! int) {
              throw const FormatException('Invalid controlled session');
            }
            return value['token']! as String;
          },
        );
        expect(value.isRight(), true);
        return value.getRight().toNullable()!;
      }

      expect((await sessions.attach(await token('client'))).isRight(), true);
      expect(sessions.current!.role, UserRole.client);
      await cubit.load('address-draft');
      expect(cubit.state.record!.canEdit, true);
      expect(cubit.state.record!.tiles, isNotNull);
      final beforeSave = cubit.state.record!.input;
      expect(
        cubit.state.input!.legacyAddress,
        'LEGACY PRIVATE ADDRESS SYNTHETIC',
      );
      await cubit.selectPoint(const GeographicPoint(14, 101), 'en');
      expect(cubit.state.geocodingFailed, false);
      expect(cubit.state.input!.publicAddress, 'Synthetic Road');
      cubit.edit(
        cubit.state.input!.copyWith(
          building: 'Synthetic building',
          floor: '7',
          unit: '17',
        ),
      );
      expect(cubit.state.input!.point, isNull);
      await cubit.selectPoint(const GeographicPoint(14, 101), 'en');
      expect(cubit.state.input!.building, 'Synthetic building');
      storage.beforeWrite = (key, value) async {
        if (key.startsWith('address:') &&
            (jsonDecode(value) as Map<String, Object?>)['envelope'] != null) {
          throw const ProtectedStorageException();
        }
      };
      await cubit.save();
      expect(cubit.state.failure, AddressFailure.storage);
      expect(cubit.state.pendingOperation, isNull);
      expect(
        (await addresses.read('address-draft'))
            .getRight()
            .toNullable()!
            .input
            .sameAs(beforeSave),
        true,
      );
      final writing = Completer<Map<String, Object?>>(),
          release = Completer<void>();
      storage.beforeWrite = (key, value) async {
        final record = jsonDecode(value) as Map<String, Object?>;
        if (key.startsWith('address:') && record['envelope'] != null) {
          writing.complete(record['envelope']! as Map<String, Object?>);
          await release.future;
        }
      };
      final armed = await api.post(
        '/api/v1/test/drop-next-response',
        <String, Object?>{},
        (value) => value is Map<String, Object?> && value['armed'] == true,
      );
      expect(armed.getRight().toNullable(), true);
      final saving = cubit.save();
      final persisted = await writing.future;
      final noEffect = await api.post('/api/v1/test/operation-count', {
        'operationId': persisted['operationId'],
      }, (value) => (value! as Map<String, Object?>)['events']);
      expect(noEffect.getRight().toNullable(), 0);
      release.complete();
      await saving;
      storage.beforeWrite = null;
      expect(cubit.state.failure, AddressFailure.unknownOutcome);
      final operation = cubit.state.pendingOperation;
      expect(operation, isNotNull);
      expect(
        (await addresses.save(
          'another-job',
          cubit.state.input!,
          operation!,
        )).getLeft().toNullable(),
        AddressFailure.conflict,
      );
      await cubit.close();
      await addresses.dispose();
      await sessions.dispose();
      api.close();
      final oldPid = process!.pid;
      process!.kill(ProcessSignal.sigkill);
      await process!.exitCode.timeout(const Duration(seconds: 10));
      expect(await start(port), port);
      expect(process!.pid, isNot(oldPid));
      // New Backend process and new client objects share only their saved files.
      api = ApiTransport(
        baseUrl: 'http://127.0.0.1:$port',
        localTest: true,
        client: _RealHttp().createHttpClient(null),
      );
      final reopened = TestProtectedStorage(directory);
      sessions = ApiSessionRepository(api, reopened);
      expect((await sessions.restore()).isRight(), true);
      addresses = ApiAddressRepository(api, sessions, reopened);
      cubit = AddressCubit(addresses, sessions);
      await cubit.load('address-draft');
      expect(cubit.state.pendingOperation, operation);
      expect(cubit.state.input!.unit, '17');
      final notReplayed = await api.post('/api/v1/test/operation-count', {
        'operationId': operation,
      }, (value) => (value! as Map<String, Object?>)['events']);
      expect(notReplayed.getRight().toNullable(), 1);
      await cubit.save();
      expect(cubit.state.saved, true);
      expect(
        cubit.state.input!.legacyAddress,
        'LEGACY PRIVATE ADDRESS SYNTHETIC',
      );
      final originalFullAddress = cubit.state.record!.fullAddress;
      await cubit.save();
      expect(cubit.state.saved, true);
      expect(cubit.state.record!.fullAddress, originalFullAddress);
      expect(cubit.state.input!.point!.latitude, 14);
      expect(cubit.state.input!.unit, '17');
      final count = await api.post('/api/v1/test/operation-count', {
        'operationId': operation,
      }, (value) => (value! as Map<String, Object?>)['events']);
      expect(count.getRight().toNullable(), 1);
      await sessions.signOut();
      expect(await reopened.read('session'), isNull);
      expect(await directory.list().isEmpty, true);
      expect(cubit.state.record, isNull);
      expect(cubit.state.input, isNull);
      expect((await sessions.attach(await token('master'))).isRight(), true);
      final working = (await addresses.read('address-working'))
          .getRight()
          .toNullable()!;
      expect(working.canEdit, false);
      expect(working.input.point, isNotNull);
      expect(working.input.unit, '101');
      expect(
        (await addresses.save(
          'address-working',
          working.input,
          'forged-master-mutation',
        )).getLeft().toNullable(),
        AddressFailure.denied,
      );
      await cubit.load('address-working');
      expect(cubit.state.input!.unit, '101');
      final revoked = await api.post(
        '/api/v1/test/revoke-session',
        <String, Object?>{},
        (value) => (value! as Map<String, Object?>)['revoked'],
      );
      expect(revoked.getRight().toNullable(), true);
      expect(
        (await sessions.refresh()).getLeft().toNullable(),
        SessionFailure.denied,
      );
      expect(cubit.state.input, isNull);
      expect(await reopened.read('session'), isNull);
    } finally {
      await cubit?.close();
      await addresses?.dispose();
      await sessions?.dispose();
      api?.close();
      process?.kill();
      await process?.exitCode.timeout(const Duration(seconds: 10));
      await directory.delete(recursive: true);
      await backendDirectory.delete(recursive: true);
    }
    expect(errors.toString(), isEmpty);
  });
}
