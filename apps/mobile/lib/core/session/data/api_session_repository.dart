import 'dart:async';
import 'dart:convert';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../api_transport.dart';
import '../../storage/protected_storage.dart';
import '../domain/session_repository.dart';

final class ApiSessionRepository implements SessionRepository {
  ApiSessionRepository(this.api, this.storage) {
    _removeObserver = api.observeUnauthorized(() {
      unawaited(signOut());
    });
  }
  final ApiTransport api;
  final ProtectedStorage storage;
  final _changes = StreamController<CurrentIdentity?>.broadcast(sync: true);
  CurrentIdentity? _current;
  String? _token;
  int _epoch = 0;
  Future<Either<SessionFailure, Unit>>? _signingOut;
  ({String userId, String role})? _previous;
  late final void Function() _removeObserver;
  Future<void> Function(String)? retireDeviceNotifications;
  @override
  CurrentIdentity? get current => _current;
  @override
  int get epoch => _epoch;
  @override
  Stream<CurrentIdentity?> get changes => _changes.stream;

  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async {
    final clearing = signOut(), epoch = _epoch;
    final cleared = await clearing;
    if (epoch != _epoch) return const Left(SessionFailure.denied);
    if (cleared.isLeft()) return Left(cleared.getLeft().toNullable()!);
    if (token.trim().isEmpty) return const Left(SessionFailure.denied);
    _token = token.trim();
    api.openSession(_token);
    return refresh();
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async {
    _invalidate();
    final epoch = _epoch;
    try {
      final stored = await storage.read('session');
      if (epoch != _epoch) return const Left(SessionFailure.denied);
      if (stored == null) return const Right(null);
      final value = jsonDecode(stored);
      if (value is! Map<String, Object?> ||
          value.length != 5 ||
          value['version'] != 1 ||
          value['origin'] != api.baseUrl ||
          value['token'] is! String ||
          (value['token']! as String).trim().isEmpty ||
          value['userId'] is! String ||
          !['client', 'master'].contains(value['role'])) {
        return const Left(SessionFailure.invalid);
      }
      _previous = (
        userId: value['userId']! as String,
        role: value['role']! as String,
      );
      _token = value['token']! as String;
      api.openSession(_token);
      return await refresh();
    } on ProtectedStorageException {
      return const Left(SessionFailure.storage);
    } on FormatException {
      return const Left(SessionFailure.invalid);
    }
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async {
    if (_token == null) return const Left(SessionFailure.denied);
    final epoch = _epoch;
    final result = await api.query(const wire.SessionQuery());
    if (epoch != _epoch) {
      await _signingOut;
      return const Left(SessionFailure.denied);
    }
    return result.fold<Future<Either<SessionFailure, CurrentIdentity>>>(
      (failure) async {
        final reason = switch (failure.kind) {
          TransportFailureKind.denied => SessionFailure.denied,
          TransportFailureKind.network => SessionFailure.network,
          TransportFailureKind.timeout => SessionFailure.timeout,
          TransportFailureKind.configuration ||
          TransportFailureKind.api => SessionFailure.unavailable,
          TransportFailureKind.invalid => SessionFailure.invalid,
        };
        if (reason == SessionFailure.denied) {
          await signOut();
        }
        return Left(reason);
      },
      (value) async {
        if (value is! wire.SessionQueryView ||
            !['client', 'master'].contains(value.role)) {
          await signOut();
          return const Left(SessionFailure.denied);
        }
        final identity = CurrentIdentity(
          value.userId,
          value.role == 'client' ? UserRole.client : UserRole.master,
          value.displayName,
        );
        try {
          if (_previous != null &&
              (_previous!.userId != identity.userId ||
                  _previous!.role != identity.role.name)) {
            // A server-side role/user change cannot revive the previous workspace.
            final token = _token;
            _invalidate();
            final changed = _epoch;
            await storage.clear();
            if (changed != _epoch) return const Left(SessionFailure.denied);
            _token = token;
            api.openSession(token);
          }
          final savingEpoch = _epoch;
          await storage.write(
            'session',
            jsonEncode({
              'version': 1,
              'origin': api.baseUrl,
              'token': _token,
              'userId': identity.userId,
              'role': identity.role.name,
            }),
          );
          if (savingEpoch != _epoch) return const Left(SessionFailure.denied);
        } on ProtectedStorageException {
          _invalidate();
          return const Left(SessionFailure.storage);
        }
        _previous = (userId: identity.userId, role: identity.role.name);
        _current = identity;
        _changes.add(identity);
        return Right(identity);
      },
    );
  }

  void _invalidate() {
    _epoch++;
    _token = null;
    _current = null;
    _previous = null;
    api.openSession(null);
    _changes.add(null);
  }

  @override
  Future<Either<SessionFailure, Unit>> signOut() {
    final token = _token;
    _invalidate();
    if (_signingOut != null) return _signingOut!;
    return _signingOut = (() async {
      try {
        if (token != null) await retireDeviceNotifications?.call(token);
        await storage.clear();
        return const Right<SessionFailure, Unit>(unit);
      } on ProtectedStorageException {
        return const Left<SessionFailure, Unit>(SessionFailure.storage);
      }
    })().whenComplete(() => _signingOut = null);
  }

  Future<void> dispose() async {
    _removeObserver();
    _invalidate();
    await _changes.close();
  }
}
