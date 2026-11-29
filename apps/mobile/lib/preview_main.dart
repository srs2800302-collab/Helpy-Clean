import 'dart:convert';
import 'dart:js_interop';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/semantics.dart';

import 'app.dart';
import 'core/localization/language_preference.dart';
import 'core/shared_dependencies.dart';
import 'features/catalog/data/preview_catalog_repository.dart';

@JS('helpyPreview.listen')
external void listen(JSFunction callback);
@JS('helpyPreview.applied')
external void applied(int serial);
@JS('helpyPreview.rejected')
external void rejected(int serial);
@JS('helpyPreview.cleared')
external void cleared(int serial);

final class _PreviewLanguage implements LanguagePreference {
  Language? language;
  @override
  Either<PreferenceFailure, Language?> read() => Right(language);
  @override
  Future<Either<PreferenceFailure, Unit>> write(Language next) async {
    language = next;
    return const Right(unit);
  }
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SemanticsBinding.instance.ensureSemantics();
  final repository = PreviewCatalogRepository();
  final navigator = GlobalKey<NavigatorState>();
  final dependencies = await configureSharedDependencies(
    repository,
    _PreviewLanguage(),
    preview: true,
  );
  runApp(
    HelpyApp(
      catalog: dependencies.catalog,
      languageCubit: dependencies.languageCubit,
      catalogCubit: dependencies.catalogCubit,
      navigatorKey: navigator,
    ),
  );
  listen(
    ((JSString message) {
      Future<void> accept() async {
        int? serial;
        try {
          final value = jsonDecode(message.toDart);
          if (value is Map<String, Object?> &&
              value.length == 2 &&
              value['type'] == 'helpy.preview.clear' &&
              value['serial'] is int) {
            serial = value['serial']! as int;
            repository.clear(serial);
            dependencies.catalogCubit.clear();
            navigator.currentState?.popUntil((route) => route.isFirst);
            await WidgetsBinding.instance.endOfFrame;
            cleared(serial);
            return;
          }
          if (value is! Map<String, Object?> ||
              value.length != 3 ||
              value['type'] != 'helpy.preview.snapshot' ||
              value['serial'] is! int) {
            return;
          }
          serial = value['serial']! as int;
          repository.replace(value['catalog'], serial);
          await dependencies.catalogCubit.refresh();
          await WidgetsBinding.instance.endOfFrame;
          applied(serial);
        } on FormatException {
          if (serial != null) rejected(serial);
        } on StateError {
          if (serial != null) rejected(serial);
        }
      }

      accept();
    }).toJS,
  );
}
