import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_api.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_page.dart';
import 'package:material_ui/material_ui.dart';

import 'f5_visual_evidence.dart';
import 'f5_stand_fixture.dart';
import 'f5_storage_fixture.dart';

class _Language implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() => const Right(null);

  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

class _Rules implements CatalogRepository {
  final info = [
    for (final role in ['client', 'master'])
      for (var i = 0; i < 16; i++)
        PublicInformation(
          '$role-$i',
          LocalizedLabel(
            '$role $i ${'กฎและข้อกำหนดสำหรับการทำงานร่วมกัน ' * (i == 9 ? 120 : 1)}',
            '$role $i ${'Общее правило для работы на платформе. ' * (i == 9 ? 120 : 1)}',
            '$role $i ${'Rule for working together on the platform. ' * (i == 9 ? 120 : 1)}',
          ),
          role,
          null,
          null,
          null,
        ),
  ];

  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async =>
      Right(PublicCatalogue('rules:1', 'rules', 1, 1, [], info, []));

  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async =>
      const Right([]);
}

class _RulesSession extends Fake implements SessionRepository {
  final _changes = StreamController<CurrentIdentity?>.broadcast(sync: true);
  @override
  Stream<CurrentIdentity?> get changes => _changes.stream;
  @override
  CurrentIdentity? current;
  @override
  int epoch = 0;

  void use(UserRole? role) {
    epoch++;
    current = role == null ? null : CurrentIdentity(role.name, role, role.name);
    _changes.add(current);
  }
}

class _AuthorizedRules extends _Rules
    implements AuthorizedInformationRepository {
  _AuthorizedRules(this.session);
  final _RulesSession session;
  Completer<Either<CatalogFailure, List<AuthorizedRule>>>? delay;

  @override
  Future<Either<CatalogFailure, List<AuthorizedRule>>> information(
    String catalogKey,
    String locale, {
    PreviewScenario? scenario,
  }) async {
    if (delay case final pending?) return pending.future;
    return Right([
      AuthorizedRule(
        'private',
        '${session.current!.role.name} $locale private rule',
      ),
    ]);
  }
}

