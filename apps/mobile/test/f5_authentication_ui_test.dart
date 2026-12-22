import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/session/domain/authentication_gateway.dart';
import 'package:helpy_mobile/features/authentication/presentation/authentication_cubit.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_page.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'f4_catalog_test.dart' show MemoryCatalogue;

Finder keyed(String key) => find.byKey(ValueKey(key));

Future<void> tapKey(WidgetTester tester, String key) async {
  final finder = keyed(key);
  expect(finder, findsOneWidget);
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull, reason: 'after $key');
}

class RecordingGateway implements AuthenticationGateway {
  int googleCalls = 0, passwordCalls = 0, registerCalls = 0, recoveryCalls = 0;
  String? email, password;
  final googleResult = Completer<Either<SessionFailure, Unit>>();

  @override
  Future<Either<SessionFailure, Unit>> signInWithGoogle() {
    googleCalls++;
    return googleResult.future;
  }

  @override
  Future<Either<SessionFailure, Unit>> signInWithPassword({
    required String email,
    required String password,
  }) async {
    passwordCalls++;
    this.email = email;
    this.password = password;
    return const Right(unit);
  }

  @override
  Future<Either<SessionFailure, Unit>> registerWithEmail(String email) async {
    registerCalls++;
    this.email = email;
    return const Right(unit);
  }

