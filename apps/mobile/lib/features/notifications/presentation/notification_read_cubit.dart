import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart';

import '../../../core/session/domain/session_repository.dart';
import '../../../core/sync/presentation/addressed_refresh_cubit.dart';
import '../domain/notification_read_repository.dart';

final class NotificationReadState {
  const NotificationReadState({
    this.snapshot,
    this.failure,
    this.unreadOnly = false,
  });
  final NotificationReadSnapshot? snapshot;
  final ReadFailure? failure;
  final bool unreadOnly;
}

/// One periodic read cycle per authenticated app. A visible scoped reader
/// supplies the same server-confirmed global summary as an unscoped read.
/// No optimistic counters or acknowledgement based merely on fetched history.
final class NotificationReadCubit extends Cubit<NotificationReadState> {
  NotificationReadCubit(
    this.repository,
    this.sessions, {
    required this.allowed,
    this.onAcknowledged,
    this.summaryReader,
    this.refreshCycle,
    this.interval = const Duration(seconds: 5),
  }) : super(const NotificationReadState()) {
    _epoch = sessions.epoch;
    _session = sessions.changes.listen((_) {
      if (isClosed) return;
      final changed = _epoch != sessions.epoch || sessions.current == null;
      if (changed) {
        _epoch = sessions.epoch;
        _revision++;
        if (summaryReader == null) {
          _invalidateSummary();
          refreshCycle?.suspend();
        }
        _nextAckAt = null;
        emit(const NotificationReadState());
      }
      if (!_active) return;
      // Epoch changes retain independent invalidation and recovery. A refresh
      // of the same identity uses the owner's existing delegated read cycle.
      // The local reader must not queue a second read of that same scope.
      final owner = summaryReader;
      if (changed || (owner != null && !owner.admitted)) {
        refresh();
      } else if (owner == null) {
        _poll();
      }
    });
  }
  final NotificationReadRepository repository;
  final SessionRepository sessions;
  final bool Function() allowed;
  final void Function()? onAcknowledged;
  final NotificationReadCubit? summaryReader;
  final AddressedRefreshCubit? refreshCycle;
  final Duration interval;
  final _localReaders = <NotificationReadCubit>{};
  int _summaryIssued = 0, _summaryApplied = 0;
  late final StreamSubscription<CurrentIdentity?> _session;
  late int _epoch;
  ReadRequest _request = ReadRequest();
  Timer? _timer;
  bool _active = false, _reading = false, _writing = false, _queued = false;
  int _revision = 0;
  DateTime? _nextAckAt;

  bool get admitted =>
      !isClosed &&
      _active &&
      allowed() &&
      sessions.current != null &&
      sessions.epoch == _epoch;
  bool get canAcknowledge =>
      admitted &&
      !_reading &&
      !_writing &&
      state.snapshot != null &&
      state.failure == null;

  void start() {
    // Route and dependency callbacks can start the same reader repeatedly.
    // Starting is a lifecycle transition; explicit reads use refresh().
    if (isClosed || _active) return;
    _active = true;
    final summary = summaryReader;
    if (summary != null) {
      summary._localReaders.add(this);
      refresh();
    } else {
      _timer ??= Timer.periodic(interval, (_) {
        if (!admitted) return;
        _poll();
        refreshCycle?.tick();
      });
      _poll();
    }
  }

  void _poll() {
    if (!admitted) return;
    var delegated = false;
    for (final reader in _localReaders.toList(growable: false)) {
      if (!reader.admitted || reader._reading || reader._writing) continue;
      reader.refresh();
      delegated = true;
    }
    // A slow, paused, or absent scoped reader must not starve the badge.
    if (!delegated) refresh();
  }

  void _invalidateSummary() {
    final owner = summaryReader ?? this;
    owner._summaryApplied = ++owner._summaryIssued;
  }

  void _acceptSummary(
    NotificationReadSnapshot snapshot,
    int ticket,
    int epoch,
  ) {
    if (!admitted || sessions.epoch != epoch || ticket <= _summaryApplied) {
      return;
    }
    _summaryApplied = ticket;
    final summary = NotificationReadSnapshot(
      unreadCount: snapshot.unreadCount,
      dialogs: snapshot.dialogs,
    );
    if (state.failure != null || state.snapshot?.sameAs(summary) != true) {
      emit(
        NotificationReadState(snapshot: summary, unreadOnly: state.unreadOnly),
      );
    }
  }

  void stop({bool clear = false}) {
    final wasActive = _active;
    _active = false;
    final summary = summaryReader;
    summary?._localReaders.remove(this);
    if (summary == null) {
      _invalidateSummary();
      if (wasActive) refreshCycle?.suspend();
    }
    _timer?.cancel();
    _timer = null;
    _queued = false;
    _revision++;
    if (clear && !isClosed) emit(const NotificationReadState());
    // If a delegated in-flight read is invalidated on navigation, recover
    // its global summary immediately instead of waiting another full cycle.
    if (wasActive && _reading) summary?._poll();
  }

