import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../core/session/domain/session_repository.dart';
import '../../../core/sync/presentation/addressed_refresh_cubit.dart';
import '../domain/conversation_repository.dart';

final class SupportState {
  const SupportState({
    this.desk,
    this.reason = '',
    this.form = true,
    this.loading = false,
    this.busy = false,
    this.pending = false,
    this.submissionRevision = 0,
    this.failure,
    this.photos = const {},
    this.photoFailures = const {},
    this.loadingPhotos = const {},
    this.deniedPhotos = const {},
  });
  final SupportDesk? desk;
  final String reason;
  final bool form, loading, busy, pending;
  final int submissionRevision;
  final ConversationFailure? failure;
  final Map<String, Uint8List> photos;
  final Set<String> photoFailures, loadingPhotos, deniedPhotos;
  SupportState copy({
    SupportDesk? desk,
    String? reason,
    bool? form,
    bool? loading,
    bool? busy,
    bool? pending,
    int? submissionRevision,
    ConversationFailure? failure,
    bool clearFailure = false,
    Map<String, Uint8List>? photos,
    Set<String>? photoFailures,
    Set<String>? loadingPhotos,
    Set<String>? deniedPhotos,
  }) {
    final next = desk ?? this.desk,
        allowed = {
          ...?next?.photoIds,
          ...?next?.requests
              .where(
                (request) => request.status != SupportRequestStatus.withdrawn,
              )
              .expand((request) => request.photoIds),
        };
    return SupportState(
      desk: next,
      reason: reason ?? this.reason,
      form: form ?? this.form,
      loading: loading ?? this.loading,
      busy: busy ?? this.busy,
      pending: pending ?? this.pending,
      submissionRevision: submissionRevision ?? this.submissionRevision,
      failure: clearFailure ? failure : failure ?? this.failure,
      photos: Map.fromEntries(
        (photos ?? this.photos).entries.where(
          (entry) => allowed.contains(entry.key),
        ),
      ),
      photoFailures: (photoFailures ?? this.photoFailures).intersection(
        allowed,
      ),
      loadingPhotos: (loadingPhotos ?? this.loadingPhotos).intersection(
        allowed,
      ),
      deniedPhotos: (deniedPhotos ?? this.deniedPhotos).intersection(allowed),
    );
  }
}

final class SupportCubit extends Cubit<SupportState> {
  SupportCubit(
    this.repository,
    this.sessions, {
    this.picker,
    this.refreshCycle,
    this.pollInterval = const Duration(seconds: 5),
    this.now = DateTime.now,
  }) : super(const SupportState()) {
    var epoch = sessions.epoch;
    _session = sessions.changes.listen((identity) {
      if (!isClosed && (identity == null || epoch != sessions.epoch)) {
        epoch = sessions.epoch;
        _generation++;
        stopPolling();
        _edited = false;
        _pendingOperation = null;
        _pendingAction = null;
        emit(const SupportState(failure: ConversationFailure.denied));
      }
    });
  }
  final ConversationRepository repository;
  final SessionRepository sessions;
  final PhotoPicker? picker;
  final Duration pollInterval;
  final DateTime Function() now;
  final AddressedRefreshCubit? refreshCycle;
  late final StreamSubscription<CurrentIdentity?> _session;
  Timer? _timer;
  void Function()? _stopCycle;
  Completer<void>? _reading;
  Future<void>? _checkpoint;
  int _generation = 0;
  bool _fetching = false, _edited = false, _saveRequested = false;
  bool _refreshRequired = true, _checkingPolicy = false;
  DateTime? _lastSupportRead;
  String? _pendingOperation;
  SupportAction? _pendingAction;
  String? viewingPhoto;