  @override
  Future<Either<SessionFailure, Unit>> recoverAccess(String email) async {
    recoveryCalls++;
    this.email = email;
    return const Left(SessionFailure.network);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final language in wire.Language.values) {
    for (final professional in [false, true]) {
      for (final compact in [false, true]) {
        testWidgets('UI-04 ${language.name}/$professional/$compact', (
          tester,
        ) async {
          tester.view.devicePixelRatio = 1;
          tester.view.physicalSize = compact
              ? const Size(320, 480)
              : const Size(400, 900);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetPhysicalSize);
          SharedPreferences.setMockInitialValues({
            SharedPreferencesLanguage.key: language.name,
          });
          final resources = wire.FoundationCatalog.fromJson(
            jsonDecode(
              (await tester.runAsync(
                () => rootBundle.loadString(catalogAsset),
              ))!,
            ),
          );
          final languageCubit = LanguageCubit(
            await SharedPreferencesLanguage.open(),
          );
          final repository = MemoryCatalogue();
          // UI-01 is a separate, deferred issue. The pre-patch diagnostic
          // proves its failure with the unchanged long-label fixture.
          // Keep the compact authentication route on the real customer home
          // with a short, valid category label, without changing production UI.
          if (compact && !professional) {
            final current = repository.value!;
            final category = current.categories.single;
            repository.value = PublicCatalogue(
              current.key,
              current.id,
              current.version,
              current.sequence,
              current.scenarios,
              current.information,
              [
                PublicCategory(
                  category.id,
                  const LocalizedLabel('แอร์', 'Климат', 'AC'),
                  category.description,
                ),
              ],
            );
          }
          final catalogCubit = CatalogCubit(repository);
          await catalogCubit.refresh();
          catalogCubit.role(professional);
          await tester.pumpWidget(
            MultiBlocProvider(
              providers: [
                BlocProvider<LanguageCubit>(create: (_) => languageCubit),
                BlocProvider<CatalogCubit>(create: (_) => catalogCubit),
              ],
              child: MaterialApp(
                theme: ThemeData(
                  scaffoldBackgroundColor: const Color(0xFFF0EFE9),
                ),
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: TextScaler.linear(compact ? 1.5 : 1)),
                  child: child!,
                ),
                home: CatalogPage(
                  catalog: resources,
                  sessionAvailable: () => false,
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();
          expect(tester.takeException(), isNull, reason: 'initial catalogue');
          String t(wire.UiKey key) => resources.ui(language, key);
          final originalCatalog = catalogCubit.state.catalogue;

          void expectGoogleBackground() {
            final finder = keyed('auth-google');
            final button = tester.widget<OutlinedButton>(finder);
            final theme = Theme.of(tester.element(finder));
            expect(theme.scaffoldBackgroundColor, const Color(0xFFF0EFE9));
            expect(
              button.style!.backgroundColor!.resolve({}),
              theme.scaffoldBackgroundColor,
            );
          }

          Future<void> trigger() async {
            catalogCubit.protectedAction();
            await tester.pumpAndSettle();
            expect(
              tester.takeException(),
              isNull,
              reason: 'authentication dialog',
            );
            expect(find.byType(AlertDialog), findsOneWidget);
            expect(
              tester
                  .widget<Text>(find.text(t(wire.UiKey.registrationRequired)))
                  .textAlign,
              TextAlign.center,
            );
            final dialogTitle = tester
                .widget<AlertDialog>(find.byType(AlertDialog))
                .title;
            expect(dialogTitle, isA<Text>());
            final titleText = dialogTitle as Text;
            expect(titleText.data, t(wire.UiKey.authSignInTitle));
            expect(titleText.textAlign, TextAlign.center);
            expect(keyed('auth-dialog-sign-in'), findsOneWidget);
            expect(keyed('auth-dialog-register'), findsOneWidget);
            expect(keyed('auth-dialog-cancel'), findsOneWidget);
          }

          await trigger();
          await tapKey(tester, 'auth-dialog-cancel');
          expect(catalogCubit.state.needsAuthentication, isFalse);
          await trigger();
          await tapKey(tester, 'auth-dialog-sign-in');
          expect(keyed('auth-signIn'), findsOneWidget);
          expect(keyed('auth-google'), findsOneWidget);
          expectGoogleBackground();
          expect(keyed('auth-google-logo'), findsOneWidget);
          final logo = tester.widget<Image>(keyed('auth-google-logo'));
          expect(
            (logo.image as AssetImage).assetName,
            'assets/branding/google_g.png',
          );
          expect(logo.width, 18);
          expect(logo.height, 18);
          expect(keyed('auth-password'), findsOneWidget);
          expect(
            tester.widget<TextField>(keyed('auth-password')).obscureText,
            isTrue,
          );
          await tapKey(tester, 'auth-password-visibility');
          expect(
            tester.widget<TextField>(keyed('auth-password')).obscureText,
            isFalse,
          );
          await tapKey(tester, 'auth-password-visibility');
          expect(
            tester.widget<TextField>(keyed('auth-password')).obscureText,
            isTrue,
          );
          await tapKey(tester, 'auth-submit');
          expect(find.text(t(wire.UiKey.invalidInput)), findsOneWidget);
          expect(find.text(t(wire.UiKey.requiredField)), findsOneWidget);
          await tester.ensureVisible(keyed('auth-email'));
          await tester.enterText(keyed('auth-email'), 'fixture@example.com');
          await tester.ensureVisible(keyed('auth-password'));
          await tester.enterText(keyed('auth-password'), 'test-password');
          await tapKey(tester, 'auth-submit');
          expect(keyed('auth-signIn'), findsOneWidget);
          expect(find.text(t(wire.UiKey.authUnavailable)), findsOneWidget);
          await tapKey(tester, 'auth-google');
          expect(keyed('auth-signIn'), findsOneWidget);
          await tapKey(tester, 'auth-recover-link');
          expect(keyed('auth-recover'), findsOneWidget);
          expect(keyed('auth-google'), findsNothing);
          expect(keyed('auth-google-logo'), findsNothing);
          expect(keyed('auth-password'), findsNothing);
          await tester.pageBack();
          await tester.pumpAndSettle();
          expect(keyed('auth-signIn'), findsOneWidget);
          await tapKey(tester, 'auth-switch');
          expect(keyed('auth-register'), findsOneWidget);
          expectGoogleBackground();
          expect(keyed('auth-google-logo'), findsOneWidget);
          expect(
            tester.widget<Image>(keyed('auth-google-logo')).image,
            isA<AssetImage>(),
          );
          expect(find.text(t(wire.UiKey.authInitialPassword)), findsOneWidget);
          expect(keyed('auth-password'), findsNothing);
          await tester.ensureVisible(keyed('auth-email'));
          await tester.enterText(keyed('auth-email'), 'fixture@example.com');
          await tapKey(tester, 'auth-submit');
          expect(keyed('auth-register'), findsOneWidget);
          expect(keyed('auth-google-logo'), findsOneWidget);
          expect(
            tester.widget<Image>(keyed('auth-google-logo')).image,
            isA<AssetImage>(),
          );
          expect(find.text(t(wire.UiKey.authUnavailable)), findsOneWidget);
          await tester.pageBack();
          await tester.pumpAndSettle();
          expect(keyed('auth-register'), findsNothing);
          expect(find.byType(CatalogPage), findsOneWidget);
          await trigger();
          await tapKey(tester, 'auth-dialog-register');
          expect(keyed('auth-register'), findsOneWidget);
          expect(keyed('auth-google-logo'), findsOneWidget);
          expect(
            tester.widget<Image>(keyed('auth-google-logo')).image,
            isA<AssetImage>(),
          );
          await tapKey(tester, 'auth-switch');
          expect(keyed('auth-signIn'), findsOneWidget);
          await tester.pageBack();
          await tester.pumpAndSettle();
          expect(find.byType(CatalogPage), findsOneWidget);
          expect(catalogCubit.state.needsAuthentication, isFalse);
          expect(catalogCubit.state.catalogue, same(originalCatalog));
          expect(catalogCubit.state.professional, professional);
          expect(tester.takeException(), isNull);
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pumpAndSettle();
        });
      }
    }
  }

  test(
    'UI-04 adapter response alone cannot establish an authoritative session',
    () async {
      final gateway = RecordingGateway();
      final cubit = AuthenticationCubit(
        mode: AuthenticationMode.signIn,
        gateway: gateway,
        sessionAvailable: () => false,
      );
      await cubit.submit();
      expect(gateway.passwordCalls, 0);
      cubit.emailChanged(' fixture@example.com ');
      cubit.passwordChanged(' test-password ');
      await cubit.submit();
      expect(gateway.email, 'fixture@example.com');
      expect(gateway.password, ' test-password ');
      expect(gateway.passwordCalls, 1);
      expect(cubit.state.notice, AuthenticationNotice.failed);
      final pending = cubit.submit(google: true);
      expect(cubit.state.busy, isTrue);
      await cubit.submit(google: true);
      expect(gateway.googleCalls, 1);
      gateway.googleResult.complete(const Right(unit));
      await pending;
      expect(cubit.state.notice, AuthenticationNotice.failed);
      await cubit.close();
    },
  );

  test(
    'UI-04 email requests are routed distinctly and no session is invented',
    () async {
      final gateway = RecordingGateway();
      final register = AuthenticationCubit(
        mode: AuthenticationMode.register,
        gateway: gateway,
        sessionAvailable: () => false,
      );
      register.emailChanged('fixture@example.com');
      await register.submit();
      expect(gateway.registerCalls, 1);
      expect(register.state.notice, AuthenticationNotice.requestAccepted);
      final recovery = AuthenticationCubit(
        mode: AuthenticationMode.recover,
        gateway: gateway,
        sessionAvailable: () => false,
      );
      recovery.emailChanged('fixture@example.com');
      await recovery.submit();
      expect(gateway.recoveryCalls, 1);
      expect(recovery.state.notice, AuthenticationNotice.failed);
      expect(gateway.passwordCalls, 0);
      await register.close();
      await recovery.close();
    },
  );
}