void main() {
  testWidgets(
    'R70 role, language and revocation replace the visible rules and any open detail',
    (tester) async {
      await prepareVisuals(tester);
      final resources = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final session = _RulesSession()..use(UserRole.client);
      final repository = _AuthorizedRules(session);
      final cubit = CatalogCubit(repository, sessions: session);
      final locale = LanguageCubit(_Language());
      await cubit.refresh();
      await locale.select(wire.Language.ru);
      await tester.pumpWidget(
        MultiBlocProvider(
          providers: [
            BlocProvider.value(value: cubit),
            BlocProvider.value(value: locale),
          ],
          child: EvidenceApp(
            home: CatalogPage(
              catalog: resources,
              screen: CatalogScreen.settings,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('general-information')), findsOneWidget);
      final ownRules = find.byKey(const ValueKey('own-role-rules'));
      expect(ownRules, findsOneWidget);
      await tester.tap(ownRules);
      await tester.pumpAndSettle();
      expect(find.text('client ru private rule'), findsOneWidget);
      await captureVisual(tester, 'r70-authorized-rules-client-ru');
      final old = repository.delay = Completer();
      await locale.select(wire.Language.en);
      await tester.pumpAndSettle();
      expect(find.text('client ru private rule'), findsNothing);
      repository.delay = null;
      session.use(UserRole.master);
      await tester.pumpAndSettle();
      old.complete(
        const Right([AuthorizedRule('retired', 'retired private rule')]),
      );
      await tester.pumpAndSettle();
      expect(find.text('retired private rule'), findsNothing);
      expect(find.text('master en private rule'), findsOneWidget);
      await captureVisual(tester, 'r70-authorized-rules-master-en');
      await locale.select(wire.Language.th);
      await tester.pumpAndSettle();
      await tester.tap(find.text('master th private rule'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('expanded-role-rule')), findsOneWidget);
      await captureVisual(tester, 'r70-authorized-rules-master-th');
      session.use(null);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('expanded-role-rule')), findsNothing);
      expect(find.text('master th private rule'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await cubit.close();
      await locale.close();
      await session._changes.close();
    },
  );

  test(
    'R70 rules read the active role from the real information API',
    () async {
      final stand = await ControlledStand.open();
      final api = stand.transport();
      final sessions = ApiSessionRepository(api, TestProtectedStorage());
      final cubit = CatalogCubit(
        CatalogApi(baseUrl: stand.origin, transport: api),
        sessions: sessions,
      );
      const safe = 'Клиент отвечает только на вопросы';
      const packaging = 'Helpy не требует вскрытия упаковки';
      const compatible = 'мастер обязан проверить новое оборудование';
      try {
        await cubit.refresh();
        String publicText() =>
            cubit.state.informationFor().map((item) => item.ru).join('\n');
        expect(publicText(), isNot(contains(safe)));
        expect(publicText(), isNot(contains(packaging)));
        final key = cubit.state.catalogue!.key;
        Future<String> blocks(String locale, {String? scenarioId}) async {
          final result = await cubit.authorizedInformation(
            key,
            scenarioId,
            locale,
          );
          expect(result.isRight(), isTrue);
          final values = result.getRight().toNullable()!;
          expect(values.toSet().length, values.length);
          return values.join('\n');
        }

        for (final role in ['client', 'master']) {
          expect(
            (await sessions.attach(await stand.token(api, role))).isRight(),
            isTrue,
          );
          expect(cubit.state.generalRules.length, 4);
          for (final locale in ['ru', 'en', 'th']) {
            final own = await cubit.authorizedInformation(
              key,
              null,
              locale,
              roleOnly: true,
            );
            expect(
              own.getRight().toNullable()!.length,
              role == 'client' ? 2 : 1,
            );
            final text = await blocks(locale);
            expect(text, contains('TEST ONLY $locale:'));
            expect(text.contains(safe), role == 'client');
            expect(text.contains(packaging), role == 'client');
            expect(text.contains(compatible), role == 'master');
          }
        }
        expect(
          await blocks('en', scenarioId: 'air-service:service'),
          contains('Мастер не выполняет работы на высоте'),
        );
        await sessions.signOut();
        final denied = await cubit.authorizedInformation(key, null, 'ru');
        expect(denied.getLeft().toNullable(), CatalogFailure.denied);
      } finally {
        await cubit.close();
        await sessions.dispose();
        api.close();
        await stand.close();
      }
    },
  );

  for (final language in wire.Language.values) {
    for (final master in [false, true]) {
      final role = master ? 'master' : 'client';
      testWidgets('R66 $role rules open independently in ${language.name}', (
        tester,
      ) async {
        await prepareVisuals(tester);
        await tester.binding.setSurfaceSize(const Size(320, 650));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final resources = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        final repository = _Rules(), locale = LanguageCubit(_Language());
        final cubit = CatalogCubit(repository)..role(master);
        await cubit.refresh();
        await locale.select(language);
        await tester.pumpWidget(
          MultiBlocProvider(
            providers: [
              BlocProvider.value(value: cubit),
              BlocProvider.value(value: locale),
            ],
            child: EvidenceApp(
              home: CatalogPage(
                catalog: resources,
                screen: CatalogScreen.information,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await captureVisual(tester, 'rules-$role-${language.name}');
        for (var i = 0; i < 16; i++) {
          final card = find.byKey(ValueKey('role-rule-$i'));
          await tester.scrollUntilVisible(card, 140);
          await tester.pumpAndSettle();
          final before = tester.getTopLeft(card);
          await tester.tap(card);
          await tester.pumpAndSettle();
          final expanded = find.byKey(const ValueKey('expanded-role-rule'));
          final expected = repository.info
              .singleWhere((item) => item.id == '$role-$i')
              .label
              .inLanguage(language.name);
          expect(
            find.descendant(of: expanded, matching: find.text(expected)),
            findsOneWidget,
          );
          if (i == 9) {
            final dialog = find.byType(Dialog);
            await captureVisual(tester, 'rules-long-$role-${language.name}');
            final scroll = find.descendant(
              of: dialog,
              matching: find.byType(Scrollable),
            );
            await tester.drag(scroll, const Offset(0, -170));
            await tester.pumpAndSettle();
            expect(
              tester.state<ScrollableState>(scroll).position.pixels,
              greaterThan(0),
            );
            expect(expanded, findsOneWidget);
            await tester.tapAt(tester.getCenter(dialog));
          } else {
            await tester.tapAt(const Offset(6, 6));
          }
          await tester.pumpAndSettle();
          expect(expanded, findsNothing);
          expect(tester.getTopLeft(card), before);
        }
        await tester.pumpWidget(const SizedBox.shrink());
        await cubit.close();
        await locale.close();
      });
    }
  }
}
