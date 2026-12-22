import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/design/helpy_theme.dart';
import 'package:material_ui/material_ui.dart';

ThemeData get evidenceTheme => HelpyDesign.theme();

Future<void> prepareVisuals(WidgetTester tester) async {
  if (!Platform.environment.containsKey('HELPY_R60_VISUAL_EVIDENCE')) return;
  await tester.runAsync(() async {
    final icons = FontLoader('MaterialIcons');
    icons.addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
    for (final font in ['NotoSans', 'NotoSansThai']) {
      final loader = FontLoader(font == 'NotoSans' ? 'HelpySans' : 'HelpyThai');
      loader.addFont(rootBundle.load('assets/fonts/$font.ttf'));
      await loader.load();
    }
  });
}

Future<void> captureVisual(
  WidgetTester tester,
  String name, {
  bool settle = true,
}) async {
  final directory = Platform.environment['HELPY_R60_VISUAL_EVIDENCE'];
  if (directory == null) return;
  if (settle) await tester.pumpAndSettle();
  final view = tester.binding.renderViews.first;
  final layer = view.debugLayer! as OffsetLayer;
  await tester.runAsync(() async {
    final ratio = view.configuration.devicePixelRatio;
    final image = await layer.toImage(
      Offset.zero & (view.size * ratio),
      pixelRatio: 1 / ratio,
    );
    try {
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await Directory(directory).create(recursive: true);
      await File('$directory/$name.png')
          .writeAsBytes(bytes!.buffer.asUint8List());
    } finally {
      image.dispose();
    }
  });
}

class EvidenceApp extends StatelessWidget {
  const EvidenceApp({required this.home, super.key});
  final Widget home;
  @override
  Widget build(BuildContext context) =>
      BlocBuilder<LanguageCubit, LanguageState>(
        builder: (context, state) => MaterialApp(
          debugShowCheckedModeBanner: false,
          locale: Locale(state.language.name),
          supportedLocales: Language.values
              .map((value) => Locale(value.name))
              .toList(),
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          theme: evidenceTheme,
          home: home,
        ),
      );
}
