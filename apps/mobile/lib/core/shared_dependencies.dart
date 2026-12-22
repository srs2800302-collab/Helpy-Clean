import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:get_it/get_it.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:fpdart/fpdart.dart';

import 'localization/language_cubit.dart';
import 'localization/language_preference.dart';
import 'session/domain/session_repository.dart';
import '../features/catalog/domain/catalog_repository.dart';
import '../features/catalog/presentation/catalog_cubit.dart';

const catalogAsset = 'packages/helpy_contracts/src/catalog.json';

Future<
  ({
    FoundationCatalog catalog,
    LanguageCubit languageCubit,
    CatalogCubit catalogCubit,
  })
>
configureSharedDependencies(
  CatalogRepository repository,
  LanguagePreference preference, {
  bool preview = false,
  SessionRepository? sessions,
  Future<Either<PreferenceFailure, Unit>> Function()? synchronizeLanguage,
  void Function(GetIt)? registerInfrastructure,
}) async {
  final container = GetIt.asNewInstance();
  registerInfrastructure?.call(container);
  container.registerSingleton<FoundationCatalog>(
    FoundationCatalog.fromJson(
      jsonDecode(await rootBundle.loadString(catalogAsset)),
    ),
  );
  container.registerSingleton<LanguagePreference>(preference);
  container.registerSingleton<CatalogRepository>(repository);
  container.registerFactory<LanguageCubit>(
    () => LanguageCubit(
      container<LanguagePreference>(),
      synchronize: synchronizeLanguage,
    ),
  );
  container.registerFactory<CatalogCubit>(
    () => CatalogCubit(
      container<CatalogRepository>(),
      allowRevisionSelection: preview,
      sessions: sessions,
    ),
  );
  return (
    catalog: container<FoundationCatalog>(),
    languageCubit: container<LanguageCubit>(),
    catalogCubit: container<CatalogCubit>(),
  );
}
