import 'package:material_ui/material_ui.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';

import 'core/localization/language_cubit.dart';
import 'features/foundation/presentation/foundation_page.dart';
import 'features/catalog/presentation/catalog_cubit.dart';
import 'features/catalog/presentation/catalog_page.dart';

class HelpyApp extends StatelessWidget {
  const HelpyApp({
    required this.catalog,
    required this.languageCubit,
    this.catalogCubit,
    this.navigatorKey,
    super.key,
  });

  final FoundationCatalog catalog;
  final LanguageCubit languageCubit;
  final CatalogCubit? catalogCubit;
  final GlobalKey<NavigatorState>? navigatorKey;

  @override
  Widget build(BuildContext context) => MultiBlocProvider(
    providers: [
      BlocProvider<LanguageCubit>(create: (_) => languageCubit),
      if (catalogCubit != null)
        BlocProvider<CatalogCubit>(create: (_) => catalogCubit!..refresh()),
    ],
    child: BlocBuilder<LanguageCubit, LanguageState>(
      builder: (context, state) => MaterialApp(
        debugShowCheckedModeBanner: false,
        navigatorKey: navigatorKey,
        title: catalog.text(state.language, TextKey.title),
        locale: Locale(state.language.name),
        supportedLocales: Language.values
            .map((language) => Locale(language.name))
            .toList(growable: false),
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        theme: ThemeData(
          fontFamily: 'HelpySans',
          fontFamilyFallback: const ['HelpyThai'],
          colorScheme: ColorScheme.fromSeed(
            seedColor: const Color(0xFF203E37),
            surface: const Color(0xFFF1F0E9),
          ),
        ),
        home: catalogCubit == null
            ? FoundationPage(catalog: catalog)
            : CatalogPage(catalog: catalog),
      ),
    ),
  );
}
