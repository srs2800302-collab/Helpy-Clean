import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart';

import '../../../core/session/domain/session_repository.dart';
import '../../../core/session/domain/authentication_gateway.dart';

enum AuthenticationMode { signIn, register, recover }

enum AuthenticationNotice { unavailable, failed, requestAccepted, signedIn }

final class AuthenticationState {
  const AuthenticationState({
    this.busy = false,
    this.showPassword = false,
    this.emailInvalid = false,
    this.passwordRequired = false,
    this.notice,
  });

  final bool busy, showPassword, emailInvalid, passwordRequired;
  final AuthenticationNotice? notice;
}

final class AuthenticationCubit extends Cubit<AuthenticationState> {
  AuthenticationCubit({
    required this.mode,
    required this.gateway,
    required this.sessionAvailable,
  }) : super(const AuthenticationState());

  final AuthenticationMode mode;
  final AuthenticationGateway? gateway;
  final bool Function()? sessionAvailable;
  String _email = '', _password = '';

  void emailChanged(String value) {
    if (state.busy) return;
    _email = value;
    emit(
      AuthenticationState(
        showPassword: state.showPassword,
        passwordRequired: state.passwordRequired,
      ),
    );
  }

  void passwordChanged(String value) {
    if (state.busy) return;
    _password = value;
    emit(
      AuthenticationState(
        showPassword: state.showPassword,
        emailInvalid: state.emailInvalid,
      ),
    );
  }

  void togglePassword() {
    if (state.busy) return;
    emit(
      AuthenticationState(
        showPassword: !state.showPassword,
        emailInvalid: state.emailInvalid,
        passwordRequired: state.passwordRequired,
        notice: state.notice,
      ),
    );
  }

  Future<void> submit({bool google = false}) async {
    if (state.busy || (google && mode == AuthenticationMode.recover)) return;
    final email = _email.trim();
    if (!google) {
      final invalidEmail = !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')
          .hasMatch(email);
      final missingPassword =
          mode == AuthenticationMode.signIn && _password.isEmpty;
      if (invalidEmail || missingPassword) {
        emit(
          AuthenticationState(
            showPassword: state.showPassword,
            emailInvalid: invalidEmail,
            passwordRequired: missingPassword,
          ),
        );
        return;
      }
    }
    final adapter = gateway;
    if (adapter == null) {
      emit(
        AuthenticationState(
          showPassword: state.showPassword,
          notice: AuthenticationNotice.unavailable,
        ),
      );
      return;
    }
    emit(AuthenticationState(busy: true, showPassword: state.showPassword));
    try {
      final Either<SessionFailure, Unit> result = google
          ? await adapter.signInWithGoogle()
          : await (switch (mode) {
              AuthenticationMode.signIn => adapter.signInWithPassword(
                email: email,
                password: _password,
              ),
              AuthenticationMode.register => adapter.registerWithEmail(email),
              AuthenticationMode.recover => adapter.recoverAccess(email),
            });
      if (isClosed) return;
      final notice = result.fold(
        (_) => AuthenticationNotice.failed,
        (_) => google || mode == AuthenticationMode.signIn
            ? sessionAvailable?.call() == true
                  ? AuthenticationNotice.signedIn
                  : AuthenticationNotice.failed
            : AuthenticationNotice.requestAccepted,
      );
      emit(
        AuthenticationState(showPassword: state.showPassword, notice: notice),
      );
    } catch (_) {
      if (!isClosed) {
        emit(
          AuthenticationState(
            showPassword: state.showPassword,
            notice: AuthenticationNotice.failed,
          ),
        );
      }
    }
  }

  @override
  Future<void> close() {
    _email = '';
    _password = '';
    return super.close();
  }
}