  void startPolling() {
    if (isClosed ||
        sessions.current == null ||
        _timer != null ||
        _stopCycle != null) {
      return;
    }
    final cycle = refreshCycle;
    final port = repository;
    if (cycle != null) {
      if (port is SupportPolicyReader) {
        _stopCycle = cycle.watch(
          (pulse) => _onAddressed(pulse, port as SupportPolicyReader),
          addressed: true,
        );
      } else {
        _stopCycle = cycle.watch((pulse) {
          if (pulse.periodic) unawaited(refresh(background: true));
        });
      }
    } else {
      _timer = Timer.periodic(pollInterval, (_) => refresh(background: true));
    }
    unawaited(refresh(background: state.desk != null));
  }

  void stopPolling() {
    _refreshRequired = true;
    _stopCycle?.call();
    _stopCycle = null;
    _timer?.cancel();
    _timer = null;
  }

  void _onAddressed(AddressedRefreshPulse pulse, SupportPolicyReader policy) {
    if (pulse.reconcile ||
        pulse.changes.any(
          (change) =>
              (change.kind == 'contact' ||
                  change.kind == 'support' &&
                      change.type != 'operation:mark_chat_read') ||
              change.type == 'operation:publish_policy',
        )) {
      _refreshRequired = true;
    }
    final desk = state.desk, last = _lastSupportRead, currentTime = now();
    // Keep an authoritative check for physical restores indistinguishable by
    // cursor, and for local attachments or uncertain command recovery.
    if (_refreshRequired ||
        desk == null ||
        state.pending ||
        desk.pendingUpload ||
        desk.attachmentSetId != null ||
        state.failure != null ||
        last == null ||
        currentTime.isBefore(last) ||
        currentTime.difference(last) >= addressedControlReadInterval) {
      _refreshRequired = true;
      unawaited(refresh(background: true));
    } else if (!_checkingPolicy && !_fetching && !state.busy) {
      unawaited(_checkPolicy(policy, desk.policyVersion));
    }
  }

  Future<void> _checkPolicy(SupportPolicyReader reader, String version) async {
    final epoch = sessions.epoch, generation = _generation, lease = _stopCycle;
    _checkingPolicy = true;
    try {
      // Publication is addressed; scheduled effectiveness is not.
      final result = await reader.supportPolicyVersion();
      if (isClosed ||
          epoch != sessions.epoch ||
          generation != _generation ||
          !identical(lease, _stopCycle) ||
          state.desk?.policyVersion != version) {
        return;
      }
      if (result.getRight().toNullable() != version) {
        _refreshRequired = true;
        await refresh(background: true);
      }
    } finally {
      _checkingPolicy = false;
    }
  }

  bool allowedPhoto(String id) =>
      state.desk?.photoIds.contains(id) == true ||
      state.desk?.requests.any(
            (request) =>
                request.status != SupportRequestStatus.withdrawn &&
                request.photoIds.contains(id),
          ) ==
          true;

  Future<void> loadPhoto(String id) async {
    if (isClosed || state.loadingPhotos.contains(id) || !allowedPhoto(id)) {
      return;
    }
    final epoch = sessions.epoch;
    emit(
      state.copy(
        // A new read must not display bytes authorized by an earlier request.
        photos: {...state.photos}..remove(id),
        loadingPhotos: {...state.loadingPhotos, id},
        photoFailures: {...state.photoFailures}..remove(id),
      ),
    );
    final result = await repository.photo(id);
    if (isClosed || epoch != sessions.epoch || !allowedPhoto(id)) return;
    final loading = {...state.loadingPhotos}..remove(id),
        bytes = result.getRight().toNullable();
    if (bytes == null || bytes.length > 8 * 1024 * 1024) {
      emit(
        state.copy(
          loadingPhotos: loading,
          photoFailures: {...state.photoFailures, id},
          photos: {...state.photos}..remove(id),
          failure: result.getLeft().toNullable() == ConversationFailure.denied
              ? ConversationFailure.denied
              : null,
          deniedPhotos:
              result.getLeft().toNullable() == ConversationFailure.denied
              ? {...state.deniedPhotos, id}
              : state.deniedPhotos,
        ),
      );
    } else {
      final photos = {...state.photos}..remove(id);
      while (photos.keys.any((key) => key != viewingPhoto) &&
          photos.values.fold<int>(0, (n, v) => n + v.length) + bytes.length >
              8 * 1024 * 1024) {
        photos.remove(photos.keys.firstWhere((key) => key != viewingPhoto));
      }
      if (photos.values.fold<int>(0, (n, v) => n + v.length) + bytes.length >
          8 * 1024 * 1024) {
        emit(
          state.copy(
            loadingPhotos: loading,
            photoFailures: {...state.photoFailures, id},
          ),
        );
        return;
      }
      photos[id] = bytes;
      emit(
        state.copy(
          photos: photos,
          loadingPhotos: loading,
          deniedPhotos: {...state.deniedPhotos}..remove(id),
        ),
      );
    }
  }

