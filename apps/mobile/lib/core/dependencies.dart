import 'package:helpy_contracts/helpy_contracts.dart';

import 'localization/language_cubit.dart';
import 'localization/shared_preferences_language.dart';
import 'shared_dependencies.dart';
import '../features/catalog/data/catalog_api.dart';
import '../features/catalog/presentation/catalog_cubit.dart';

export 'shared_dependencies.dart' show catalogAsset;

Future<
  ({
    FoundationCatalog catalog,
    LanguageCubit languageCubit,
    CatalogCubit catalogCubit,
  })
>
configureDependencies() async => configureSharedDependencies(
  CatalogApi(
    baseUrl: const String.fromEnvironment('HELPY_API_URL'),
    localTest: const bool.fromEnvironment('HELPY_LOCAL_TEST'),
  ),
  await SharedPreferencesLanguage.open(),
);
