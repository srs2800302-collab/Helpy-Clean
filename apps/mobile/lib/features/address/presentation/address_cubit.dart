import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_map/flutter_map.dart' show TileProvider;
import 'package:fpdart/fpdart.dart' show Either, Left;

import '../../../core/session/domain/session_repository.dart';
import '../domain/address_repository.dart';

final class AddressState {
  const AddressState({
    this.record,
    this.input,
    this.preview,
    this.loading = false,
    this.saving = false,
    this.geocoding = false,
    this.dirty = false,
    this.saved = false,
    this.failure,
    this.geocodingFailed = false,
    this.pendingOperation,
  });
  final JobAddress? record;
  final AddressInput? input;
  final PlaceResult? preview;
  final bool loading, saving, geocoding, dirty, saved, geocodingFailed;
  final AddressFailure? failure;
  final String? pendingOperation;
  bool get canConfirm =>
      record?.canEdit == true &&
      !saving &&
      !geocoding &&
      (pendingOperation != null ||
          (!geocodingFailed &&
              dirty &&
              (input?.validForConfirmation == true || preview != null)));
}

final class AddressCubit extends Cubit<AddressState> {
  AddressCubit(
    this.repository,
    this.sessions, {
    this.location,
    this.createTileProvider,
  }) : super(const AddressState()) {
    _session = sessions.changes.listen((identity) {
      if (identity == null && !isClosed) {
        _generation++;
        _intent = null;
        _baseline = null;
        emit(const AddressState(failure: AddressFailure.denied));
      }
    });
  }
  final AddressRepository repository;
  final SessionRepository sessions;
  final LocationPort? location;
  final TileProvider Function()? createTileProvider;
  late final StreamSubscription<CurrentIdentity?> _session;
  int _generation = 0;
  bool _checkpointRequested = false;
  Future<void>? _checkpointTask;
  AddressInput? _intent;
  bool _refreshing = false;
  AddressBaseline? _baseline;
  bool _leaving = false;
  String? _wantedLanguage;
  Future<void>? _relocalizing;
  Future<void> _lookupTail = Future.value();
  final _lastLookup = Stopwatch();
  bool _manualChanged = false;

  ManualPlace? get manualPlace {
    final input = state.input;
    if (input == null || input.point != null) return null;
    return (
      street: input.publicAddress.trim(),
      building: input.building.trim(),
    );
  }

  Future<Either<AddressFailure, PlaceResult>> mapLookup(
    Future<Either<AddressFailure, PlaceResult>> Function() lookup,
    bool Function() wanted,
  ) {
    final previous = _lookupTail;
    final result = () async {
      await previous;
      if (!wanted() || !_editable) {
        return const Left<AddressFailure, PlaceResult>(AddressFailure.invalid);
      }
      if (_lastLookup.isRunning) {
        final remaining = 1000 - _lastLookup.elapsedMilliseconds;
        if (remaining > 0) {
          await Future<void>.delayed(Duration(milliseconds: remaining));
        }
      }
      if (!wanted() || !_editable) {
        return const Left<AddressFailure, PlaceResult>(AddressFailure.invalid);
      }
      _lastLookup
        ..reset()
        ..start();
      return lookup();
    }();
    _lookupTail = result.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    return result;
  }

  Future<void> refresh(String jobId) async {
    if (isClosed ||
        _leaving ||
        _refreshing ||
        state.loading ||
        state.saving ||
        state.geocoding ||
        state.pendingOperation != null) {
      return;
    }
    if (state.record == null) {
      return load(jobId);
    }
    _refreshing = true;
    final generation = _generation;
    try {
      final result = await repository.read(jobId);
      if (isClosed || generation != _generation) {
        return;
      }
      result.fold(
        (failure) {
          if (failure == AddressFailure.denied) {
            _baseline = null;
            _intent = null;
            emit(const AddressState(failure: AddressFailure.denied));
            return;
          }
          emit(
            AddressState(
              record: state.record,
              input: state.input,
              preview: state.preview,
              dirty: state.dirty,
              saved: state.saved,
              geocodingFailed: state.geocodingFailed,
              failure: failure,
            ),
          );
        },
        (record) {
          if (record.canEdit && state.dirty) {
            emit(
              AddressState(
                record: record,
                input: state.input,
                preview: state.preview,
                dirty: true,
                failure: _baseline?.matches(record) == true
                    ? null
                    : AddressFailure.conflict,
                geocodingFailed: state.geocodingFailed,
              ),
            );
            return;
          }
          final previous = state.input;
          final input = previous == null
              ? record.input
              : record.input.withProvenanceFrom(previous);
          _baseline = record.canEdit
              ? AddressBaseline(input, record.fullAddress)
              : null;
          emit(
            AddressState(
              record: record,
              input: input,
              saved: true,
              geocodingFailed:
                  state.geocodingFailed &&
                  input.publicAutomatic &&
                  input.geocodingLanguage != _wantedLanguage,
            ),
          );
          if (record.canEdit) {
            unawaited(_checkpoint());
          }
        },
      );
    } finally {
      _refreshing = false;
    }
  }

