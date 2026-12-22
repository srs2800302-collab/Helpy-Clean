import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';

import '../domain/session_repository.dart';

final class SessionState {
  const SessionState({this.identity, this.busy = false, this.failure});
  final CurrentIdentity? identity;
  final bool busy;
  final SessionFailure? failure;
}

final class SessionCubit extends Cubit<SessionState> {
  SessionCubit(this.repository)
    : super(SessionState(identity: repository.current)) {
    _subscription = repository.changes.listen((value) {
      if (!isClosed) emit(SessionState(identity: value, busy: _busy));
    });
  }
  final SessionRepository repository;
  late final StreamSubscription<CurrentIdentity?> _subscription;
  bool _busy = false;
  Future<void> attach(String token) async {
    if (_busy) return;
    _busy = true;
    emit(SessionState(identity: repository.current, busy: true));
    final result = await repository.attach(token);
    _busy = false;
    if (!isClosed) {
      result.fold(
        (failure) =>
            emit(SessionState(identity: repository.current, failure: failure)),
        (value) => emit(SessionState(identity: value)),
      );
    }
  }

  Future<void> restore() async {
    if (_busy) return;
    _busy = true;
    emit(const SessionState(busy: true));
    final result = await repository.restore();
    _busy = false;
    if (!isClosed) {
      result.fold(
        (failure) => emit(SessionState(failure: failure)),
        (identity) => emit(SessionState(identity: identity)),
      );
    }
  }

  Future<void> revalidate() async {
    if (_busy) return;
    if (repository.current == null) return restore();
    _busy = true;
    emit(SessionState(identity: repository.current, busy: true));
    final result = await repository.refresh();
    _busy = false;
    if (!isClosed) {
      emit(
        SessionState(
          identity: repository.current,
          failure: result.getLeft().toNullable(),
        ),
      );
    }
  }

  Future<void> signOut() async {
    final result = await repository.signOut();
    if (!isClosed) {
      result.fold(
        (failure) => emit(SessionState(failure: failure)),
        (_) => emit(const SessionState()),
      );
    }
  }

  @override
  Future<void> close() {
    unawaited(_subscription.cancel());
    return super.close();
  }
}
