import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fpdart/fpdart.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_page.dart';
import 'package:material_ui/material_ui.dart';

final class _Preference implements LanguagePreference {
  const _Preference(this.language);
  final wire.Language language;
  @override
  Either<PreferenceFailure, wire.Language?> read() => Right(language);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language next) async =>
      const Right(unit);
}

final class _Sessions implements SessionRepository {
  final result = Completer<Either<SessionFailure, CurrentIdentity?>>();
  int restores = 0;
  int refreshes = 0;
  bool completed = false;
  @override
  CurrentIdentity? current;
  @override
  int get epoch => 0;
  @override
  Stream<CurrentIdentity?> get changes => const Stream.empty();
  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async {
    restores++;
    final restored = await result.future;
    current = restored.getOrElse((_) => null);
    completed = true;
    return restored;
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async {
    refreshes++;
    final identity = current;
    return identity == null
        ? const Left(SessionFailure.denied)
        : Right(identity);
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      const Left(SessionFailure.denied);

  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    current = null;
    return const Right(unit);
  }
}

final class _Catalogue implements CatalogRepository {
  _Catalogue(this.sessions);
  final _Sessions sessions;
  int catalogues = 0;
  int openJobs = 0;
  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async {
    expect(sessions.completed, isTrue);
    catalogues++;
    return const Right(
      PublicCatalogue('catalog:1', 'catalog', 1, 1, [], [], [
        PublicCategory(
          'startup',
          LocalizedLabel('Thai', 'Русский', 'English'),
          LocalizedLabel('Thai', 'Русский', 'English'),
        ),
      ]),
    );
  }

  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async {
    expect(sessions.completed, isTrue);
    openJobs++;
    return const Right([]);
  }
}

void main() {
  final catalog = wire.FoundationCatalog.fromJson(
    jsonDecode(
      File('../../packages/contracts/lib/src/catalog.json').readAsStringSync(),
    ),
  );
  final cases = <String, Either<SessionFailure, CurrentIdentity?>>{
    'guest': const Right(null),
    'client': const Right(CurrentIdentity('client', UserRole.client, 'Client')),
    'master': const Right(CurrentIdentity('master', UserRole.master, 'Master')),
    'revoked': const Left(SessionFailure.denied),
    'offline': const Left(SessionFailure.network),
    'timeout': const Left(SessionFailure.timeout),
    'storage': const Left(SessionFailure.storage),
  };
  for (final entry in cases.entries) {
    testWidgets('D08 first frame before restore: ${entry.key}', (tester) async {
      final repository = _Sessions();
      final sessions = SessionCubit(repository);
      final catalogue = _Catalogue(repository);
      final language = LanguageCubit(const _Preference(wire.Language.ru));
      final cubit = CatalogCubit(catalogue);
      await tester.pumpWidget(
        HelpyApp(
          catalog: catalog,
          languageCubit: language,
          catalogCubit: cubit,
          sessions: sessions,
          restoreSessionOnStart: true,
        ),
      );
      expect(repository.restores, 1);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.byType(CatalogPage), findsNothing);
      expect(find.byType(Navigator), findsNothing);
      expect(catalogue.catalogues, 0);
      expect(catalogue.openJobs, 0);
      expect(repository.current, isNull);
      await tester.pump(const Duration(seconds: 5));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(catalogue.catalogues, 0);
      expect(catalogue.openJobs, 0);
      if (entry.key == 'client') {
        for (final state in [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
          AppLifecycleState.resumed,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
        }
        await tester.pump();
        expect(repository.restores, 1);
        expect(repository.refreshes, 0);
        expect(catalogue.catalogues, 0);
      }
      repository.result.complete(entry.value);
      await tester.pumpAndSettle();
      expect(find.byType(CatalogPage), findsOneWidget);
      expect(find.byKey(const ValueKey('category-startup')), findsOneWidget);
      expect(catalogue.catalogues, 1);
      expect(catalogue.openJobs, 1);
      expect(repository.restores, 1);
      expect(sessions.state.identity, entry.value.getOrElse((_) => null));
      expect(sessions.state.failure, entry.value.getLeft().toNullable());
      expect(language.state.language, wire.Language.ru);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await sessions.close();
    });
  }
}
