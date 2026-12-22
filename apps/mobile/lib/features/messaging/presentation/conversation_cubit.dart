import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_bloc/flutter_bloc.dart';

import '../../../core/session/domain/session_repository.dart';
import '../../../core/sync/presentation/addressed_refresh_cubit.dart';
import '../domain/conversation_repository.dart';

final class ConversationState {
  const ConversationState({
    this.dialogs = const [],
    this.conversation,
    this.draft = '',
    this.translations = const {},
    this.translationFailures = const {},
    this.loading = false,
    this.busy = false,
    this.pending = false,
    this._failure,
    this.readFailures = const {},
    this.photos = const {},
    this.photoFailures = const {},
    this.loadingPhotos = const {},
    this.deniedPhotos = const {},
    this.completedAction,
    this.completionRevision = 0,
    this.jobPhotosExpanded = false,
  });
  final List<DialogSummary> dialogs;
  final Conversation? conversation;
  final String draft;
  final Map<String, String> translations;
  final Set<String> translationFailures;
  final bool loading, busy, pending;
  final ConversationFailure? _failure;
  final Map<String, ConversationFailure> readFailures;
  ConversationFailure? get failure =>
      _failure ?? (readFailures.isEmpty ? null : readFailures.values.first);
  final Map<String, Uint8List> photos;
  final Set<String> photoFailures, loadingPhotos, deniedPhotos;
  final ConversationAction? completedAction;
  final int completionRevision;
  final bool jobPhotosExpanded;
  ConversationState copy({
    List<DialogSummary>? dialogs,
    Conversation? conversation,
    String? draft,
    Map<String, String>? translations,
    Set<String>? translationFailures,
    bool? loading,
    bool? busy,
    bool? pending,
    ConversationFailure? failure,
    bool clearFailure = false,
    Map<String, ConversationFailure>? readFailures,
    Map<String, Uint8List>? photos,
    Set<String>? photoFailures,
    Set<String>? loadingPhotos,
    Set<String>? deniedPhotos,
    ConversationAction? completedAction,
    int? completionRevision,
    bool? jobPhotosExpanded,
  }) => ConversationState(
    dialogs: dialogs ?? this.dialogs,
    conversation: conversation ?? this.conversation,
    draft: draft ?? this.draft,
    translations: translations ?? this.translations,
    translationFailures: translationFailures ?? this.translationFailures,
    loading: loading ?? this.loading,
    busy: busy ?? this.busy,
    pending: pending ?? this.pending,
    failure: clearFailure ? failure : failure ?? _failure,
    readFailures: readFailures ?? this.readFailures,
    photos: photos ?? this.photos,
    photoFailures: photoFailures ?? this.photoFailures,
    loadingPhotos: loadingPhotos ?? this.loadingPhotos,
    deniedPhotos: deniedPhotos ?? this.deniedPhotos,
    completedAction: completionRevision == null
        ? this.completedAction
        : completedAction,
    completionRevision: completionRevision ?? this.completionRevision,
    jobPhotosExpanded:
        !(conversation?.jobPhotosDenied ?? false) &&
        (conversation == null || conversation.jobPhotoIds.isNotEmpty) &&
        (jobPhotosExpanded ?? this.jobPhotosExpanded),
  );
}

