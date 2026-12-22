import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:material_ui/material_ui.dart';
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/core/user_feature_routes.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_navigation.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_page.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/workspace/data/protected_workspace_repository.dart';
import 'package:helpy_mobile/core/workspace/domain/workspace_state.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_cubit.dart';

import 'f5_storage_fixture.dart';

final class _Session implements SessionRepository {
  _Session(this.storage);
  final TestProtectedStorage storage;
  final _events = StreamController<CurrentIdentity?>.broadcast(sync: true);
  @override
  CurrentIdentity? current = const CurrentIdentity(
    'synthetic-client',
    UserRole.client,
    'Client',
  );
  @override
  int epoch = 0;
  @override
  Stream<CurrentIdentity?> get changes => _events.stream;
  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      const Left(SessionFailure.denied);
  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async =>
      Right(current);
  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async =>
      current == null ? const Left(SessionFailure.denied) : Right(current!);
  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    current = null;
    epoch++;
    _events.add(null);
    await storage.clear();
    return const Right(unit);
  }

  Future<void> close() async {
    await _events.close();
  }
}

final class _Preference implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.ru);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language next) async =>
      const Right(unit);
}

final class _Catalogue implements CatalogRepository {
  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async =>
      const Right(PublicCatalogue('catalog:1', 'catalogue', 1, 1, [], [], []));
  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async =>
      const Right([]);
}

