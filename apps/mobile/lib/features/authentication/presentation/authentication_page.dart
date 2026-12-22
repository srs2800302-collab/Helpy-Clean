import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/localization/language_cubit.dart';
import '../../../core/session/domain/authentication_gateway.dart';
import 'authentication_cubit.dart';

class AuthenticationPage extends StatelessWidget {
  const AuthenticationPage({
    required this.catalog,
    required this.mode,
    this.gateway,
    this.sessionAvailable,
    super.key,
  });

  final FoundationCatalog catalog;
  final AuthenticationMode mode;
  final AuthenticationGateway? gateway;
  final bool Function()? sessionAvailable;

  Route<void> _route(AuthenticationMode next) => MaterialPageRoute<void>(
    builder: (_) => AuthenticationPage(
      catalog: catalog,
      mode: next,
      gateway: gateway,
      sessionAvailable: sessionAvailable,
    ),
  );

  @override
  Widget build(BuildContext context) => BlocProvider(
    create: (_) => AuthenticationCubit(
      mode: mode,
      gateway: gateway,
      sessionAvailable: sessionAvailable,
    ),
    child: BlocConsumer<AuthenticationCubit, AuthenticationState>(
      listenWhen: (previous, current) =>
          previous.notice != current.notice &&
          current.notice == AuthenticationNotice.signedIn,
      listener: (context, state) {
        TextInput.finishAutofillContext();
        if (ModalRoute.of(context)?.isCurrent == true) {
          Navigator.of(context).pop();
        }
      },
      builder: (context, state) {
        final language = context.watch<LanguageCubit>().state.language;
        String t(UiKey key) => catalog.ui(language, key);
        final cubit = context.read<AuthenticationCubit>();
        final background = Theme.of(context).scaffoldBackgroundColor;
        final signingIn = mode == AuthenticationMode.signIn;
        final recovering = mode == AuthenticationMode.recover;
        final title = t(switch (mode) {
          AuthenticationMode.signIn => UiKey.authSignInTitle,
          AuthenticationMode.register => UiKey.authRegisterTitle,
          AuthenticationMode.recover => UiKey.authRecoveryTitle,
        });
        final notice =
            state.notice ??
            (gateway == null ? AuthenticationNotice.unavailable : null);
        final noticeText = switch (notice) {
          AuthenticationNotice.unavailable => t(UiKey.authUnavailable),
          AuthenticationNotice.failed => t(UiKey.authFailed),
          AuthenticationNotice.requestAccepted => t(UiKey.authRequestAccepted),
          _ => null,
        };
        return HelpyScaffold(
          appBar: HelpyAppBar(title: title),
          body: SafeArea(
            child: LayoutBuilder(
              builder: (context, constraints) => SingleChildScrollView(
                key: const ValueKey('auth-scroll'),
                padding: const EdgeInsets.all(HelpyDesign.screenPadding),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: constraints.maxHeight > 40
                        ? constraints.maxHeight - 40
                        : 0,
                  ),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 480),
                      child: AutofillGroup(
                        onDisposeAction: AutofillContextAction.cancel,
                        child: Column(
                          key: ValueKey('auth-${mode.name}'),
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (!recovering) ...[
                              OutlinedButton(
                                key: const ValueKey('auth-google'),
                                onPressed: state.busy
                                    ? null
                                    : () => cubit.submit(google: true),
                                style: OutlinedButton.styleFrom(
                                  backgroundColor: background,
                                  foregroundColor: const Color(0xFF1F1F1F),
                                  side: const BorderSide(
                                    color: Color(0xFF747775),
                                  ),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 8,
                                  ),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Image.asset(
                                      'assets/branding/google_g.png',
                                      key: const ValueKey('auth-google-logo'),
                                      width: 18,
                                      height: 18,
                                      fit: BoxFit.contain,
                                      excludeFromSemantics: true,
                                    ),
                                    const SizedBox(width: 10),
                                    Flexible(
                                      child: Text(
                                        t(UiKey.authGoogle),
                                        textAlign: TextAlign.center,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: 12),
                              Text(
                                t(UiKey.authOr),
                                textAlign: TextAlign.center,
                              ),
                              const SizedBox(height: 12),
                            ],
                            TextField(
                              key: const ValueKey('auth-email'),
                              enabled: !state.busy,
                              keyboardType: TextInputType.emailAddress,
                              textInputAction: signingIn
                                  ? TextInputAction.next
                                  : TextInputAction.done,
                              autocorrect: false,
                              autofillHints: signingIn
                                  ? const [
                                      AutofillHints.username,
                                      AutofillHints.email,
                                    ]
                                  : const [AutofillHints.email],
                              onChanged: cubit.emailChanged,
                              decoration: InputDecoration(
                                labelText: t(UiKey.emailAddress),
                                border: HelpyDesign.fieldBorder,
                                errorText: state.emailInvalid
                                    ? t(UiKey.invalidInput)
                                    : null,
                              ),
                            ),
                            if (signingIn) ...[
                              const SizedBox(height: 12),
                              TextField(
                                key: const ValueKey('auth-password'),
                                enabled: !state.busy,
                                obscureText: !state.showPassword,
                                autocorrect: false,
                                enableSuggestions: false,
                                autofillHints: const [AutofillHints.password],
                                textInputAction: TextInputAction.done,
                                onChanged: cubit.passwordChanged,
                                decoration: InputDecoration(
                                  labelText: t(UiKey.authPassword),
                                  border: HelpyDesign.fieldBorder,
                                  errorText: state.passwordRequired
                                      ? t(UiKey.requiredField)
                                      : null,
                                  suffixIcon: IconButton(
                                    key: const ValueKey(
                                      'auth-password-visibility',
                                    ),
                                    tooltip: t(
                                      state.showPassword
                                          ? UiKey.authHidePassword
                                          : UiKey.authShowPassword,
                                    ),
                                    onPressed: state.busy
                                        ? null
                                        : cubit.togglePassword,
                                    icon: Icon(
                                      state.showPassword
                                          ? Icons.visibility_off
                                          : Icons.visibility,
                                    ),
                                  ),
                                ),
                              ),
                            ],
                            const SizedBox(height: 16),
                            FilledButton(
                              key: const ValueKey('auth-submit'),
                              onPressed: state.busy
                                  ? null
                                  : () => cubit.submit(),
                              child: Text(
                                t(switch (mode) {
                                  AuthenticationMode.signIn => UiKey.signIn,
                                  AuthenticationMode.register =>
                                    UiKey.authRegister,
                                  AuthenticationMode.recover =>
                                    UiKey.authRecover,
                                }),
                                textAlign: TextAlign.center,
                              ),
                            ),
                            if (mode == AuthenticationMode.register) ...[
                              const SizedBox(height: 8),
                              Text(
                                t(UiKey.authInitialPassword),
                                textAlign: TextAlign.center,
                              ),
                            ],
                            if (state.busy) const LinearProgressIndicator(),
                            if (noticeText != null) ...[
                              const SizedBox(height: 12),
                              Semantics(
                                liveRegion: true,
                                child: Text(
                                  noticeText,
                                  key: const ValueKey('auth-notice'),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            ],
                            if (signingIn)
                              TextButton(
                                key: const ValueKey('auth-recover-link'),
                                onPressed: state.busy
                                    ? null
                                    : () => Navigator.of(context).push<void>(
                                        _route(AuthenticationMode.recover),
                                      ),
                                child: Text(
                                  t(UiKey.authForgotPassword),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            if (!recovering) ...[
                              const Divider(),
                              TextButton(
                                key: const ValueKey('auth-switch'),
                                onPressed: state.busy
                                    ? null
                                    : () => Navigator.of(context)
                                          .pushReplacement<void, void>(
                                            _route(
                                              signingIn
                                                  ? AuthenticationMode.register
                                                  : AuthenticationMode.signIn,
                                            ),
                                          ),
                                child: Text(
                                  t(
                                    signingIn
                                        ? UiKey.authRegister
                                        : UiKey.authExistingAccount,
                                  ),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    ),
  );
}