  Future<void> refresh({bool background = false}) async {
    if (_fetching) {
      if (!background) await _reading?.future;
      return;
    }
    if (isClosed || _fetching || state.busy || sessions.current == null) return;
    _fetching = true;
    // Invalidation received after this point survives an older response.
    _refreshRequired = false;
    final reading = Completer<void>();
    _reading = reading;
    final generation = _generation, epoch = sessions.epoch;
    if (!background) emit(state.copy(loading: true));
    try {
      final result = await repository.support();
      if (isClosed || generation != _generation || epoch != sessions.epoch) {
        return;
      }
      result.fold(
        (failure) => failure == ConversationFailure.denied
            ? _denied()
            : emit(state.copy(loading: false, failure: failure)),
        (desk) {
          _lastSupportRead = now();
          if (state.pending &&
              _pendingOperation != null &&
              desk.pendingOperation == null &&
              desk.confirmedOperation == _pendingOperation) {
            _complete(desk, _pendingAction);
            return;
          }
          if (desk.pendingOperation != null) {
            _pendingOperation = desk.pendingOperation;
            _pendingAction = desk.pendingAction;
          }
          emit(
            state.copy(
              desk: desk,
              reason: _edited ? state.reason : desk.reason,
              form:
                  state.form ||
                  desk.reason.isNotEmpty ||
                  desk.attachmentSetId != null ||
                  desk.pendingUpload ||
                  desk.pendingOperation != null,
              loading: false,
              pending: state.pending || desk.pendingOperation != null,
              clearFailure: !state.pending && desk.pendingOperation == null,
            ),
          );
        },
      );
    } finally {
      _fetching = false;
      if (_reading == reading) _reading = null;
      reading.complete();
    }
  }

  void restoreForm(bool open) {
    final desk = state.desk;
    if (desk == null ||
        state.loading ||
        state.busy ||
        state.pending ||
        desk.reason.isNotEmpty ||
        desk.photoIds.isNotEmpty ||
        desk.attachmentSetId != null ||
        desk.pendingUpload) {
      return;
    }
    if (state.form != open) emit(state.copy(form: open));
  }

  void openForm() {
    if (!state.busy && !state.pending && state.desk?.canRequest == true) {
      emit(state.copy(form: true));
    }
  }

  void edit(String reason) {
    if (state.busy ||
        state.pending ||
        state.desk?.pendingUpload == true ||
        state.desk?.canRequest != true ||
        !state.form) {
      return;
    }
    _edited = true;
    _saveRequested = true;
    emit(state.copy(reason: reason));
    _checkpoint ??= _save().whenComplete(() => _checkpoint = null);
  }

  Future<void> _save() async {
    while (_saveRequested && !isClosed) {
      _saveRequested = false;
      final generation = _generation, reason = state.reason;
      final result = await repository.checkpointSupport(reason);
      if (isClosed ||
          generation != _generation ||
          state.reason != reason ||
          state.busy) {
        continue;
      }
      result.fold((failure) => emit(state.copy(failure: failure)), (_) {});
    }
  }

  void _denied() {
    _generation++;
    emit(const SupportState(failure: ConversationFailure.denied));
  }

