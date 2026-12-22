import 'package:fpdart/fpdart.dart';

enum UserRole { client, master }

enum SessionFailure { denied, network, timeout, unavailable, invalid, storage }

final class CurrentIdentity {
  const CurrentIdentity(this.userId, this.role, this.displayName);
  final String userId;
  final UserRole role;
  final String displayName;
}

abstract interface class SessionRepository {
  CurrentIdentity? get current;
  int get epoch;
  Stream<CurrentIdentity?> get changes;
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token);
  Future<Either<SessionFailure, CurrentIdentity>> refresh();
  Future<Either<SessionFailure, CurrentIdentity?>> restore();
  Future<Either<SessionFailure, Unit>> signOut();
}
