import 'package:fpdart/fpdart.dart';

import 'session_repository.dart';

/// The production adapter is supplied by the composition root. Sign-in may
/// return Right only after the authoritative session repository confirms it.
/// Email requests return Right only after the server accepts the request.
abstract interface class AuthenticationGateway {
  Future<Either<SessionFailure, Unit>> signInWithGoogle();
  Future<Either<SessionFailure, Unit>> signInWithPassword({
    required String email,
    required String password,
  });
  Future<Either<SessionFailure, Unit>> registerWithEmail(String email);
  Future<Either<SessionFailure, Unit>> recoverAccess(String email);
}
