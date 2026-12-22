import 'dart:convert';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../../core/api_transport.dart';
import '../../../core/new_operation_id.dart' as ids;
import '../../../core/session/domain/session_repository.dart';
import '../../../core/storage/protected_storage.dart';
import '../domain/address_repository.dart';

final class ApiAddressRepository
    implements
        AddressRepository,
        PlaceSearchRepository,
        AddressDraftRepository {
  ApiAddressRepository(this.api, this.sessions, this.storage);
  final ApiTransport api;
  final SessionRepository sessions;
  final ProtectedStorage storage;
  final Set<String> _saving = {};
  AddressFailure failure(TransportFailure value) => value.outcomeUnknown
      ? AddressFailure.unknownOutcome
      : switch (value.kind) {
          TransportFailureKind.denied => AddressFailure.denied,
          TransportFailureKind.network => AddressFailure.network,
          TransportFailureKind.timeout => AddressFailure.timeout,
          TransportFailureKind.configuration || TransportFailureKind.api =>
            value.code == wire.ApiErrorCode.Conflict ||
                    value.code == wire.ApiErrorCode.StaleRevision
                ? AddressFailure.conflict
                : value.code == wire.ApiErrorCode.InvalidScope
                ? AddressFailure.invalid
                : AddressFailure.unavailable,
          TransportFailureKind.invalid => AddressFailure.invalid,
        };
  @override
  Future<Either<AddressFailure, PlaceResult>> search(
    String jobId,
    String text,
    String locale,
  ) async {
    final epoch = sessions.epoch;
    if (sessions.current?.role != UserRole.client) {
      return const Left(AddressFailure.denied);
    }
    final result = await api.query(
      wire.SearchPlaceQuery(jobId: jobId, text: text, locale: locale),
    );
    if (epoch != sessions.epoch || sessions.current?.role != UserRole.client) {
      return const Left(AddressFailure.denied);
    }
    return result.fold(
      (value) => Left(failure(value)),
      (value) => value is wire.SearchPlaceQueryView
          ? Right(
              PlaceResult(
                GeographicPoint(
                  value.point.latitude.toDouble(),
                  value.point.longitude.toDouble(),
                ),
                value.publicAddress,
                building: value.building,
                verifiedInput: switch (value.verifiedInput) {
                  'street' => SearchInputMatch.street,
                  'building' => SearchInputMatch.building,
                  'street_and_building' => SearchInputMatch.streetAndBuilding,
                  _ => null,
                },
              ),
            )
          : const Left(AddressFailure.invalid),
    );
  }

  GeographicPoint? point(wire.GeoPoint? value) => value == null
      ? null
      : GeographicPoint(value.latitude.toDouble(), value.longitude.toDouble());
  bool usableMap(wire.MapConfiguration value) {
    final tile = Uri.tryParse(
      value.urlTemplate
          .replaceAll('{z}', '0')
          .replaceAll('{x}', '0')
          .replaceAll('{y}', '0'),
    );
    final attribution = Uri.tryParse(value.attributionUrl);
    return tile != null &&
        tile.scheme == 'https' &&
        tile.host.isNotEmpty &&
        tile.userInfo.isEmpty &&
        !tile.hasQuery &&
        !tile.hasFragment &&
        attribution != null &&
        attribution.scheme == 'https' &&
        attribution.host.isNotEmpty &&
        attribution.userInfo.isEmpty &&
        value.attribution.trim().isNotEmpty &&
        value.userAgent.trim().isNotEmpty;
  }

  JobAddress map(wire.JobProjection job, wire.MapConfiguration? map) =>
      JobAddress(
        jobId: job.id,
        canEdit:
            sessions.current?.role == UserRole.client && job.state == 'draft',
        fullAddress: job.address,
        input: AddressInput(
          publicAddress: job.publicAddress,
          point: point(job.point),
          building: job.details?.building ?? job.building ?? '',
          floor: job.details?.floor ?? '',
          unit: job.details?.unit ?? '',
          legacyAddress:
              job.details?.legacyAddress ??
              (job.details?.building == null &&
                      job.details?.floor == null &&
                      job.details?.unit == null &&
                      job.address != job.publicAddress
                  ? job.address ?? ''
                  : ''),
        ),
        tiles: map == null || !usableMap(map)
            ? null
            : MapTiles(
                urlTemplate: map.urlTemplate,
                attribution: map.attribution,
                attributionUrl: map.attributionUrl,
                userAgent: map.userAgent,
                initialCenter: point(map.initialCenter)!,
                initialZoom: map.initialZoom.toDouble(),
              ),
      );

  Future<Either<AddressFailure, wire.JobProjection>> job(String jobId) async =>
      (await api.query(wire.JobQuery(jobId: jobId)))
          .mapLeft(failure)
          .flatMap(
            (value) => value is wire.JobQueryView
                ? Right(value.job)
                : const Left(AddressFailure.invalid),
          );

  @override
  Future<Either<AddressFailure, JobAddress>> read(String jobId) async {
    final epoch = sessions.epoch, loaded = await job(jobId);
    if (epoch != sessions.epoch) {
      return const Left(AddressFailure.denied);
    }
    final value = loaded.getRight().toNullable();
    if (value == null) {
      final reason = loaded.getLeft().toNullable()!;
      if (reason == AddressFailure.denied &&
          sessions.current?.role == UserRole.client) {
        try {
          await storage.remove(_key(jobId));
        } on ProtectedStorageException {
          // Authorization is still denied; local storage cannot restore access.
        }
      }
      return Left(reason);
    }
    final configured = await api.query(const wire.ConfigurationQuery());
    if (epoch != sessions.epoch) {
      return const Left(AddressFailure.denied);
    }
    final config = configured.getRight().toNullable();
    return Right(
      map(value, config is wire.ConfigurationQueryView ? config.map : null),
    );
  }

  @override
  Future<Either<AddressFailure, JobAddress>> save(
    String jobId,
    AddressInput input,
    String operationId, {
    AddressBaseline? baseline,
    bool replay = false,
  }) async {
    if (sessions.current?.role != UserRole.client) {
      return const Left(AddressFailure.denied);
    }
    final epoch = sessions.epoch, key = _key(jobId);
    if (!_saving.add(key)) {
      return const Left(AddressFailure.conflict);
    }
    var submitted = replay;
    try {
      final journal = _decode(jobId, await storage.read(key));
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (baseline == null && journal?.envelope == null) {
        return Left(
          replay ? AddressFailure.unknownOutcome : AddressFailure.conflict,
        );
      }
      final loaded = await job(jobId);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      final existing = loaded.getRight().toNullable();
      if (existing == null) {
        final reason = loaded.getLeft().toNullable()!;
        // No envelope has been sent here. If a durable intent already exists,
        // however, its outcome must remain uncertain until a replay succeeds.
        final stored = await storage.read(key);
        if (epoch != sessions.epoch) {
          return const Left(AddressFailure.denied);
        }
        final prior = _decode(jobId, stored);
        if (reason == AddressFailure.denied) {
          await storage.remove(key);
          return Left(reason);
        }
        if (replay || prior?.envelope?.operationId == operationId) {
          return const Left(AddressFailure.unknownOutcome);
        }
        return Left(_unknown(reason) ? AddressFailure.unavailable : reason);
      }
      final stored = await storage.read(key);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      final prior = _decode(jobId, stored);
      final storedEnvelope = prior?.envelope;
      final wire.CommandEnvelope envelope;
      if (storedEnvelope != null) {
        if (storedEnvelope.operationId != operationId) {
          return const Left(AddressFailure.conflict);
        }
        envelope = storedEnvelope;
        final pending = prior!;
        input = pending.input;
        baseline = pending.baseline;
        submitted = true;
      } else {
        if (replay) {
          return const Left(AddressFailure.unknownOutcome);
        }
        if (!input.validForConfirmation) {
          return const Left(AddressFailure.invalid);
        }
        if (existing.state != 'draft' || existing.draftRevision == null) {
          return const Left(AddressFailure.conflict);
        }
        // An unsent journal is authoritative about the original editing base.
        // Never silently rebase a recovered draft onto a newer address.
        if (prior != null) {
          final persisted = prior.baseline;
          if (persisted == null ||
              baseline == null ||
              !persisted.input.sameAs(baseline.input) ||
              persisted.fullAddress != baseline.fullAddress) {
            return const Left(AddressFailure.conflict);
          }
        }
        if (baseline == null || !baseline.matches(map(existing, null))) {
          return const Left(AddressFailure.conflict);
        }
        final details = wire.PrivateAddressDetails(
          building: input.building.trim().isEmpty
              ? null
              : input.building.trim(),
          floor: input.floor.trim().isEmpty ? null : input.floor.trim(),
          unit: input.unit.trim().isEmpty ? null : input.unit.trim(),
          legacyAddress: input.legacyAddress.trim().isEmpty
              ? null
              : input.legacyAddress,
        );
        final components = [
          input.publicAddress,
          input.building,
          input.floor,
          input.unit,
          input.legacyAddress,
        ].where((value) => value.trim().isNotEmpty).toList(growable: false);
        final command = wire.EditDraftCommand(
          jobId: jobId,
          // Merge only unrelated scope changes, then use the exact fresh CAS.
          expectedDraftRevision: existing.draftRevision,
          draft: wire.JobDraft(
            items: existing.items,
            cep: existing.cep,
            publicAddress: input.publicAddress,
            address: components.join(', '),
            details: details,
            point: wire.GeoPoint(
              latitude: input.point!.latitude,
              longitude: input.point!.longitude,
            ),
          ),
        );
        envelope = wire.CommandEnvelope.fromJson(
          wire.CommandEnvelope(
            operationId: operationId,
            command: command,
          ).toJson(),
        );
        await storage.write(key, _encode(jobId, input, baseline, envelope));
        if (epoch != sessions.epoch) {
          return const Left(AddressFailure.denied);
        }
        submitted = true;
      }
      final saved = await api.command(envelope);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (saved.isLeft()) {
        final reason = failure(saved.getLeft().toNullable()!);
        if (!_unknown(reason)) {
          if (reason == AddressFailure.denied) {
            await storage.remove(key);
          } else {
            await storage.write(key, _encode(jobId, input, baseline, null));
          }
          submitted = false;
        }
        return Left(reason);
      }
      final reread = await read(jobId);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (reread.isLeft()) {
        return reread.getLeft().toNullable() == AddressFailure.denied
            ? const Left(AddressFailure.denied)
            : const Left(AddressFailure.unknownOutcome);
      }
      final current = reread.getRight().toNullable()!;
      final confirmed = current.input.withProvenanceFrom(input);
      if (current.canEdit) {
        // Keep only clean provenance, not a second or stale unsent draft.
        await storage.write(
          key,
          _encode(
            jobId,
            confirmed,
            AddressBaseline(confirmed, current.fullAddress),
            null,
          ),
        );
      } else {
        await storage.remove(key);
      }
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      return Right(
        JobAddress(
          jobId: current.jobId,
          canEdit: current.canEdit,
          input: confirmed,
          fullAddress: current.fullAddress,
          tiles: current.tiles,
        ),
      );
    } on ProtectedStorageException {
      return Left(
        submitted ? AddressFailure.unknownOutcome : AddressFailure.storage,
      );
    } on FormatException {
      return Left(
        submitted ? AddressFailure.unknownOutcome : AddressFailure.invalid,
      );
    } finally {
      _saving.remove(key);
    }
  }

  bool _unknown(AddressFailure failure) => [
    AddressFailure.unknownOutcome,
    AddressFailure.network,
    AddressFailure.timeout,
  ].contains(failure);

  String _key(String jobId) =>
      'address:${jsonEncode([api.baseUrl, sessions.current?.userId, sessions.current?.role.name, jobId])}';

  Map<String, Object?> _encodeInput(AddressInput input) => {
    'publicAddress': input.publicAddress,
    'building': input.building,
    'floor': input.floor,
    'unit': input.unit,
    'legacyAddress': input.legacyAddress,
    'point': input.point == null
        ? null
        : {
            'latitude': input.point!.latitude,
            'longitude': input.point!.longitude,
          },
    'publicAutomatic': input.publicAutomatic,
    'buildingAutomatic': input.buildingAutomatic,
    if (input.geocodingLanguage != null)
      'geocodingLanguage': input.geocodingLanguage,
  };

  String _encode(
    String jobId,
    AddressInput input,
    AddressBaseline? baseline,
    wire.CommandEnvelope? envelope,
  ) => jsonEncode({
    'version': 2,
    'jobId': jobId,
    'input': _encodeInput(input),
    'baseline': baseline == null
        ? null
        : {
            'input': _encodeInput(baseline.input),
            'fullAddress': baseline.fullAddress,
          },
    'envelope': envelope?.toJson(),
  });

  AddressInput _decodeInput(Object? raw, {required bool legacy}) {
    const strings = [
      'publicAddress',
      'building',
      'floor',
      'unit',
      'legacyAddress',
    ];
    if (raw is! Map<String, Object?> ||
        raw.length !=
            (legacy ? 6 : (raw.containsKey('geocodingLanguage') ? 9 : 8)) ||
        !raw.containsKey('point') ||
        strings.any((key) => raw[key] is! String) ||
        (!legacy &&
            (raw['publicAutomatic'] is! bool ||
                raw['buildingAutomatic'] is! bool ||
                raw.containsKey('geocodingLanguage') &&
                    !['en', 'th'].contains(raw['geocodingLanguage'])))) {
      throw const FormatException('Invalid address journal input');
    }
    final coordinate = raw['point'] == null
        ? null
        : wire.GeoPoint.fromJson(raw['point']);
    return AddressInput(
      publicAddress: raw['publicAddress']! as String,
      building: raw['building']! as String,
      floor: raw['floor']! as String,
      unit: raw['unit']! as String,
      legacyAddress: raw['legacyAddress']! as String,
      point: point(coordinate),
      publicAutomatic: raw['publicAutomatic'] == true,
      buildingAutomatic: raw['buildingAutomatic'] == true,
      geocodingLanguage: raw['geocodingLanguage'] as String?,
    );
  }

  _AddressJournal? _decode(String jobId, String? stored) {
    if (stored == null) {
      return null;
    }
    final Object? value = jsonDecode(stored);
    if (value is! Map<String, Object?> ||
        value['jobId'] != jobId ||
        !value.containsKey('envelope') ||
        !(value['version'] == 1 && value.length == 4 ||
            value['version'] == 2 &&
                value.length == 5 &&
                value.containsKey('baseline'))) {
      throw const FormatException('Invalid address journal');
    }
    final legacy = value['version'] == 1;
    final input = _decodeInput(value['input'], legacy: legacy);
    final rawBase = value['baseline'];
    AddressBaseline? baseline;
    if (rawBase != null) {
      if (rawBase is! Map<String, Object?> ||
          rawBase.length != 2 ||
          !rawBase.containsKey('fullAddress') ||
          (rawBase['fullAddress'] != null &&
              rawBase['fullAddress'] is! String)) {
        throw const FormatException('Invalid address journal baseline');
      }
      baseline = AddressBaseline(
        _decodeInput(rawBase['input'], legacy: false),
        rawBase['fullAddress'] as String?,
      );
    }
    final envelope = value['envelope'] == null
        ? null
        : wire.CommandEnvelope.fromJson(value['envelope']);
    if (envelope != null) {
      final command = envelope.command;
      if (command is! wire.EditDraftCommand || command.jobId != jobId) {
        throw const FormatException('Invalid address journal command');
      }
    }
    return _AddressJournal(input, baseline, envelope);
  }

  @override
  Future<Either<AddressFailure, AddressRecovery?>> recover(String jobId) async {
    if (sessions.current?.role != UserRole.client) {
      return const Right(null);
    }
    final epoch = sessions.epoch, key = _key(jobId);
    try {
      // A stored screen is never authorization to show an old private address.
      final authorized = await job(jobId);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (authorized.isLeft()) {
        final reason = authorized.getLeft().toNullable()!;
        if (reason == AddressFailure.denied) {
          await storage.remove(key);
        }
        return Left(reason);
      }
      final current = authorized.getRight().toNullable()!;
      if (current.state != 'draft') {
        return const Right(null);
      }
      final stored = await storage.read(key);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      final journal = _decode(jobId, stored);
      if (journal == null) {
        return const Right(null);
      }
      final baseline = journal.baseline;
      if (journal.envelope == null &&
          baseline != null &&
          journal.input.sameAs(baseline.input) &&
          !baseline.matches(map(current, null))) {
        // Old clean provenance cannot resurrect a replaced server address.
        return const Right(null);
      }
      return Right(
        AddressRecovery(
          journal.input,
          journal.envelope?.operationId,
          baseline: baseline,
        ),
      );
    } on ProtectedStorageException {
      return const Left(AddressFailure.storage);
    } on FormatException {
      return const Left(AddressFailure.invalid);
    }
  }

  @override
  Future<Either<AddressFailure, Unit>> checkpoint(
    String jobId,
    AddressInput input, {
    AddressBaseline? baseline,
  }) async {
    if (sessions.current?.role != UserRole.client) {
      return const Left(AddressFailure.denied);
    }
    final epoch = sessions.epoch, key = _key(jobId);
    try {
      if (_saving.contains(key)) {
        return const Right(unit);
      }
      final stored = await storage.read(key);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (_saving.contains(key)) {
        return const Right(unit);
      }
      if (_decode(jobId, stored)?.envelope != null) {
        return const Left(AddressFailure.conflict);
      }
      // Write the clean state too: it supersedes any previous dirty checkpoint.
      await storage.write(key, _encode(jobId, input, baseline, null));
      return epoch == sessions.epoch
          ? const Right(unit)
          : const Left(AddressFailure.denied);
    } on ProtectedStorageException {
      return const Left(AddressFailure.storage);
    } on FormatException {
      return const Left(AddressFailure.invalid);
    }
  }

  @override
  Future<Either<AddressFailure, PlaceResult>> reverse(
    String jobId,
    GeographicPoint value,
    String locale,
  ) async {
    final epoch = sessions.epoch;
    final result = await api.query(
      wire.ReverseGeocodeQuery(
        jobId: jobId,
        point: wire.GeoPoint(
          latitude: value.latitude,
          longitude: value.longitude,
        ),
        locale: locale,
      ),
    );
    if (epoch != sessions.epoch || sessions.current == null) {
      return const Left(AddressFailure.denied);
    }
    return result
        .mapLeft(failure)
        .flatMap(
          (value) => value is wire.ReverseGeocodeQueryView
              ? Right(
                  PlaceResult(
                    GeographicPoint(
                      value.point.latitude.toDouble(),
                      value.point.longitude.toDouble(),
                    ),
                    value.publicAddress,
                    building: value.building,
                  ),
                )
              : const Left(AddressFailure.invalid),
        );
  }

  @override
  String newOperationId() => ids.newOperationId();

  @override
  Future<Either<AddressFailure, Unit>> discardDraft(String jobId) async {
    if (sessions.current?.role != UserRole.client) {
      return const Left(AddressFailure.denied);
    }
    final epoch = sessions.epoch, key = _key(jobId);
    try {
      final stored = await storage.read(key);
      if (epoch != sessions.epoch) {
        return const Left(AddressFailure.denied);
      }
      if (_saving.contains(key)) {
        return const Left(AddressFailure.conflict);
      }
      final journal = _decode(jobId, stored);
      if (journal?.envelope != null) {
        return const Right(unit);
      }
      final baseline = journal?.baseline;
      if (baseline != null) {
        await storage.write(
          key,
          _encode(jobId, baseline.input, baseline, null),
        );
      } else {
        await storage.remove(key);
      }
      return epoch == sessions.epoch
          ? const Right(unit)
          : const Left(AddressFailure.denied);
    } on ProtectedStorageException {
      return const Left(AddressFailure.storage);
    } on FormatException {
      return const Left(AddressFailure.invalid);
    }
  }

  Future<void> dispose() async {}
}

final class _AddressJournal {
  const _AddressJournal(this.input, this.baseline, this.envelope);
  final AddressInput input;
  final AddressBaseline? baseline;
  final wire.CommandEnvelope? envelope;
}