  Future<void> apply(SupportAction action, {String? requestId}) async {
    if (isClosed ||
        state.busy ||
        state.pending && action != SupportAction.retry ||
        action == SupportAction.submit && state.desk?.canRequest != true) {
      return;
    }
    var completing = action == SupportAction.retry
        ? state.desk?.pendingAction ?? _pendingAction
        : action;
    final generation = ++_generation;
    emit(state.copy(busy: true, loading: false));
    await _checkpoint;
    if (isClosed || generation != _generation) return;
    if (action == SupportAction.retry) {
      final loaded = await repository.support();
      if (isClosed || generation != _generation) return;
      final desk = loaded.getRight().toNullable();
      if (desk == null) {
        emit(state.copy(busy: false, failure: loaded.getLeft().toNullable()));
        return;
      }
      completing = desk.pendingAction ?? completing;
      if (desk.pendingOperation == null) {
        final operation = state.desk?.pendingOperation ?? _pendingOperation;
        if (operation != null && desk.confirmedOperation == operation) {
          _complete(desk, completing);
        } else {
          emit(
            state.copy(
              desk: desk,
              pending: false,
              busy: false,
              failure: state.failure ?? ConversationFailure.conflict,
            ),
          );
        }
        return;
      }
      _pendingOperation = desk.pendingOperation;
      _pendingAction = completing;
    }
    final result = await repository.applySupport(
      action,
      reason: state.reason,
      requestId: requestId,
      onPrepared: (operation) {
        if (!isClosed && generation == _generation) {
          _pendingOperation = operation;
          _pendingAction = completing;
        }
      },
    );
    if (isClosed || generation != _generation) return;
    await result.fold<Future<void>>(
      (failure) async {
        if (failure == ConversationFailure.denied ||
            failure == ConversationFailure.conflict) {
          final loaded = await repository.support();
          if (isClosed || generation != _generation) return;
          if (loaded.getLeft().toNullable() == ConversationFailure.denied) {
            _denied();
          } else {
            emit(
              state.copy(
                desk: loaded.getRight().toNullable(),
                busy: false,
                pending: false,
                failure: failure,
              ),
            );
          }
          return;
        }
        emit(
          state.copy(
            busy: false,
            pending: [
              ConversationFailure.unknownOutcome,
              ConversationFailure.network,
              ConversationFailure.timeout,
              ConversationFailure.storage,
            ].contains(failure),
            failure: failure,
          ),
        );
      },
      (desk) async {
        _complete(desk, completing);
      },
    );
  }

  void _complete(SupportDesk desk, SupportAction? action) {
    _edited = false;
    _pendingOperation = null;
    _pendingAction = null;
    final finished =
        action == SupportAction.submit || action == SupportAction.cancel;
    final cleared =
        desk.reason.isEmpty &&
        desk.photoIds.isEmpty &&
        desk.attachmentSetId == null;
    final submitted =
        action == SupportAction.submit &&
        cleared &&
        desk.pendingOperation == null &&
        !desk.pendingUpload;
    emit(
      state.copy(
        desk: desk,
        reason: desk.reason,
        form: finished && cleared ? false : state.form,
        submissionRevision: submitted
            ? state.submissionRevision + 1
            : state.submissionRevision,
        pending: desk.pendingOperation != null,
        busy: false,
        loading: false,
        clearFailure: true,
      ),
    );
  }

