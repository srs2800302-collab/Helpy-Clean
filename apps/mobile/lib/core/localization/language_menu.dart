import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import 'language_cubit.dart';

class LanguageMenu extends StatelessWidget {
  const LanguageMenu({required this.catalog, super.key});
  final FoundationCatalog catalog;
  @override
  Widget build(BuildContext context) =>
      BlocBuilder<LanguageCubit, LanguageState>(
        builder: (context, state) => PopupMenuButton<Language>(
          key: const ValueKey('language-menu'),
          icon: const Icon(Icons.language),
          tooltip: catalog.text(state.language, TextKey.language),
          initialValue: state.language,
          onSelected: context.read<LanguageCubit>().select,
          itemBuilder: (_) => Language.values
              .map(
                (language) => PopupMenuItem(
                  value: language,
                  key: ValueKey(language.name),
                  child: Text(catalog.languageName(language)),
                ),
              )
              .toList(growable: false),
        ),
      );
}