void main() {
  const map = WorkMap(
    latitude: 13,
    longitude: 100,
    zoom: 16,
    query: 'synthetic query',
    selectedLatitude: 13.1,
    selectedLongitude: 100.1,
    publicAddress: 'synthetic place',
    building: 'synthetic building',
    locale: 'en',
    editable: true,
  );
  const snapshot = WorkspaceSnapshot(
    pages: [
      WorkPage(WorkRoute(WorkScreen.home)),
      WorkPage(
        WorkRoute(WorkScreen.form, 'scenario'),
        WorkView(formInputs: {'partial': '1,'}),
      ),
      WorkPage(WorkRoute(WorkScreen.address, 'job'), WorkView(map: map)),
      WorkPage(
        WorkRoute(WorkScreen.dialogs),
        WorkView(dialog: 'chat', anchor: WorkAnchor('chat', 'message', 10)),
      ),
      WorkPage(
        WorkRoute(WorkScreen.finance),
        WorkView(amount: '123', pages: 2),
      ),
    ],
    catalogue: WorkCatalogue(
      catalogue: 'catalogue',
      selected: 'scenario',
      forms: [
        WorkForm(
          scenario: 'scenario',
          entity: 'service',
          category: 'category',
          form: 'form',
          answers: {
            'size': <num>[1, 2, 3],
            'number': 5,
          },
          tables: {
            'table': [
              {'text': 'test'},
            ],
          },
        ),
      ],
    ),
  );
  test('D08 typed checkpoint round trip retains only the explicit workspace schema', () {
    final restored = WorkspaceSnapshot.fromJson(
      jsonDecode(jsonEncode(snapshot.toJson())),
    );
    expect(restored.toJson(), snapshot.toJson());
    expect(restored.pages[2].view.map!.selectedLatitude, 13.1);
    expect(restored.pages[3].view.anchor!.itemId, 'message');
    expect(jsonEncode(restored.toJson()), isNot(contains('password')));
    expect(
      () => WorkRoute.fromJson({'screen': 'authentication', 'id': null}),
      throwsFormatException,
    );
    expect(
      () => WorkRoute.fromJson({'screen': 'chat', 'id': null}),
      throwsFormatException,
    );
    expect(
      () => WorkspaceSnapshot.fromJson({
        'pages': <Object?>[],
        'catalogue': const WorkCatalogue().toJson(),
      }),
      throwsFormatException,
    );
  });

  test(
    'D08 protected repository isolates scope and detects corrupted checkpoints',
    () async {
      final storage = TestProtectedStorage();
      final repository = ProtectedWorkspaceRepository(storage);
      await repository.write('client-local', snapshot);
      expect(
        (await repository.read('client-local'))!.toJson(),
        snapshot.toJson(),
      );
      expect(await repository.read('client-production'), isNull);
      expect(await repository.read('master-local'), isNull);
      await storage.write(ProtectedWorkspaceRepository.key, '{broken');
      await expectLater(repository.read('client-local'), throwsFormatException);
      expect(await storage.read(ProtectedWorkspaceRepository.key), '{broken');
    },
  );

  test('D08 new coordinator restores typed stack, Back and revoked suffix; sign-out fences an old write', () async {
    final storage = TestProtectedStorage();
    // Both the session and checkpoint use the same serialized protected store.
    final session = _Session(storage);
    final repository = ProtectedWorkspaceRepository(storage);
    var cubit = WorkspaceCubit(
      repository,
      session,
      origin: 'https://synthetic.invalid',
      localTest: true,
    );
    final scope = cubit.sessionScope;
    await repository.write(scope, snapshot);
    expect(await cubit.begin(), true);
    final restored = cubit.state.handles.skip(1).toList();
    cubit.finish(restored, cubit.state.catalogue);
    expect(cubit.ready, true);
    expect(cubit.state.view(restored.last).amount, '123');
    cubit.routes(restored.take(3).toList());
    await Future<void>.delayed(Duration.zero);
    await storage.read(ProtectedWorkspaceRepository.key);
    await cubit.close();
    cubit = WorkspaceCubit(
      repository,
      session,
      origin: 'https://synthetic.invalid',
      localTest: true,
    );
    expect(await cubit.begin(), true);
    final visible = cubit.state.handles.skip(1).toList();
    expect(visible.last.route.screen, WorkScreen.dialogs);
    cubit.finish(visible, cubit.state.catalogue);
    cubit.revoke(visible[1]);
    expect(cubit.state.handles.map((h) => h.route.screen), [
      WorkScreen.home,
      WorkScreen.form,
    ]);
    cubit.routes(visible);
    expect(cubit.state.handles.length, 2);
    await storage.read(ProtectedWorkspaceRepository.key);
    final started = Completer<void>(), release = Completer<void>();
    storage.beforeWrite = (_, _) async {
      if (!started.isCompleted) started.complete();
      await release.future;
    };
    cubit.update(visible.first, (v) => v.copy(scroll: 40));
    await started.future;
    final out = session.signOut();
    expect(cubit.ready, false);
    cubit.update(visible.first, (v) => v.copy(scroll: 50));
    release.complete();
    await out;
    expect(await repository.read(scope), isNull);
    await cubit.close();
    await session.close();
  });

  test('D08 temporary protected storage failure does not overwrite the saved draft', () async {
    final storage = TestProtectedStorage();
    final session = _Session(storage);
    final repository = ProtectedWorkspaceRepository(storage);
    final cubit = WorkspaceCubit(
      repository,
      session,
      origin: 'https://synthetic.invalid',
      localTest: true,
    );
    await repository.write(cubit.sessionScope, snapshot);
    storage.unavailable = true;
    expect(await cubit.begin(), false);
    expect(cubit.state.phase, WorkspacePhase.blocked);
    storage.unavailable = false;
    expect(await cubit.begin(), true);
    expect(cubit.state.snapshot.toJson(), snapshot.toJson());
    await cubit.close();
    await session.close();
  });

  testWidgets(
    'D08 app reconstructs a saved safe route after session confirmation and Back',
    (tester) async {
      final storage = TestProtectedStorage();
      final session = _Session(storage);
      final repository = ProtectedWorkspaceRepository(storage);
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final sessions = SessionCubit(session);
      final workspace = WorkspaceCubit(
        repository,
        session,
        origin: 'https://synthetic.invalid',
        localTest: true,
      );
      final navigation = WorkspaceNavigation(workspace);
      await repository.write(
        workspace.sessionScope,
        const WorkspaceSnapshot(
          pages: [
            WorkPage(WorkRoute(WorkScreen.home)),
            WorkPage(WorkRoute(WorkScreen.settings)),
          ],
        ),
      );
      await tester.pumpWidget(
        HelpyApp(
          catalog: catalog,
          languageCubit: LanguageCubit(_Preference()),
          catalogCubit: CatalogCubit(_Catalogue()),
          sessions: sessions,
          workspaceNavigation: navigation,
          restoreSessionOnStart: true,
          featureRoutes: UserFeatureRoutes(
            catalog: catalog,
            sessions: sessions,
            conversationCubit: () =>
                throw StateError('Unexpected conversation request'),
            supportCubit: () => throw StateError('Unexpected support request'),
            activityCubit: () =>
                throw StateError('Unexpected activity request'),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(workspace.ready, true);
      expect(
        tester.widget<CatalogPage>(find.byType(CatalogPage)).screen,
        CatalogScreen.settings,
      );
      navigation.key.currentState!.pop();
      await tester.pumpAndSettle();
      expect(
        tester.widget<CatalogPage>(find.byType(CatalogPage)).screen,
        CatalogScreen.home,
      );
      expect(workspace.state.handles.length, 1);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await sessions.close();
      await session.close();
    },
  );
}
