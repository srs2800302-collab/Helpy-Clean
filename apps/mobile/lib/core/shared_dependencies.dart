import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:get_it/get_it.dart';
import 'package:helpy_contracts/helpy_contracts.dart';

import 'localization/language_cubit.dart';
import 'localization/language_preference.dart';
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
}) async {
  final container = GetIt.asNewInstance();
  container.registerSingleton<FoundationCatalog>(
    FoundationCatalog.fromJson(
      jsonDecode(await rootBundle.loadString(catalogAsset)),
    ),
  );
  container.registerSingleton<LanguagePreference>(preference);
  container.registerSingleton<CatalogRepository>(repository);
  container.registerFactory<LanguageCubit>(
    () => LanguageCubit(container<LanguagePreference>()),
  );
  container.registerFactory<CatalogCubit>(
    () => CatalogCubit(
      container<CatalogRepository>(),
      allowRevisionSelection: preview,
    ),
  );
  return (
    catalog: container<FoundationCatalog>(),
    languageCubit: container<LanguageCubit>(),
    catalogCubit: container<CatalogCubit>(),
  );
}