  Future<void> load(String jobId, {String? locale}) async {
    final generation = ++_generation;
    _intent = null;
    _baseline = null;
    _manualChanged = false;
    emit(const AddressState(loading: true));
    final result = await repository.read(jobId);
    if (isClosed || generation != _generation) {
      return;
    }
    final record = result.getRight().toNullable();
    if (record != null && record.canEdit) {
      final recovered = await repository.recover(jobId);
      if (isClosed || generation != _generation) {
        return;
      }
      recovered.fold((failure) => emit(AddressState(failure: failure)), (
        recovery,
      ) {
        final input = recovery?.input ?? record.input;
        _intent = recovery?.operationId == null ? null : input;
        _baseline = recovery == null
            ? AddressBaseline.fromRecord(record)
            : recovery.baseline;
        final conflict =
            recovery != null &&
            recovery.operationId == null &&
            _baseline?.matches(record) != true;
        emit(
          AddressState(
            record: record,
            input: input,
            dirty:
                recovery != null &&
                (!input.sameAs(_baseline?.input ?? record.input) ||
                    recovery.operationId != null ||
                    conflict),
            failure: conflict ? AddressFailure.conflict : null,
            pendingOperation: recovery?.operationId,
          ),
        );
      });
      if (locale != null &&
          state.failure == null &&
          state.input?.geocodingLanguage != null &&
          state.input!.geocodingLanguage != (locale == 'th' ? 'th' : 'en')) {
        await relocalize(locale);
      }
      return;
    }
    result.fold(
      (failure) => emit(AddressState(failure: failure)),
      (record) => emit(AddressState(record: record, input: record.input)),
    );
  }

  bool get _editable =>
      !isClosed &&
      !_leaving &&
      state.record?.canEdit == true &&
      state.input != null &&
      !state.saving &&
      state.pendingOperation == null;

  bool _dirty(AddressInput input) =>
      !input.sameAs(_baseline?.input ?? state.record!.input) ||
      _baseline == null ||
      _baseline?.matches(state.record!) != true;

  AddressFailure? get _conflict =>
      state.failure != AddressFailure.conflict &&
          _baseline?.matches(state.record!) == true
      ? null
      : AddressFailure.conflict;

  void edit(AddressInput value) {
    if (!_editable) {
      return;
    }
    final current = state.input!;
    final addressChanged =
        value.publicAddress != current.publicAddress ||
        value.building != current.building;
    if (addressChanged || !state.geocoding) _generation++;
    if (addressChanged) {
      _wantedLanguage = null;
      _manualChanged = true;
    }
    final updated = value.copyWith(
      removePoint: addressChanged,
      building:
          addressChanged &&
              current.buildingAutomatic &&
              current.building == value.building
          ? ''
          : value.building,
    );
    emit(
      AddressState(
        record: state.record,
        input: updated,
        preview: addressChanged ? null : state.preview,
        dirty: _dirty(updated),
        geocoding: !addressChanged && state.geocoding,
        geocodingFailed: !addressChanged && state.geocodingFailed,
        failure: _conflict,
      ),
    );
    unawaited(_checkpoint());
  }