  Future<void> addPhoto({bool retry = false}) async {
    if (isClosed ||
        state.busy ||
        state.pending ||
        !state.form ||
        !retry &&
            (state.desk?.canRequest != true ||
                picker == null ||
                state.desk == null ||
                state.desk!.pendingUpload ||
                state.desk!.photoIds.length >= state.desk!.photoLimit)) {
      return;
    }
    final generation = ++_generation, epoch = sessions.epoch;
    bool active() {
      if (isClosed || generation != _generation) return false;
      if (epoch != sessions.epoch || sessions.current == null) {
        _denied();
        return false;
      }
      return true;
    }

    emit(state.copy(busy: true, loading: false));
    await _checkpoint;
    if (!active()) return;
    if (retry) {
      final result = await repository.attachSupportPhoto(null);
      if (!active()) return;
      await _photoFinished(generation, result.getLeft().toNullable());
      return;
    }
    final prepared = await repository.applySupport(
      SupportAction.prepareAttachments,
    );
    if (!active()) return;
    if (prepared.isLeft()) {
      await _photoFinished(generation, prepared.getLeft().toNullable());
      return;
    }
    var desk = prepared.getRight().toNullable()!;
    final remaining = desk.photoLimit - desk.photoIds.length;
    if (desk.pendingOperation != null ||
        desk.pendingUpload ||
        desk.attachmentSetId == null ||
        remaining <= 0) {
      await _photoFinished(generation, ConversationFailure.conflict);
      return;
    }
    final attachmentSetId = desk.attachmentSetId;
    var accepted = 0;
    ConversationFailure? failure;
    await for (final item in picker!.pickMany(remaining)) {
      if (!active()) return;
      if (item.isLeft()) {
        failure = item.getLeft().toNullable();
        break;
      }
      if (accepted == 0) {
        // Admin policy and the draft may have changed while Android was open.
        final fresh = await repository.support();
        if (!active()) return;
        if (fresh.isLeft()) {
          failure = fresh.getLeft().toNullable();
          break;
        }
        final current = fresh.getRight().toNullable()!;
        if (current.attachmentSetId != attachmentSetId ||
            current.pendingOperation != null ||
            current.pendingUpload) {
          failure = ConversationFailure.conflict;
          break;
        }
        desk = current;
        emit(state.copy(desk: desk, busy: true));
      }
      if (accepted >= remaining || desk.photoIds.length >= desk.photoLimit) {
        failure = ConversationFailure.invalidPhoto;
        break;
      }
      final source = item.getRight().toNullable()!;
      final uploaded = await repository.attachSupportPhoto(source);
      if (!active()) return;
      if (uploaded.isLeft()) {
        failure = uploaded.getLeft().toNullable();
        break;
      }
      final confirmed = uploaded.getRight().toNullable()!;
      if (confirmed.attachmentSetId != attachmentSetId ||
          confirmed.pendingOperation != null ||
          confirmed.pendingUpload ||
          confirmed.photoIds.length != desk.photoIds.length + 1 ||
          !desk.photoIds.every(confirmed.photoIds.contains)) {
        failure = ConversationFailure.unknownOutcome;
        break;
      }
      desk = confirmed;
      accepted++;
      // A failure later in the selection must not hide confirmed attachments.
      emit(state.copy(desk: desk, busy: true));
    }
    if (!active()) return;
    await _photoFinished(generation, failure);
  }

  Future<void> removePhoto(String id) async {
    if (isClosed ||
        state.busy ||
        state.pending ||
        state.desk?.pendingUpload == true) {
      return;
    }
    final generation = ++_generation;
    emit(state.copy(busy: true, loading: false));
    await _checkpoint;
    if (isClosed || generation != _generation) return;
    final result = await repository.removeSupportPhoto(id);
    await _photoFinished(generation, result.getLeft().toNullable());
  }

  Future<void> _photoFinished(
    int generation,
    ConversationFailure? failure,
  ) async {
    if (isClosed || generation != _generation) return;
    final result = await repository.support();
    if (isClosed || generation != _generation) return;
    final desk = result.getRight().toNullable();
    if (result.getLeft().toNullable() == ConversationFailure.denied) {
      _denied();
      return;
    }
    emit(
      state.copy(
        desk: desk,
        busy: false,
        form: true,
        pending: desk?.pendingOperation != null,
        failure: failure ?? result.getLeft().toNullable(),
        clearFailure: true,
      ),
    );
  }

  @override
  Future<void> close() {
    _generation++;
    stopPolling();
    unawaited(_session.cancel());
    return Future.wait<void>([super.close(), ?_checkpoint]).then((_) {});
  }
}
