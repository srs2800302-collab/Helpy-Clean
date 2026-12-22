import 'dart:async';
import 'dart:convert';

import 'package:flutter_bloc/flutter_bloc.dart';

import '../../session/domain/session_repository.dart';
import '../../storage/protected_storage.dart';
import '../domain/workspace_state.dart';

/// The identity of a mounted route is process-local; only its typed descriptor
/// and draft values enter the durable checkpoint.
final class WorkHandle {
  const WorkHandle(this.route);
  final WorkRoute route;
}

enum WorkspacePhase { waiting, restoring, ready, blocked }

final class WorkspaceState {
  const WorkspaceState({
    required this.handles,
    required this.views,
    this.catalogue = const WorkCatalogue(),
    this.phase = WorkspacePhase.waiting,
    this.writeFailed = false,
  });
  final List<WorkHandle> handles;
  final Map<WorkHandle, WorkView> views;
  final WorkCatalogue catalogue;
  final WorkspacePhase phase;
  final bool writeFailed;
  WorkView view(WorkHandle handle) => views[handle] ?? const WorkView();
  WorkspaceSnapshot get snapshot => WorkspaceSnapshot(
    pages: handles
        .map((h) => WorkPage(h.route, view(h)))
        .toList(growable: false),
    catalogue: catalogue,
  );
  WorkspaceState copy({
    List<WorkHandle>? handles,
    Map<WorkHandle, WorkView>? views,
    WorkCatalogue? catalogue,
    WorkspacePhase? phase,
    bool? writeFailed,
  }) => WorkspaceState(
    handles: handles ?? this.handles,
    views: views ?? this.views,
    catalogue: catalogue ?? this.catalogue,
    phase: phase ?? this.phase,
    writeFailed: writeFailed ?? this.writeFailed,
  );
}

final class WorkspaceCubit extends Cubit<WorkspaceState> {
  WorkspaceCubit(
    this.repository,
    this.sessions, {
    required this.origin,
    required this.localTest,
  }) : super(
         WorkspaceState(
           handles: [WorkHandle(const WorkRoute(WorkScreen.home))],
           views: const {},
         ),
       ) {
    _session = sessions.changes.listen((_) {
      if (_scope != null && !current) suspend();
    });
  }
  final WorkspaceRepository repository;
  final SessionRepository sessions;
  final String origin;
  final bool localTest;
  late final StreamSubscription<CurrentIdentity?> _session;
  String? _scope;
  int _epoch = -1, _generation = 0;
  bool _writing = false;
  WorkspaceSnapshot? _pending;
  String get sessionScope => jsonEncode([
    origin,
    localTest,
    sessions.current?.userId,
    sessions.current?.role.name,
  ]);
  bool get current =>
      _scope == sessionScope && _epoch == sessions.epoch && !isClosed;
  WorkHandle get home => state.handles.first;
  bool get ready => current && state.phase == WorkspacePhase.ready;
  int get generation => _generation;

  /// Synchronous fencing precedes the session repository's storage clear.
  /// An in-flight write was invoked earlier and cannot resurrect the key later.
  void suspend() {
    _generation++;
    _scope = null;
    _pending = null;
    _revoked.clear();
    if (!isClosed) {
      emit(
        WorkspaceState(
          handles: [WorkHandle(const WorkRoute(WorkScreen.home))],
          views: const {},
        ),
      );
    }
  }

  Future<bool> begin() async {
    suspend();
    final generation = _generation;
    _scope = sessionScope;
    _epoch = sessions.epoch;
    emit(state.copy(phase: WorkspacePhase.restoring));
    try {
      final loaded =
          await repository.read(_scope!) ?? const WorkspaceSnapshot();
      if (!current || generation != _generation) return false;
      final handles = loaded.pages
          .map((p) => WorkHandle(p.route))
          .toList(growable: false);
      emit(
        WorkspaceState(
          handles: handles,
          views: {
            for (var i = 0; i < handles.length; i++)
              handles[i]: loaded.pages[i].view,
          },
          catalogue: loaded.catalogue,
          phase: WorkspacePhase.restoring,
        ),
      );
      return true;
    } on ProtectedStorageException {
      if (current && generation == _generation) block();
      return false;
    } on FormatException {
      if (current && generation == _generation) block();
      return false;
    }
  }

  void block() {
    if (current) emit(state.copy(phase: WorkspacePhase.blocked));
  }

  void finish(List<WorkHandle> visible, WorkCatalogue catalogue) {
    if (!current || state.phase != WorkspacePhase.restoring) return;
    final handles = [home, ...visible];
    emit(
      state.copy(
        handles: handles,
        views: {for (final handle in handles) handle: state.view(handle)},
        catalogue: catalogue,
        phase: WorkspacePhase.ready,
      ),
    );
    _schedule();
  }

  final _revoked = <WorkHandle>{};
  void routes(List<WorkHandle> visible) {
    if (!ready) return;
    _revoked.retainAll(visible);
    // An inaccessible route and all children are excluded from restoration,
    // even if the current UI displays an access-denied message until Back.
    final handles = [home, ...visible.takeWhile((h) => !_revoked.contains(h))];
    if (handles.length == state.handles.length &&
        handles.asMap().entries.every(
          (e) => identical(e.value, state.handles[e.key]),
        )) {
      return;
    }
    emit(
      state.copy(
        handles: handles,
        views: {for (final handle in handles) handle: state.view(handle)},
      ),
    );
    _schedule();
  }

  void revoke(WorkHandle handle) {
    if (!ready || handle == home) return;
    final index = state.handles.indexOf(handle);
    if (index < 0) return;
    _revoked.add(handle);
    final handles = state.handles.take(index).toList(growable: false);
    emit(
      state.copy(
        handles: handles,
        views: {for (final entry in handles) entry: state.view(entry)},
      ),
    );
    _schedule();
  }

  void update(WorkHandle handle, WorkView Function(WorkView) change) {
    if (!current || !state.handles.contains(handle)) return;
    final old = state.view(handle), next = change(old);
    if (jsonEncode(old.toJson()) == jsonEncode(next.toJson())) return;
    emit(state.copy(views: {...state.views, handle: next}));
    if (ready) _schedule();
  }

  void catalogue(WorkCatalogue value) {
    if (!ready ||
        jsonEncode(value.toJson()) == jsonEncode(state.catalogue.toJson())) {
      return;
    }
    emit(state.copy(catalogue: value));
    _schedule();
  }

  void retryWrite() {
    if (!ready) return;
    emit(state.copy(writeFailed: false));
    _schedule();
  }

  void _schedule() {
    if (!ready) return;
    if (state.handles.length > 64) {
      emit(state.copy(writeFailed: true));
      return;
    }
    _pending = state.snapshot;
    if (!_writing) unawaited(_drain());
  }

  Future<void> _drain() async {
    _writing = true;
    try {
      while (ready && _pending != null) {
        final snapshot = _pending!, scope = _scope!, generation = _generation;
        _pending = null;
        try {
          await repository.write(scope, snapshot);
          if (current && generation == _generation && state.writeFailed) {
            emit(state.copy(writeFailed: false));
          }
        } on ProtectedStorageException {
          if (current && generation == _generation) {
            _pending ??= snapshot;
            emit(state.copy(writeFailed: true));
            return;
          }
        }
      }
    } finally {
      _writing = false;
    }
  }

  @override
  Future<void> close() async {
    suspend();
    await _session.cancel();
    await super.close();
  }
}
