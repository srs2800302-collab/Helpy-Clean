import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';

import '../../session/domain/session_repository.dart';
import '../domain/addressed_refresh_repository.dart';

// Reconcile resources even if an in-place restore preserves admission and tail.
// Consumers check this bound on the same clock, not with another timer.
const addressedControlReadInterval = Duration(seconds: 30);

final class AddressedRefreshPulse {
  const AddressedRefreshPulse({
    this.periodic = false,
    this.reconcile = false,
    this.changes = const [],
    this.revision = 0,
    this.epoch = -1,
  });
  final bool periodic, reconcile;
  final List<AddressedChange> changes;
  final int revision, epoch;
}

/// The authenticated NotificationReadCubit supplies the only periodic clock.
/// No timer, resource state, read acknowledgement or access decision is owned
/// here. Each consumer still reads its authoritative resource through its port.
final class AddressedRefreshCubit extends Cubit<AddressedRefreshPulse> {
  AddressedRefreshCubit(this.repository, this.sessions)
    : super(const AddressedRefreshPulse());

  final AddressedRefreshRepository repository;
  final SessionRepository sessions;
  AddressedCursor? _cursor;
  int _revision = 0, _epoch = -1;
  final _addressedWatchers = <Object, bool Function()?>{};
  bool _reading = false;

  /// A route lease. Consumers lacking complete signal coverage still receive
  /// the shared periodic pulse. Only an addressed consumer activates the query.
  void Function() watch(
    void Function(AddressedRefreshPulse) listener, {
    bool addressed = false,
    bool Function()? controlDue,
    void Function()? partialControl,
  }) {
    if (isClosed) return () {};
    final lease = Object();
    if (addressed) _addressedWatchers[lease] = controlDue;
    var active = true;
    final subscription = stream.listen((pulse) {
      if (active &&
          !isClosed &&
          pulse.revision == _revision &&
          pulse.epoch == sessions.epoch &&
          sessions.current != null) {
        if (pulse.periodic != addressed) {
          listener(pulse);
        } else if (pulse.periodic && controlDue?.call() == true) {
          // A slow event query cannot delay a time-dependent control read.
          listener(
            AddressedRefreshPulse(
              reconcile: true,
              revision: pulse.revision,
              epoch: pulse.epoch,
            ),
          );
        } else if (pulse.periodic) {
          // A narrow check need not wait for or replace the event window.
          partialControl?.call();
        }
      }
    });
    return () {
      if (!active) return;
      active = false;
      unawaited(subscription.cancel());
      if (addressed) {
        _addressedWatchers.remove(lease);
        if (_addressedWatchers.isEmpty) {
          // A later consumer must establish a new tail before using deltas.
          suspend();
        }
      }
    };
  }

  void suspend() {
    _revision++;
    _cursor = null;
  }

  void tick() {
    if (isClosed || sessions.current == null) return;
    if (_epoch != sessions.epoch) {
      suspend();
      _epoch = sessions.epoch;
    }
    emit(
      AddressedRefreshPulse(periodic: true, revision: _revision, epoch: _epoch),
    );
    // A due authoritative read can replace, but cannot advance, the event
    // window. Do not elide the request if another lease needs the window.
    if (!_reading &&
        _addressedWatchers.values.any((due) => due?.call() != true)) {
      unawaited(_read());
    }
  }

  bool _current(int revision, int epoch) =>
      !isClosed &&
      _addressedWatchers.isNotEmpty &&
      revision == _revision &&
      epoch == sessions.epoch &&
      sessions.current != null;

  Future<void> _read() async {
    _reading = true;
    final revision = _revision, epoch = _epoch, before = _cursor;
    void reconcile() {
      if (_current(revision, epoch)) {
        emit(
          AddressedRefreshPulse(
            reconcile: true,
            revision: revision,
            epoch: epoch,
          ),
        );
      }
    }

    try {
      final result = await repository.read(before?.wireValue ?? 'g1');
      if (!_current(revision, epoch)) return;
      final batch = result.fold<AddressedRefreshBatch?>(
        (_) => null,
        (value) => value,
      );
      if (batch == null) {
        // Failure is not an empty change window. Reconcile from the actual
        // resource, retain cursor, and retry on the next shared tick.
        reconcile();
        return;
      }
      final next = batch.cursor;
      final reset =
          next.reset ||
          before == null ||
          (before.anchor == null) != (next.anchor == null) ||
          before.generation != next.generation ||
          next.sequence < before.sequence;
      if ((reset && batch.changes.isNotEmpty) ||
          (!reset &&
              (next.sequence - before.sequence > 500 ||
                  next.sequence == before.sequence &&
                      batch.changes.isNotEmpty))) {
        _cursor = null;
        reconcile();
        return;
      }
      _cursor = next;
      if (reset || next.sequence - before.sequence == 500) {
        // A new tail cannot prove that loaded resources match that generation.
        // A full page may hide a later event in a growing backlog: reconcile
        // the authoritative resource without an unbounded catch-up loop.
        reconcile();
      } else {
        // Even an empty window lets a consumer retry a failed or busy read.
        emit(
          AddressedRefreshPulse(
            changes: batch.changes,
            revision: revision,
            epoch: epoch,
          ),
        );
      }
    } on Exception {
      reconcile();
    } finally {
      _reading = false;
    }
  }

  @override
  Future<void> close() {
    suspend();
    return super.close();
  }
}