  Future<void> previewManualPlace(String locale) async {
    final port = repository, manual = manualPlace;
    if (!_editable ||
        !_manualChanged ||
        port is! PlaceSearchRepository ||
        manual == null) {
      return;
    }
    _manualChanged = false;
    final query = manualPlaceQuery(manual);
    if (query.isEmpty) return;
    final generation = ++_generation, jobId = state.record!.jobId;
    final language = addressLanguage(locale);
    _wantedLanguage = language;
    bool wanted() => _editable && generation == _generation;
    _geocoding(state.input!, busy: true);
    final result = await mapLookup(
      () => (port as PlaceSearchRepository).search(jobId, query, language),
      wanted,
    );
    if (!wanted()) return;
    final place = result.getRight().toNullable();
    if (place == null || !matchesManualPlace(manual, place)) {
      _geocoding(
        state.input!,
        failed: true,
        error: result.getLeft().toNullable(),
      );
      return;
    }
    await _localizePreview(
      PlaceResult(
        place.point,
        place.publicAddress,
        building: place.building,
        locale: language,
      ),
      generation,
    );
  }

  Future<void> _localizePreview(PlaceResult place, int generation) async {
    bool wanted() => _editable && generation == _generation;
    final jobId = state.record!.jobId;
    var latest = place;
    while (wanted()) {
      final language = _wantedLanguage ?? latest.locale!;
      if (language == latest.locale) {
        _geocoding(state.input!, preview: latest);
        return;
      }
      _geocoding(state.input!, busy: true);
      final result = await mapLookup(
        () => repository.reverse(jobId, latest.point, language),
        () => wanted() && _wantedLanguage == language,
      );
      if (!wanted()) return;
      if (_wantedLanguage != language) continue;
      final localized = result.getRight().toNullable();
      if (localized == null ||
          !latest.point.matches(localized.point) ||
          localized.publicAddress.trim().isEmpty) {
        _geocoding(
          state.input!,
          failed: true,
          error: result.getLeft().toNullable(),
        );
        return;
      }
      latest = PlaceResult(
        latest.point,
        localized.publicAddress,
        building: latest.building,
        locale: language,
      );
    }
  }

  /// The map normally supplies verified data; other callers may resolve a
  /// candidate here without making its point confirmable until reverse succeeds.
  Future<void> selectPoint(
    GeographicPoint point,
    String locale, {
    PlaceResult? place,
  }) async {
    if (!_editable || !point.valid) return;
    final generation = ++_generation;
    final current = state.input!;
    _wantedLanguage = addressLanguage(locale);
    final jobId = state.record!.jobId;
    bool wanted() => !isClosed && generation == _generation;
    if (place == null) _geocoding(current, busy: true);
    final result = place == null
        ? await mapLookup(
            () => repository.reverse(jobId, point, locale),
            wanted,
          )
        : null;
    if (!wanted()) return;
    final latest = state.input!;
    final address = place ?? result?.getRight().toNullable();
    if (address == null ||
        address.publicAddress.trim().isEmpty ||
        !point.matches(address.point)) {
      _geocoding(latest, failed: true, error: result?.getLeft().toNullable());
      return;
    }
    final manualBuilding =
        !latest.buildingAutomatic &&
        latest.building.trim().isNotEmpty &&
        (latest.building != state.record!.input.building ||
            point.matches(state.record!.input.point)) &&
        matchesManualAddress(latest.publicAddress, address.publicAddress);
    _manualChanged = false;
    final updated = _verifiedInput(
      latest,
      address,
      locale,
      manualBuilding: manualBuilding,
    );
    _geocoding(updated);
    if (updated.geocodingLanguage != _wantedLanguage) {
      await relocalize(_wantedLanguage ?? locale);
    }
    await _checkpoint();
  }

  AddressInput _verifiedInput(
    AddressInput input,
    PlaceResult place,
    String locale, {
    bool manualBuilding = false,
  }) => input.copyWith(
    point: place.point,
    publicAddress: place.publicAddress,
    building: place.building ?? (manualBuilding ? input.building : ''),
    publicAutomatic: true,
    buildingAutomatic: place.building != null,
    geocodingLanguage: addressLanguage(place.locale ?? locale),
  );

  void _geocoding(
    AddressInput input, {
    bool busy = false,
    bool failed = false,
    AddressFailure? error,
    PlaceResult? preview,
  }) {
    if (error == AddressFailure.denied) {
      _baseline = null;
      emit(const AddressState(failure: AddressFailure.denied));
      return;
    }
    emit(
      AddressState(
        record: state.record,
        input: input,
        preview: preview,
        dirty: _dirty(input),
        geocoding: busy,
        geocodingFailed: failed,
        failure: _conflict,
      ),
    );
  }

