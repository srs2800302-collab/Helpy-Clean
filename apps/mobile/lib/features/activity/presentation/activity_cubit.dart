import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart';

import '../../../core/session/domain/session_repository.dart';
import '../../../core/sync/presentation/addressed_refresh_cubit.dart';
import '../domain/activity_repository.dart';

final class ActivityState {
  const ActivityState({
    this.snapshot,
    this.failure,
    this.busy = false,
    this.events = const {},
    this.channels = const {},
    this.sound = false,
    this.dirty = false,
    this.repaymentAmount = '',
    this.resource,
  });
  final ActivitySnapshot? snapshot;
  final ActivityFailure? failure;
  final bool busy, sound, dirty;
  final Set<String> events, channels;
  final String repaymentAmount;
  final ActivityResource? resource;
  ActivityState copy({
    ActivitySnapshot? snapshot,
    ActivityFailure? failure,
    bool? busy,
    Set<String>? events,
    Set<String>? channels,
    bool? sound,
    bool? dirty,
    String? repaymentAmount,
    ActivityResource? resource,
  }) => ActivityState(
    snapshot: snapshot ?? this.snapshot,
    failure: failure,
    busy: busy ?? this.busy,
    events: events ?? this.events,
    channels: channels ?? this.channels,
    sound: sound ?? this.sound,
    dirty: dirty ?? this.dirty,
    repaymentAmount: repaymentAmount ?? this.repaymentAmount,
    resource: resource ?? this.resource,
  );
}