final class ConversationCubit extends Cubit<ConversationState> {
  ConversationCubit(
    this.repository,
    this.sessions, {
    this.picker,
    this.refreshCycle,
    this.pollInterval = const Duration(seconds: 5),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now,
       super(const ConversationState()) {
    var epoch = sessions.epoch;
    _session = sessions.changes.listen((identity) {
      if (!isClosed && (identity == null || epoch != sessions.epoch)) {
        epoch = sessions.epoch;
        _generation++;
        _selectedId = null;
        stopPolling();
        emit(const ConversationState(failure: ConversationFailure.denied));
      }
    });
  }
  final ConversationRepository repository;
  final SessionRepository sessions;
  final PhotoPicker? picker;
  final Duration pollInterval;
  final AddressedRefreshCubit? refreshCycle;
  final DateTime Function() _now;
  late final StreamSubscription<CurrentIdentity?> _session;
  Timer? _timer;
  void Function()? _stopCycle;
  Completer<void>? _reading;
  int _generation = 0;
  int _refreshRevision = 0, _refreshApplied = -1;
  DateTime? _lastRead;
  bool _fetching = false,
      _checkingList = false,
      _edited = false,
      _checkpointing = false,
      _checkpointRequested = false,
      _translationRunning = false;
  String _locale = 'en';
  String? _pendingOperation;
  String? _selectedId;
  String? get selectedId => _selectedId;
  ConversationAction? _pendingAction;
  String? viewingPhoto;

  void startPolling() {
    if (isClosed ||
        sessions.current == null ||
        _timer != null ||
        _stopCycle != null) {
      return;
    }
    final cycle = refreshCycle;
    if (cycle != null) {
      _stopCycle = cycle.watch(
        (pulse) {
          if (pulse.reconcile ||
              pulse.changes.any((change) {
                // A fresh list is obtained on the periodic path for mixed
                // dialogs. Unrelated chat messages need not reload detail.
                final otherMessage =
                    _listOnlyControlDue() &&
                    (change.type == 'chat_message' ||
                        change.type == 'operation:message') &&
                    (change.kind == 'chat' || change.kind == 'support') &&
                    change.id != null &&
                    change.id != _selectedId;
                return !otherMessage &&
                    change.type != 'operation:mark_chat_read' &&
                    (change.kind == 'chat' ||
                        change.kind == 'support' ||
                        change.kind == 'job' ||
                        change.kind == 'contact' ||
                        change.kind == 'account' ||
                        change.type == 'operation:publish_policy' ||
                        change.type == 'operation:translation_correction');
              })) {
            _refreshRevision++;
          }
          if (_controlReadDue()) {
            unawaited(refresh(background: true));
          } else {
            // A saved translation can finish without a domain event. Retry its
            // existing query without re-reading otherwise unchanged history.
            unawaited(_translate());
          }
        },
        addressed: true,
        controlDue: _controlReadDue,
        partialControl: () {
          if (_listOnlyControlDue()) {
            unawaited(_refresh(background: true, listOnly: true));
          }
        },
      );
    } else {
      _timer = Timer.periodic(pollInterval, (_) => refresh(background: true));
    }
    unawaited(refresh());
  }

  bool _controlReadDue() {
    final last = _lastRead, now = _now(), conversation = state.conversation;
    return last == null ||
        now.isBefore(last) ||
        now.difference(last) >= addressedControlReadInterval ||
        _refreshApplied != _refreshRevision ||
        state.readFailures.isNotEmpty ||
        state.failure == ConversationFailure.denied ||
        state.pending ||
        conversation?.pendingUpload == true ||
        (_selectedId != null && conversation == null) ||
        (_listNeedsControl && !_listOnlyControlDue()) ||
        (conversation != null &&
            (!conversation.dialog.support ||
                conversation.dialog.canPhoto ||
                linkedPhotos(conversation).isNotEmpty));
  }

  bool get _listNeedsControl =>
      state.dialogs.any((dialog) => !dialog.support || dialog.canPhoto);

  bool _listOnlyControlDue() {
    final conversation = state.conversation;
    return conversation != null &&
        conversation.dialog.support &&
        !conversation.dialog.canPhoto &&
        linkedPhotos(conversation).isEmpty &&
        _listNeedsControl &&
        state.dialogs.any((dialog) => dialog.id == conversation.dialog.id);
  }

  void stopPolling() {
    _refreshRevision++;
    _stopCycle?.call();
    _stopCycle = null;
    _timer?.cancel();
    _timer = null;
  }

  Future<void> refresh({bool background = false}) =>
      _refresh(background: background);

  Future<void> _refresh({
    required bool background,
    bool listOnly = false,
  }) async {
    if (_fetching) {
      if (!background) {
        final needsDetail = _checkingList, generation = _generation;
        await _reading?.future;
        if (needsDetail && generation == _generation && !isClosed) {
          await refresh();
        }
      }
      return;
    }
    if (isClosed || _fetching || state.busy || sessions.current == null) return;
    _fetching = true;
    _checkingList = listOnly;
    final reading = Completer<void>();
    _reading = reading;
    final generation = _generation,
        revision = _refreshRevision,
        lease = _stopCycle,
        selected = _selectedId ?? state.conversation?.dialog.id;
    if (!background) emit(state.copy(loading: true));
    try {
      final cycle = repository.readCycle(listOnly ? null : selected);
      await Future.wait<void>([
        () async {
          final result = await cycle.dialogs;
          if (isClosed ||
              generation != _generation ||
              (listOnly && !identical(lease, _stopCycle))) {
            return;
          }
          final listFailure = result.getLeft().toNullable();
          if (listFailure == ConversationFailure.denied) {
            _denied();
            return;
          }
          final list = result.getRight().toNullable() ?? state.dialogs;
          final failures = {...state.readFailures}..remove('dialogs');
          if (listFailure != null) failures['dialogs'] = listFailure;
          emit(state.copy(dialogs: list, readFailures: failures));
          if (selected == null) {
            emit(state.copy(loading: false));
            return;
          }
          if (listFailure == null &&
              !list.any((dialog) => dialog.id == selected)) {
            unawaited(repository.forget(selected));
            leave();
            emit(ConversationState(dialogs: list));
            return;
          }
          if (listOnly && listFailure == null) {
            final before = state.conversation!.dialog;
            final latest = list.firstWhere((dialog) => dialog.id == selected);
            if (latest.mode != before.mode ||
                latest.canSend != before.canSend ||
                latest.canPhoto != before.canPhoto ||
                latest.canClose != before.canClose ||
                latest.basis != before.basis ||
                latest.basisId != before.basisId ||
                latest.lastMessageAt != before.lastMessageAt) {
              _refreshRevision++;
            }
          }
        }(),
        () async {
          final detail = cycle.selected;
          if (detail == null) return;
          final loaded = await detail;
          if (isClosed || generation != _generation) return;
          loaded.fold(
            (failure) => failure == ConversationFailure.denied
                ? _denied()
                : emit(
                    state.copy(
                      loading: false,
                      readFailures: {
                        ...state.readFailures,
                        'chat_history': failure,
                      },
                    ),
                  ),
            (record) {
              if (state.pending &&
                  _pendingOperation != null &&
                  record.pendingOperation == null &&
                  record.confirmedOperation == _pendingOperation) {
                _complete(record, _pendingAction);
                return;
              }
              if (record.pendingOperation != null) {
                _pendingOperation = record.pendingOperation;
                _pendingAction = record.pendingAction;
              }
              final ids = record.messages.map((message) => message.id).toSet();
              final photoIds = linkedPhotos(record);
              emit(
                state.copy(
                  readFailures: {...state.readFailures}..remove('chat_history'),
                  conversation: record,
                  draft: _edited ? state.draft : record.draft,
                  pending: state.pending || record.pendingOperation != null,
                  loading: false,
                  clearFailure:
                      !state.pending && record.pendingOperation == null,
                  translations: Map.fromEntries(
                    state.translations.entries.where(
                      (entry) => ids.contains(entry.key),
                    ),
                  ),
                  translationFailures: state.translationFailures.intersection(
                    ids,
                  ),
                  photos: Map.fromEntries(
                    state.photos.entries.where(
                      (entry) => photoIds.contains(entry.key),
                    ),
                  ),
                  loadingPhotos: state.loadingPhotos.intersection(photoIds),
                  photoFailures: state.photoFailures.intersection(photoIds),
                  deniedPhotos: state.deniedPhotos.intersection(photoIds),
                ),
              );
              unawaited(_translate());
            },
          );
        }(),
      ]);
      if (!listOnly &&
          !isClosed &&
          generation == _generation &&
          state.readFailures.isEmpty) {
        _refreshApplied = revision;
        _lastRead = _now();
      }
    } finally {
      _fetching = false;
      _checkingList = false;
      if (_reading == reading) _reading = null;
      reading.complete();
    }
    if (listOnly &&
        !isClosed &&
        generation == _generation &&
        identical(lease, _stopCycle) &&
        _controlReadDue()) {
      await refresh(background: true);
    }
  }

  Future<void> open(String chatId) async {
    if (state.busy || isClosed) return;
    final generation = ++_generation;
    _selectedId = chatId;
    _edited = false;
    _pendingOperation = null;
    _pendingAction = null;
    emit(ConversationState(dialogs: state.dialogs, loading: true));
    final result = await repository.read(chatId);
    if (isClosed || generation != _generation) return;
    result.fold(
      (failure) {
        if (failure == ConversationFailure.denied) {
          _denied();
        } else {
          emit(
            ConversationState(
              dialogs: state.dialogs,
              readFailures: {'chat_history': failure},
            ),
          );
        }
      },
      (record) {
        _pendingOperation = record.pendingOperation;
        _pendingAction = record.pendingAction;
        emit(
          ConversationState(
            dialogs: state.dialogs,
            conversation: record,
            draft: record.draft,
            pending: record.pendingOperation != null,
          ),
        );
        unawaited(_translate());
      },
    );
  }

  void toggleJobPhotos() {
    final record = state.conversation;
    if (isClosed ||
        record == null ||
        record.dialog.support ||
        record.jobPhotosDenied ||
        record.jobPhotoIds.isEmpty) {
      return;
    }
    emit(state.copy(jobPhotosExpanded: !state.jobPhotosExpanded));
  }

  void leave() {
    _generation++;
    _selectedId = null;
    _edited = false;
    emit(ConversationState(dialogs: state.dialogs));
  }

  void _denied() {
    _generation++;
    final id = _selectedId ?? state.conversation?.dialog.id;
    _selectedId = null;
    if (id != null) unawaited(repository.forget(id));
    emit(const ConversationState(failure: ConversationFailure.denied));
  }

  Future<void> _resourceDenied({String? messageId}) async {
    final selected = state.conversation;
    if (selected == null) return;
    final generation = _generation;
    final fallback = Conversation(
      dialog: selected.dialog,
      messages: selected.messages
          .where((message) => message.id != messageId)
          .toList(),
      draft: selected.draft,
      draftPhotoIds: selected.draftPhotoIds,
      pendingOperation: selected.pendingOperation,
      pendingAction: selected.pendingAction,
      pendingUpload: selected.pendingUpload,
      contactRequest: selected.contactRequest,
      jobPhotoIds: selected.jobPhotoIds,
      jobPhotosDenied: selected.jobPhotosDenied,
      confirmedOperation: selected.confirmedOperation,
    );
    if (messageId != null) {
      final photos = linkedPhotos(fallback);
      emit(
        state.copy(
          conversation: fallback,
          translations: {...state.translations}..remove(messageId),
          photos: {...state.photos}
            ..removeWhere((id, _) => !photos.contains(id)),
          failure: ConversationFailure.denied,
        ),
      );
    }
    final result = await repository.read(selected.dialog.id);
    if (isClosed || generation != _generation) return;
    if (result.getLeft().toNullable() == ConversationFailure.denied) {
      _denied();
      return;
    }
    final record = result.getRight().toNullable() ?? fallback;
    final ids = record.messages.map((message) => message.id).toSet();
    final photos = linkedPhotos(record);
    emit(
      state.copy(
        conversation: record,
        translations: {...state.translations}
          ..removeWhere((id, _) => id == messageId || !ids.contains(id)),
        translationFailures: {
          ...state.translationFailures,
          ?messageId,
        }.intersection(ids),
        photos: {...state.photos}..removeWhere((id, _) => !photos.contains(id)),
        loadingPhotos: state.loadingPhotos.intersection(photos),
        photoFailures: state.photoFailures.intersection(photos),
        failure: ConversationFailure.denied,
      ),
    );
  }

  void edit(String text) {
    if (state.conversation == null ||
        state.busy ||
        state.pending ||
        state.conversation!.pendingUpload) {
      return;
    }
    _edited = true;
    emit(state.copy(draft: text));
    unawaited(_checkpoint());
  }

  Future<void> _checkpoint() async {
    _checkpointRequested = true;
    if (_checkpointing) return;
    _checkpointing = true;
    try {
      while (_checkpointRequested && !isClosed) {
        _checkpointRequested = false;
        final conversation = state.conversation,
            generation = _generation,
            text = state.draft;
        if (conversation == null || state.busy || state.pending) continue;
        final result = await repository.checkpoint(
          conversation.dialog.id,
          text,
        );
        if (isClosed ||
            generation != _generation ||
            state.busy ||
            state.pending ||
            state.draft != text) {
          continue;
        }
        result.fold((failure) => emit(state.copy(failure: failure)), (_) {});
      }
    } finally {
      _checkpointing = false;
    }
  }

  Future<void> apply(ConversationAction action) async {
    final selected = state.conversation;
    if (selected == null ||
        state.busy ||
        isClosed ||
        selected.pendingUpload ||
        state.pending && action != ConversationAction.retry) {
      return;
    }
    final generation = ++_generation;
    var completing = action == ConversationAction.retry
        ? selected.pendingAction ?? _pendingAction
        : action;
    emit(state.copy(busy: true, loading: false));
    if (action == ConversationAction.retry) {
      final reloaded = await repository.read(selected.dialog.id);
      if (isClosed || generation != _generation) return;
      final record = reloaded.getRight().toNullable();
      if (record == null) {
        emit(state.copy(busy: false, failure: reloaded.getLeft().toNullable()));
        return;
      }
      if (record.pendingOperation == null) {
        final operation = selected.pendingOperation ?? _pendingOperation;
        if (operation != null && record.confirmedOperation == operation) {
          _complete(record, completing);
        } else {
          emit(
            state.copy(
              conversation: record,
              pending: false,
              busy: false,
              failure: state.failure ?? ConversationFailure.conflict,
            ),
          );
        }
        return;
      }
      completing = record.pendingAction;
      _pendingOperation = record.pendingOperation;
      _pendingAction = completing;
    }
    final result = await repository.apply(
      selected.dialog.id,
      action,
      text: state.draft,
      photoIds: selected.draftPhotoIds,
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
        if (failure == ConversationFailure.denied) {
          await _resourceDenied();
          if (!isClosed && generation == _generation) {
            emit(state.copy(busy: false, pending: false, failure: failure));
          }
          return;
        }
        final uncertain = [
          ConversationFailure.unknownOutcome,
          ConversationFailure.network,
          ConversationFailure.timeout,
          ConversationFailure.storage,
        ].contains(failure);
        emit(state.copy(busy: false, pending: uncertain, failure: failure));
      },
      (record) async {
        _complete(record, completing);
      },
    );
  }

  void _complete(Conversation record, ConversationAction? action) {
    _edited = false;
    _pendingOperation = null;
    _pendingAction = null;
    emit(
      state.copy(
        conversation: record,
        draft: record.draft,
        pending: record.pendingOperation != null,
        busy: false,
        loading: false,
        clearFailure: true,
        completedAction: action,
        completionRevision: state.completionRevision + 1,
      ),
    );
    unawaited(_translate());
  }

  Set<String> linkedPhotos(Conversation record) => {
    ...record.jobPhotoIds,
    ...?record.contactRequest?.photoIds,
    ...record.draftPhotoIds,
    ...record.messages.expand((message) => message.photoIds),
  };

  Future<void> addPhoto({bool retry = false}) async {
    final selected = state.conversation;
    if (isClosed ||
        selected == null ||
        state.busy ||
        state.pending ||
        !retry &&
            (picker == null ||
                !selected.dialog.canPhoto ||
                selected.draftPhotoIds.isNotEmpty ||
                selected.pendingUpload)) {
      return;
    }
    final generation = ++_generation, chatId = selected.dialog.id;
    emit(state.copy(busy: true, loading: false));
    SelectedPhoto? source;
    if (!retry) {
      final picked = await picker!.pick();
      if (isClosed || generation != _generation) return;
      if (picked.isLeft()) {
        await _photoFinished(generation, chatId, picked.getLeft().toNullable());
        return;
      }
      source = picked.getRight().toNullable();
      if (source == null) {
        await _photoFinished(generation, chatId, null);
        return;
      }
    }
    final uploaded = await repository.attachPhoto(chatId, source);
    await _photoFinished(generation, chatId, uploaded.getLeft().toNullable());
  }

  Future<void> discardPhoto() async {
    final selected = state.conversation;
    if (isClosed || selected == null || state.busy || state.pending) return;
    final generation = ++_generation;
    emit(state.copy(busy: true, loading: false));
    final result = await repository.discardPhoto(selected.dialog.id);
    await _photoFinished(
      generation,
      selected.dialog.id,
      result.getLeft().toNullable(),
    );
  }

  Future<void> _photoFinished(
    int generation,
    String chatId,
    ConversationFailure? failure,
  ) async {
    if (isClosed || generation != _generation) return;
    final result = await repository.read(chatId);
    if (isClosed || generation != _generation) return;
    if (result.getLeft().toNullable() == ConversationFailure.denied) {
      _denied();
      return;
    }
    final record = result.getRight().toNullable(),
        ids = result.getRight().toNullable() == null
            ? <String>{}
            : linkedPhotos(result.getRight().toNullable()!);
    emit(
      state.copy(
        conversation: record,
        busy: false,
        pending: record?.pendingOperation != null,
        photos: Map.fromEntries(
          state.photos.entries.where((entry) => ids.contains(entry.key)),
        ),
        loadingPhotos: state.loadingPhotos.intersection(ids),
        photoFailures: state.photoFailures.intersection(ids),
        failure: failure ?? result.getLeft().toNullable(),
      ),
    );
    if (_edited) unawaited(_checkpoint());
  }

  void language(String locale) {
    if (_locale == locale || isClosed) return;
    _locale = locale;
    emit(state.copy(translations: const {}, translationFailures: const {}));
    unawaited(_translate());
  }

  void retryTranslation(String messageId) {
    emit(
      state.copy(
        translationFailures: {...state.translationFailures}..remove(messageId),
      ),
    );
    unawaited(_translate());
  }

  Future<void> loadPhoto(String id) async {
    final conversation = state.conversation;
    if (isClosed ||
        conversation == null ||
        state.loadingPhotos.contains(id) ||
        !linkedPhotos(conversation).contains(id)) {
      return;
    }
    final epoch = sessions.epoch,
        chatId = conversation.dialog.id,
        generation = _generation;
    emit(
      state.copy(
        // A new read must not display bytes authorized by an earlier request.
        photos: {...state.photos}..remove(id),
        loadingPhotos: {...state.loadingPhotos, id},
        photoFailures: {...state.photoFailures}..remove(id),
      ),
    );
    final result = await repository.photo(id);
    if (isClosed ||
        epoch != sessions.epoch ||
        generation != _generation ||
        state.conversation?.dialog.id != chatId ||
        !linkedPhotos(state.conversation!).contains(id)) {
      return;
    }
    final loading = {...state.loadingPhotos}..remove(id);
    result.fold(
      (failure) {
        emit(
          state.copy(
            loadingPhotos: loading,
            photoFailures: {...state.photoFailures, id},
            photos: {...state.photos}..remove(id),
            failure: failure == ConversationFailure.denied ? failure : null,
            deniedPhotos: failure == ConversationFailure.denied
                ? {...state.deniedPhotos, id}
                : state.deniedPhotos,
          ),
        );
      },
      (bytes) {
        final photos = {...state.photos}..remove(id);
        while (photos.keys.any((key) => key != viewingPhoto) &&
            photos.values.fold<int>(0, (size, bytes) => size + bytes.length) +
                    bytes.length >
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
      },
    );
    if (result.getLeft().toNullable() == ConversationFailure.denied) {
      await _resourceDenied();
    }
  }

  Future<void> _translate() async {
    if (_translationRunning || isClosed || state.conversation == null) return;
    _translationRunning = true;
    final generation = _generation,
        locale = _locale,
        chatId = state.conversation!.dialog.id;
    try {
      for (final message in state.conversation!.messages) {
        if (isClosed || generation != _generation || locale != _locale) break;
        if (message.mine ||
            message.original.isEmpty ||
            message.originalLanguage == locale ||
            state.translations.containsKey(message.id) ||
            state.translationFailures.contains(message.id)) {
          continue;
        }
        final result = await repository.translate(message, locale);
        if (isClosed ||
            generation != _generation ||
            locale != _locale ||
            state.conversation?.dialog.id != chatId ||
            !state.conversation!.messages.any(
              (value) =>
                  value.id == message.id && value.original == message.original,
            )) {
          break;
        }
        if (result.getLeft().toNullable() == ConversationFailure.denied) {
          await _resourceDenied(messageId: message.id);
          break;
        }
        result.fold(
          (failure) {
            if (failure != ConversationFailure.translationPending) {
              emit(
                state.copy(
                  translationFailures: {
                    ...state.translationFailures,
                    message.id,
                  },
                ),
              );
            }
          },
          (text) => emit(
            state.copy(translations: {...state.translations, message.id: text}),
          ),
        );
      }
    } finally {
      _translationRunning = false;
      if (!isClosed &&
          (generation != _generation || locale != _locale) &&
          state.conversation != null) {
        unawaited(_translate());
      }
    }
  }

  @override
  Future<void> close() {
    _generation++;
    stopPolling();
    unawaited(_session.cancel());
    return super.close();
  }
}