  void select(ReadRequest request) {
    if (isClosed || _request.sameAs(request)) return;
    final changedChat = _request.chatId != request.chatId;
    _request = request;
    _revision++;
    _nextAckAt = null;
    if (changedChat) emit(NotificationReadState(unreadOnly: state.unreadOnly));
    refresh();
  }

  void filter(bool value) {
    if (isClosed || state.unreadOnly == value) return;
    emit(
      NotificationReadState(
        snapshot: state.snapshot,
        failure: state.failure,
        unreadOnly: value,
      ),
    );
  }

  void refresh({bool invalidate = false}) {
    if (!admitted) return;
    if (invalidate) {
      _revision++;
      if (summaryReader == null) _invalidateSummary();
    }
    if (_reading || _writing) {
      _queued = true;
      return;
    }
    unawaited(_read());
  }

  bool _current(int revision, int epoch) =>
      admitted && revision == _revision && epoch == sessions.epoch;

  Future<void> _read() async {
    _reading = true;
    _queued = false;
    final revision = _revision, epoch = sessions.epoch;
    final owner = summaryReader ?? this;
    final ticket = ++owner._summaryIssued;
    try {
      final result = await repository.read(_request);
      if (!_current(revision, epoch)) return;
      if (summaryReader == null) {
        if (ticket <= _summaryApplied) return;
        _summaryApplied = ticket;
      }
      result.fold(
        (failure) {
          // A scoped denial can mean only that the selected chat is forbidden.
          // Revalidate the global summary independently; do not clear it here.
          summaryReader?.refresh();
          final snapshot = failure == ReadFailure.denied
              ? null
              : state.snapshot;
          if (state.failure != failure || state.snapshot != snapshot) {
            emit(
              NotificationReadState(
                snapshot: snapshot,
                failure: failure,
                unreadOnly: state.unreadOnly,
              ),
            );
          }
        },
        (snapshot) {
          summaryReader?._acceptSummary(snapshot, ticket, epoch);
          if (state.failure != null ||
              state.snapshot?.sameAs(snapshot) != true) {
            emit(
              NotificationReadState(
                snapshot: snapshot,
                unreadOnly: state.unreadOnly,
              ),
            );
          }
        },
      );
    } finally {
      _reading = false;
      if (_queued) refresh();
    }
  }

  Future<void> acknowledgeChat(
    String chatId,
    Iterable<String> visibleIds,
  ) async {
    if (!canAcknowledge ||
        _request.chatId != chatId ||
        (_nextAckAt?.isAfter(DateTime.now()) ?? false)) {
      return;
    }
    final known = state.snapshot!.chatMessages;
    final ids = visibleIds
        .toSet()
        .where((id) => known[id] == false)
        .take(readBatchLimit)
        .toList(growable: false);
    if (ids.isEmpty) return;
    await _acknowledge(() => repository.markChat(chatId, ids));
  }

  Future<void> acknowledgeInbox(String id, {required bool direct}) async {
    // Explicit user action on a standalone notification, never on a chat group.
    if (!admitted ||
        _writing ||
        state.failure != null ||
        _request.chatId != null) {
      return;
    }
    final status = direct
        ? state.snapshot?.inboxMessages[id]
        : state.snapshot?.events[id];
    if (status != false ||
        !(direct ? _request.inboxIds : _request.eventIds).contains(id)) {
      return;
    }
    await _acknowledge(
      () => repository.markInbox(
        eventIds: direct ? const [] : [id],
        inboxIds: direct ? [id] : const [],
      ),
    );
  }

  Future<void> _acknowledge(
    Future<Either<ReadFailure, Unit>> Function() command,
  ) async {
    _writing = true;
    _revision++;
    _invalidateSummary();
    final revision = _revision, epoch = sessions.epoch;
    try {
      final result = await command();
      if (_current(revision, epoch)) {
        final failure = result.getLeft().toNullable();
        if (failure != null) {
          _nextAckAt = DateTime.now().add(interval);
          emit(
            NotificationReadState(
              snapshot: failure == ReadFailure.denied ? null : state.snapshot,
              failure: failure,
              unreadOnly: state.unreadOnly,
            ),
          );
        } else {
          _nextAckAt = null;
        }
      }
    } finally {
      _writing = false;
      // A lost response can mean a committed receipt. Invalidate all summary
      // reads started before completion, then reconcile through the live scope.
      if (sessions.epoch == epoch && sessions.current != null) {
        _invalidateSummary();
        if (!isClosed) onAcknowledged?.call();
        if (!admitted) summaryReader?.refresh(invalidate: true);
      }
      if (admitted) refresh();
    }
  }

  @override
  Future<void> close() async {
    stop();
    await _session.cancel();
    await super.close();
  }
}