  Future<void> relocalize(String locale) {
    if (!_editable) return Future.value();
    _wantedLanguage = addressLanguage(locale);
    if (state.preview case final preview?) {
      return preview.locale == _wantedLanguage
          ? Future.value()
          : _localizePreview(preview, ++_generation);
    }
    if (state.input!.point == null || !state.input!.publicAutomatic) {
      return Future.value();
    }
    if (_relocalizing == null &&
        !state.geocodingFailed &&
        state.input!.geocodingLanguage == _wantedLanguage) {
      return Future.value();
    }
    return _relocalizing ??= _localizePoint().whenComplete(
      () => _relocalizing = null,
    );
  }

  Future<void> _localizePoint() async {
    final generation = _generation;
    final point = state.input!.point!, jobId = state.record!.jobId;
    bool current() => _editable && generation == _generation;
    // Keep completed same-point responses within the active burst. Repeated
    // emissions and a rapid change back to the original language need no call.
    final addresses = {
      state.input!.geocodingLanguage: state.input!.publicAddress,
    };
    while (current()) {
      final language = _wantedLanguage;
      if (language == null) return;
      if (addresses[language] case final String address) {
        final latest = state.input!;
        _geocoding(
          latest.copyWith(publicAddress: address, geocodingLanguage: language),
        );
        unawaited(_checkpoint());
        return;
      }
      _geocoding(state.input!, busy: true);
      final result = await mapLookup(
        () => repository.reverse(jobId, point, language),
        () => current() && _wantedLanguage == language,
      );
      if (!current()) return;
      final value = result.getRight().toNullable();
      final failure = result.getLeft().toNullable();
      if (failure == AddressFailure.denied) {
        _geocoding(state.input!, error: failure);
        return;
      }
      if (value != null &&
          point.matches(value.point) &&
          value.publicAddress.trim().isNotEmpty) {
        addresses[language] = value.publicAddress;
      } else if (_wantedLanguage == language) {
        _geocoding(state.input!, failed: true);
        return;
      }
    }
  }

  Future<void> _checkpoint() {
    _checkpointRequested = true;
    return _checkpointTask ??= _writeCheckpoints().whenComplete(() async {
      _checkpointTask = null;
      if (_checkpointRequested && !isClosed) {
        await _checkpoint();
      }
    });
  }

  Future<void> _writeCheckpoints() async {
    while (_checkpointRequested && !isClosed) {
      _checkpointRequested = false;
      final generation = _generation,
          record = state.record,
          input = state.input;
      if (record == null ||
          input == null ||
          !record.canEdit ||
          state.saving ||
          state.pendingOperation != null) {
        continue;
      }
      final result = await repository.checkpoint(
        record.jobId,
        input,
        baseline: _baseline,
      );
      if (isClosed ||
          generation != _generation ||
          state.saving ||
          state.pendingOperation != null) {
        continue;
      }
      result.fold(
        (failure) => emit(
          AddressState(
            record: state.record,
            input: state.input,
            preview: state.preview,
            dirty: state.dirty,
            geocoding: state.geocoding,
            geocodingFailed: state.geocodingFailed,
            failure: failure,
          ),
        ),
        (_) {},
      );
    }
  }

  void invalidateGeocoding() {
    if (state.geocoding) {
      _generation++;
      emit(
        AddressState(
          record: state.record,
          input: state.input,
          dirty: state.dirty,
        ),
      );
    }
  }