final class ActivityCubit extends Cubit<ActivityState> {
  ActivityCubit(
    this.repository,
    this.sessions, {
    this.refreshCycle,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now,
       super(const ActivityState()) {
    var epoch = sessions.epoch;
    _session = sessions.changes.listen((identity) {
      if (!isClosed && (identity == null || epoch != sessions.epoch)) {
        epoch = sessions.epoch;
        _generation++;
        stop();
        emit(const ActivityState(failure: ActivityFailure.denied));
      }
    });
  }
  final ActivityRepository repository;
  final SessionRepository sessions;
  final AddressedRefreshCubit? refreshCycle;
  final DateTime Function() _now;
  ActivitySection? section;
  late final StreamSubscription<CurrentIdentity?> _session;
  Timer? _timer;
  void Function()? _stopCycle;
  int _refreshRevision = 0, _refreshApplied = -1;
  DateTime? _lastRead;
  int _generation = 0;
  Completer<void>? _reading;
  int _financialPages = 1, _inboxPages = 1;
  bool _resourceReading = false, _activityActive = false;
  bool _unreadOnly = false;

  int get loadedPages =>
      section == ActivitySection.inbox ? _inboxPages : _financialPages;

  /// Configure the authorized first read, never a command or replay.
  void restoreWindow(int pages, {required bool unreadOnly}) {
    if (state.snapshot != null || _reading != null || pages < 1) return;
    final count = pages.clamp(1, 128).toInt();
    if (section == ActivitySection.inbox) {
      _inboxPages = count;
      _unreadOnly = unreadOnly;
    } else if (section == ActivitySection.finance) {
      _financialPages = count;
    }
  }

  Future<void> filterInbox(bool unreadOnly) async {
    if (isClosed ||
        section != ActivitySection.inbox ||
        sessions.current == null ||
        _unreadOnly == unreadOnly) {
      return;
    }
    _unreadOnly = unreadOnly;
    _inboxPages = 1;
    final generation = ++_generation;
    final reading = _reading;
    // Never use the cursor or the visible rows of the opposite filter.
    emit(const ActivityState(busy: true));
    if (reading != null) await reading.future;
    if (isClosed || generation != _generation || sessions.current == null) {
      return;
    }
    emit(state.copy(busy: false));
    await load();
  }

  void start() {
    if (isClosed || sessions.current == null || _activityActive) return;
    _activityActive = true;
    final cycle = refreshCycle;
    if (cycle != null) {
      _stopCycle = cycle.watch(
        _onCycle,
        addressed: section != null,
        controlDue: _activityControlDue,
      );
    } else {
      _syncActivityTimer();
    }
    unawaited(load(background: state.snapshot != null));
  }

  bool get _snapshotNeedsRead =>
      state.snapshot == null ||
      state.snapshot!.pendingOperation != null ||
      state.failure != null ||
      _refreshApplied != _refreshRevision;

  bool get _controlReadDue {
    final last = _lastRead, now = _now();
    return last == null ||
        now.isBefore(last) ||
        now.difference(last) >= addressedControlReadInterval;
  }

  bool _activityControlDue() {
    final snapshot = state.snapshot;
    if (_snapshotNeedsRead) return true;
    return switch (section) {
      // Delivery claims need not append an event. Counterpart profiles and
      // job visibility can also change without an invalidation to this role.
      ActivitySection.inbox =>
        snapshot!.inbox.any((entry) => entry.type != 'inbox_message') ||
            _controlReadDue,
      // At a scheduled policy boundary there is no new event. For an
      // individual threshold that is already exceeded cash stays disabled,
      // regardless of the policy's routes. Instructions can change externally.
      ActivitySection.finance =>
        _financeNeedsPeriodicRead(snapshot!) || _controlReadDue,
      ActivitySection.preferences => false,
      null => true,
    };
  }

  bool _financeNeedsPeriodicRead(ActivitySnapshot snapshot) =>
      sessions.current?.role == UserRole.master &&
      (!_policyIndependentDebt(snapshot) ||
          snapshot.financial.any((entry) => entry.kind == 'repayment'));

  bool _policyIndependentDebt(ActivitySnapshot snapshot) {
    final debt = BigInt.tryParse(snapshot.debt?.amount ?? '');
    final threshold = BigInt.tryParse(snapshot.debt?.threshold ?? '');
    return snapshot.thresholdSource == 'individual' &&
        debt != null &&
        threshold != null &&
        debt >= threshold;
  }

  void _onCycle(AddressedRefreshPulse pulse) {
    if (!_activityActive || isClosed || sessions.current == null) return;
    if (section == null) {
      if (pulse.periodic) unawaited(load(background: true));
      return;
    }
    if (pulse.reconcile ||
        pulse.changes.any(
          (change) => switch (section) {
            ActivitySection.finance =>
              change.kind == 'job' ||
                  change.kind == 'repayment' ||
                  change.kind == 'account' ||
                  (change.type == 'operation:publish_policy' &&
                      state.snapshot != null &&
                      _financeNeedsPeriodicRead(state.snapshot!)),
            ActivitySection.inbox =>
              // Neither support lifecycle notification is a Mobile Inbox
              // row. The next addressed support reply can create a row.
              (!change.type.startsWith('operation:') &&
                      change.type != 'support_opened' &&
                      change.type != 'support_closed') ||
                  (_unreadOnly &&
                      (change.type == 'operation:mark_inbox_read' ||
                          change.type == 'operation:mark_chat_read')),
            ActivitySection.preferences =>
              change.type == 'operation:preferences' &&
                  change.kind == 'account' &&
                  change.id == sessions.current?.userId,
            null => false,
          },
        )) {
      _refreshRevision++;
    }
    // If a read or a write is in flight, its completion cannot consume a
    // newer invalidation. Retry the pending revision on the next shared tick.
    if (_activityControlDue()) {
      unawaited(load(background: true));
    }
  }

  void _syncActivityTimer() {
    if (!_activityActive || isClosed || refreshCycle != null) return;
    // Standalone/test compositions retain the previous recovery behavior.
    if (section == ActivitySection.preferences && !_snapshotNeedsRead) {
      _timer?.cancel();
      _timer = null;
      return;
    }
    _timer ??= Timer.periodic(const Duration(seconds: 5), (_) {
      unawaited(load(background: true));
    });
  }

  void stop() {
    _activityActive = false;
    _refreshRevision++;
    _stopCycle?.call();
    _stopCycle = null;
    _timer?.cancel();
    _timer = null;
  }

  void startResource(String kind, String id) {
    // Each resource route owns its Cubit and immutable resource identity.
    if (sessions.current == null ||
        isClosed ||
        _timer != null ||
        _stopCycle != null) {
      return;
    }
    final cycle = refreshCycle;
    if (cycle != null) {
      final addressed =
          kind == 'support' || kind == 'repayment' || kind == 'job';
      bool controlDue() {
        final resource = state.resource;
        return resource == null ||
            state.failure != null ||
            _refreshApplied != _refreshRevision ||
            _controlReadDue ||
            (kind == 'repayment' &&
                (resource.financialRecord?.instructionHistory.isNotEmpty ??
                    false)) ||
            // A master can be admitted solely via the public feed, and can
            // lose that admission at a deadline or another master's selection.
            (kind == 'job' &&
                sessions.current?.role == UserRole.master &&
                (resource.state == 'published' ||
                    resource.state == 'reserved'));
      }

      _stopCycle = cycle.watch(
        (pulse) {
          if (pulse.periodic) {
            unawaited(loadResource(kind, id));
            return;
          }
          if (pulse.reconcile ||
              pulse.changes.any(
                (change) =>
                    kind == 'support' &&
                        change.kind == kind &&
                        change.id == id &&
                        (change.type == 'support_opened' ||
                            change.type == 'operation:close_support' ||
                            change.type == 'support_closed') ||
                    kind == 'repayment' &&
                        (change.kind == kind && change.id == id ||
                            change.kind == 'account') ||
                    kind == 'job' &&
                        (change.kind == kind && change.id == id ||
                            change.kind == 'account'),
              )) {
            _refreshRevision++;
          }
          if (controlDue()) unawaited(loadResource(kind, id));
        },
        addressed: addressed,
        controlDue: controlDue,
      );
    } else {
      _timer = Timer.periodic(
        const Duration(seconds: 5),
        (_) => loadResource(kind, id),
      );
    }
    unawaited(loadResource(kind, id));
  }

  Future<void> loadResource(String kind, String id) async {
    final port = repository;
    if (port is! ActivityResourceRepository ||
        sessions.current == null ||
        isClosed ||
        state.busy ||
        _resourceReading) {
      return;
    }
    _resourceReading = true;
    final generation = _generation,
        epoch = sessions.epoch,
        revision = _refreshRevision;
    try {
      if (state.resource == null) emit(state.copy(busy: true));
      final result = await (port as ActivityResourceRepository).resource(
        kind,
        id,
      );
      if (isClosed || generation != _generation || epoch != sessions.epoch) {
        return;
      }
      result.fold(
        (failure) => failure == ActivityFailure.denied
            ? emit(const ActivityState(failure: ActivityFailure.denied))
            : emit(state.copy(busy: false, failure: failure)),
        (value) {
          _refreshApplied = revision;
          _lastRead = _now();
          emit(state.copy(busy: false, resource: value));
        },
      );
    } finally {
      _resourceReading = false;
    }
  }

  Future<void> load({
    bool moreFinance = false,
    bool moreInbox = false,
    bool background = false,
  }) async {
    final inFlight = _reading;
    if (inFlight != null) {
      if (!background && !moreFinance && !moreInbox) await inFlight.future;
      return;
    }
    if (isClosed ||
        state.busy ||
        sessions.current == null ||
        (moreFinance && state.snapshot?.financialCursor == null) ||
        (moreInbox && state.snapshot?.inboxCursor == null)) {
      return;
    }
    final generation = _generation,
        epoch = sessions.epoch,
        refreshRevision = _refreshRevision,
        old = state.snapshot,
        reading = Completer<void>();
    _reading = reading;
    if (!background) emit(state.copy(busy: true));
    try {
      final financial = <String, FinancialEntry>{},
          inbox = <String, InboxEntry>{};
      String? financialCursor = moreFinance ? old?.financialCursor : null;
      String? inboxCursor = moreInbox ? old?.inboxCursor : null;
      String? lastFinancialCursor, lastInboxCursor;
      ActivitySnapshot? value;
      final financialEnd = old == null || old.financial.isEmpty
              ? null
              : old.financial.last.id,
          inboxEnd = old == null || old.inbox.isEmpty ? null : old.inbox.last;
      final seenFinance = <String>{}, seenInbox = <String>{};
      var page = 0;
      final paging = moreFinance || moreInbox;
      do {
        final result = await repository.load(
          financialCursor: financialCursor,
          inboxCursor: inboxCursor,
          section: section,
          unreadOnly: _unreadOnly,
        );
        if (isClosed || generation != _generation || epoch != sessions.epoch) {
          return;
        }
        value = result.getRight().toNullable();
        if (value == null) {
          final failure = result.getLeft().toNullable();
          if (failure == ActivityFailure.denied) {
            _generation++;
            stop();
            emit(const ActivityState(failure: ActivityFailure.denied));
          } else {
            emit(state.copy(busy: false, failure: failure));
          }
          return;
        }
        if (page == 0 || financialCursor != null) {
          for (final entry in value.financial) {
            financial[entry.id] = entry;
          }
          lastFinancialCursor = value.financialCursor;
        }
        if (page == 0 || inboxCursor != null) {
          for (final entry in value.inbox) {
            inbox[entry.key] = entry;
          }
          lastInboxCursor = value.inboxCursor;
        }
        page++;
        financialCursor =
            !paging &&
                (page == 1 || financialCursor != null) &&
                (page < _financialPages ||
                    financialEnd != null &&
                        !financial.keys.any(
                          (id) => id.compareTo(financialEnd) >= 0,
                        ))
            ? lastFinancialCursor
            : null;
        inboxCursor =
            !paging &&
                (page == 1 || inboxCursor != null) &&
                (page < _inboxPages ||
                    inboxEnd != null &&
                        !inbox.values.any(
                          (entry) => entry.compareChronological(inboxEnd) >= 0,
                        ))
            ? lastInboxCursor
            : null;
        if ((financialCursor != null && !seenFinance.add(financialCursor)) ||
            (inboxCursor != null && !seenInbox.add(inboxCursor))) {
          emit(state.copy(busy: false, failure: ActivityFailure.invalid));
          return;
        }
      } while (financialCursor != null || inboxCursor != null);
      final latest = value;
      if (moreFinance) _financialPages++;
      if (moreInbox) _inboxPages++;
      final money = moreInbox
          ? old?.financial ?? latest.financial
          : moreFinance
          ? {
              for (final entry in [...?old?.financial, ...financial.values])
                entry.id: entry,
            }.values.toList()
          : financial.values.toList();
      final notifications =
          (moreFinance
                  ? old?.inbox ?? latest.inbox
                  : moreInbox
                  ? {
                      for (final entry in [...?old?.inbox, ...inbox.values])
                        entry.key: entry,
                    }.values.toList()
                  : inbox.values.toList())
              .toList();
      notifications.sort((a, b) => a.compareChronological(b));
      if (!paging) {
        _refreshApplied = refreshRevision;
        _lastRead = _now();
      }
      emit(
        state.copy(
          snapshot: ActivitySnapshot(
            financial: money,
            inbox: notifications,
            eventTypes: latest.eventTypes,
            availableChannels: latest.availableChannels,
            events: latest.events,
            channels: latest.channels,
            sound: latest.sound,
            debt: latest.debt,
            thresholdSource: latest.thresholdSource,
            pendingOperation: latest.pendingOperation,
            activeRepaymentId: latest.activeRepaymentId,
            financialCursor: moreInbox
                ? old?.financialCursor
                : lastFinancialCursor,
            inboxCursor: moreFinance ? old?.inboxCursor : lastInboxCursor,
          ),
          busy: false,
          events: state.dirty ? state.events : latest.events.toSet(),
          channels: state.dirty ? state.channels : latest.channels.toSet(),
          sound: state.dirty ? state.sound : latest.sound,
        ),
      );
    } finally {
      if (identical(_reading, reading)) _reading = null;
      reading.complete();
      _syncActivityTimer();
    }
  }

  void preferences({Set<String>? events, Set<String>? channels, bool? sound}) {
    if (state.busy || state.snapshot?.pendingOperation != null) return;
    final nextEvents = events ?? state.events,
        nextChannels = channels ?? state.channels,
        nextSound = sound ?? state.sound,
        confirmed = state.snapshot;
    final dirty =
        confirmed == null ||
        nextSound != confirmed.sound ||
        nextEvents.length != confirmed.events.length ||
        !nextEvents.containsAll(confirmed.events) ||
        nextChannels.length != confirmed.channels.length ||
        !nextChannels.containsAll(confirmed.channels);
    emit(
      state.copy(
        events: events ?? state.events,
        channels: channels ?? state.channels,
        sound: sound ?? state.sound,
        dirty: dirty,
      ),
    );
  }

  Future<void> perform(
    Future<Either<ActivityFailure, Unit>> Function() action, {
    bool repayment = false,
  }) async {
    if (isClosed || state.busy) return;
    final generation = ++_generation, old = state;
    emit(state.copy(busy: true));
    await _reading?.future;
    if (isClosed || generation != _generation || sessions.current == null) {
      return;
    }
    final result = await action();
    if (isClosed || generation != _generation) return;
    emit(
      state.copy(
        busy: false,
        failure: result.getLeft().toNullable(),
        events: old.events,
        channels: old.channels,
        sound: old.sound,
        dirty: result.isLeft() && old.dirty,
        repaymentAmount: repayment && result.isRight()
            ? ''
            : state.repaymentAmount,
      ),
    );
    await load();
    if (result.isLeft() && !isClosed && generation == _generation) {
      emit(
        state.copy(
          failure: result.getLeft().toNullable(),
          events: state.events,
          channels: state.channels,
          sound: state.sound,
          dirty: state.dirty,
        ),
      );
    }
    _syncActivityTimer();
  }

  void amount(String text) => emit(state.copy(repaymentAmount: text));
  bool validAmount(String text) =>
      state.snapshot?.activeRepaymentId == null &&
      _validAmount(text, state.snapshot?.debt?.amount);
  bool _validAmount(String text, String? outstanding) {
    final debt = BigInt.tryParse(outstanding ?? '');
    final value = RegExp(r'^[1-9][0-9]*$').hasMatch(text)
        ? BigInt.tryParse(text)
        : null;
    return sessions.current?.role == UserRole.master &&
        debt != null &&
        value != null &&
        value > BigInt.zero &&
        value <= debt;
  }

  Future<void> requestRepayment(String amount) async {
    if (!validAmount(amount)) {
      emit(state.copy(failure: ActivityFailure.invalid));
      return;
    }
    if (state.snapshot?.pendingOperation != null) return;
    final epoch = sessions.epoch;
    await perform(() async {
      final current = await repository.load(section: ActivitySection.finance);
      if (isClosed ||
          epoch != sessions.epoch ||
          sessions.current?.role != UserRole.master) {
        return const Left(ActivityFailure.denied);
      }
      final failure = current.getLeft().toNullable();
      if (failure != null) return Left(failure);
      final snapshot = current.getRight().toNullable();
      if (snapshot == null ||
          snapshot.pendingOperation != null ||
          snapshot.activeRepaymentId != null ||
          !_validAmount(amount, snapshot.debt?.amount)) {
        return const Left(ActivityFailure.invalid);
      }
      return repository.requestRepayment(amount);
    }, repayment: true);
  }

  Future<void> savePreferences() => perform(
    () => repository.preferences(
      state.events.toList(),
      state.channels.toList(),
      state.sound,
    ),
  );
  Future<void> retry() => perform(
    () => repository.retry(section: section),
    repayment:
        section == ActivitySection.finance &&
        state.snapshot?.pendingOperation != null,
  );
  @override
  Future<void> close() {
    _generation++;
    stop();
    unawaited(_session.cancel());
    return super.close();
  }
}