  Future<void> save() async {
    final input = state.input;
    final preview = state.preview;
    final confirmed = input == null || preview == null
        ? input
        : _verifiedInput(input, preview, preview.locale!);
    if (isClosed ||
        _leaving ||
        state.record?.canEdit != true ||
        confirmed == null ||
        !state.canConfirm ||
        (state.pendingOperation == null &&
            (!confirmed.validForConfirmation ||
                (confirmed.publicAutomatic &&
                    _wantedLanguage != null &&
                    confirmed.geocodingLanguage != _wantedLanguage)))) {
      return;
    }
    final geocodingFailed = state.geocodingFailed;
    final replay = state.pendingOperation != null;
    final generation = ++_generation,
        record = state.record!,
        operation = state.pendingOperation ?? repository.newOperationId();
    _intent ??= confirmed;
    _manualChanged = false;
    emit(
      AddressState(
        record: record,
        input: _intent,
        dirty: true,
        saving: true,
        pendingOperation: operation,
      ),
    );
    // A checkpoint already in flight must not overwrite the durable envelope.
    await _checkpointTask;
    if (isClosed || generation != _generation) {
      return;
    }
    final result = await repository.save(
      record.jobId,
      _intent!,
      operation,
      baseline: _baseline,
      replay: replay,
    );
    if (isClosed || generation != _generation) {
      return;
    }
    result.fold(
      (failure) {
        if (failure == AddressFailure.denied) {
          _intent = null;
          _baseline = null;
          emit(const AddressState(failure: AddressFailure.denied));
          return;
        }
        final unknown = [
          AddressFailure.unknownOutcome,
          AddressFailure.network,
          AddressFailure.timeout,
        ].contains(failure);
        if (!unknown) {
          _intent = null;
        }
        emit(
          AddressState(
            record: record,
            input: state.input,
            dirty: true,
            failure: failure,
            pendingOperation: unknown ? operation : null,
          ),
        );
      },
      (record) {
        _intent = null;
        _baseline = record.canEdit ? AddressBaseline.fromRecord(record) : null;
        emit(
          AddressState(
            record: record,
            input: record.input,
            saved: true,
            geocodingFailed: geocodingFailed,
          ),
        );
      },
    );
    if (state.dirty && state.pendingOperation == null) {
      await _checkpoint();
    }
  }

  Future<void> reloadConflict() async {
    if (!_editable || state.failure != AddressFailure.conflict) {
      return;
    }
    final previous = state;
    final record = previous.record!;
    final generation = ++_generation;
    _leaving = true;
    emit(
      AddressState(
        record: record,
        input: previous.input,
        dirty: previous.dirty,
        saving: true,
        failure: AddressFailure.conflict,
      ),
    );
    try {
      await _checkpointTask;
      if (isClosed || generation != _generation) {
        return;
      }
      final loaded = await repository.read(record.jobId);
      if (isClosed || generation != _generation) {
        return;
      }
      final current = loaded.getRight().toNullable();
      if (current == null) {
        if (loaded.getLeft().toNullable() == AddressFailure.denied) {
          _baseline = null;
          emit(const AddressState(failure: AddressFailure.denied));
        } else {
          emit(previous);
        }
        return;
      }
      final port = repository;
      if (port is AddressDraftRepository) {
        final discarded = await (port as AddressDraftRepository).discardDraft(
          record.jobId,
        );
        if (isClosed || generation != _generation) {
          return;
        }
        if (discarded.isLeft()) {
          emit(previous);
          return;
        }
      }
      _baseline = current.canEdit ? AddressBaseline.fromRecord(current) : null;
      emit(AddressState(record: current, input: current.input, saved: true));
      if (current.canEdit) {
        await _checkpoint();
      }
    } finally {
      _leaving = false;
    }
  }

  /// Explicit Back discards only an unsubmitted local draft. A submitted intent
  /// remains in the existing journal and is never represented as a server undo.
  Future<bool> finishEditing() async {
    if (isClosed) {
      return false;
    }
    if (state.saving) {
      return false;
    }
    if (state.pendingOperation != null) {
      return true;
    }
    _leaving = true;
    _generation++;
    await _checkpointTask;
    if (isClosed) {
      return false;
    }
    final port = repository;
    if (port is AddressDraftRepository && state.record?.canEdit == true) {
      final result = await (port as AddressDraftRepository).discardDraft(
        state.record!.jobId,
      );
      if (result.isLeft()) {
        _leaving = false;
        emit(
          AddressState(
            record: state.record,
            input: state.input,
            dirty: state.dirty,
            failure: result.getLeft().toNullable(),
          ),
        );
        return false;
      }
    }
    return true;
  }

  @override
  Future<void> close() async {
    _leaving = true;
    _generation++;
    await _session.cancel();
    await _checkpointTask;
    await super.close();
  }
}
