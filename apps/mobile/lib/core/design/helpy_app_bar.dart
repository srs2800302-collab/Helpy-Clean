import 'dart:math' as math;

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../features/notifications/presentation/notification_read_scope.dart';
import '../localization/language_cubit.dart';
import '../localization/language_menu.dart';
import 'helpy_theme.dart';

/// Configuration for the shared top bar. The scaffold supplies its actual
/// layout width instead of inferring it from the surrounding MediaQuery.
final class HelpyAppBar {
  const HelpyAppBar({
    this.title,
    this.subtitle,
    this.leading,
    this.inboxCatalog,
    this.actions = const [],
  });

  final String? title;
  final String? subtitle;
  final Widget? leading;
  final FoundationCatalog? inboxCatalog;
  final List<Widget> actions;

  AppBar build(BuildContext context, double width) => _buildAppBar(
    context,
    width: width,
    title: title,
    subtitle: subtitle,
    leading: leading,
    inboxCatalog: inboxCatalog,
    actions: actions,
  );
}

/// Keep viewport-dependent header layout inside this boundary. In particular,
/// IME changes must not recreate the screen's form or footer widget instances.
class HelpyScaffold extends StatelessWidget {
  const HelpyScaffold({
    required this.appBar,
    this.body,
    this.bottomNavigationBar,
    super.key,
  });

  final HelpyAppBar appBar;
  final Widget? body;
  final Widget? bottomNavigationBar;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) => Scaffold(
      appBar: appBar.build(context, constraints.maxWidth),
      body: body,
      bottomNavigationBar: bottomNavigationBar,
    ),
  );
}

AppBar _buildAppBar(
  BuildContext context, {
  required double width,
  String? title,
  String? subtitle,
  Widget? leading,
  FoundationCatalog? inboxCatalog,
  required List<Widget> actions,
}) {
  final route = ModalRoute.of(context);
  final back =
      leading ??
      (route?.impliesAppBarDismissal == true
          ? (route is PageRoute<Object?> && route.fullscreenDialog
                ? const CloseButton()
                : const BackButton())
          : null);
  final language = inboxCatalog == null
      ? null
      : context.watch<LanguageCubit>().state.language;
  final bell =
      inboxCatalog == null ||
          language == null ||
          NotificationReadScope.maybeOf(context) == null
      ? null
      : NotificationBell(
          label: inboxCatalog.ui(language, UiKey.notificationsTitle),
          language: language,
        );
  final leadingActions = <Widget>[?back, ?bell];
  final trailingActions = [
    ...actions.where((action) => action is! LanguageMenu),
    ...actions.whereType<LanguageMenu>(),
  ];
  const visualShift = (HelpyDesign.touch - HelpyDesign.icon) * 0.30;
  Widget controls(List<Widget> items, {required bool atEnd}) => SizedBox(
    height: HelpyDesign.toolbar,
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var i = 0; i < items.length; i++)
          SizedBox.square(
            dimension: HelpyDesign.touch,
            child: IconButtonTheme(
              // Only align the glyph; the touch surfaces remain adjacent 48dp squares.
              data: IconButtonThemeData(
                style:
                    (IconButtonTheme.of(context).style ?? const ButtonStyle())
                        .copyWith(
                          padding: const WidgetStatePropertyAll(
                            EdgeInsets.zero,
                          ),
                          alignment: Alignment(
                            (atEnd ? items.length - 1 - i : -i) *
                                visualShift /
                                ((HelpyDesign.touch - HelpyDesign.icon) / 2),
                            0,
                          ),
                        ),
              ),
              child: items[i],
            ),
          ),
      ],
    ),
  );
  final start = controls(leadingActions, atEnd: false);
  final trailing = controls(trailingActions, atEnd: true);
  final reserve =
      math.max(leadingActions.length, trailingActions.length) *
      HelpyDesign.touch;
  final padding = MediaQuery.paddingOf(context);
  final usableWidth = math.max(0.0, width - padding.left - padding.right);
  const titleInsets = 8.0;
  final available = math.max(0.0, usableWidth - reserve * 2 - titleInsets);
  final scaler = MediaQuery.textScalerOf(context);
  final locale = Localizations.maybeLocaleOf(context);
  final bold = MediaQuery.boldTextOf(context);
  const heightBehavior = TextHeightBehavior();
  TextStyle resolved(TextStyle style) => style.copyWith(
    inherit: false,
    fontWeight: bold ? FontWeight.bold : style.fontWeight,
  );
  final titleStyle = resolved(HelpyDesign.heading);
  final subtitleStyle = resolved(HelpyDesign.caption);
  double measure(String text, TextStyle style, double width) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: Directionality.of(context),
      textScaler: scaler,
      locale: locale,
      textWidthBasis: TextWidthBasis.parent,
      textHeightBehavior: heightBehavior,
      textAlign: TextAlign.center,
    )..layout(maxWidth: width);
    final height = painter.height.ceilToDouble() + 1;
    painter.dispose();
    return height;
  }

  double textHeight(double width) => title == null
      ? 0.0
      : measure(title, titleStyle, width) +
            (subtitle == null ? 0.0 : measure(subtitle, subtitleStyle, width)) +
            16;
  final stacked =
      title != null &&
      reserve > 0 &&
      (available < 56 ||
          (available < scaler.scale(120) &&
              textHeight(math.max(1.0, available)) > HelpyDesign.toolbar));
  final titleWidth = math.max(
    1.0,
    stacked ? usableWidth - titleInsets : available,
  );
  final titleHeight = textHeight(titleWidth);
  final height = stacked
      ? HelpyDesign.toolbar + titleHeight
      : math.max(HelpyDesign.toolbar, titleHeight);
  final titleWidget = title == null
      ? const SizedBox.shrink()
      : Padding(
          padding: const EdgeInsets.symmetric(horizontal: titleInsets / 2),
          child: Semantics(
            container: true,
            header: true,
            namesRoute: true,
            child: DefaultTextStyle(
              style: titleStyle,
              softWrap: true,
              overflow: TextOverflow.clip,
              textWidthBasis: TextWidthBasis.parent,
              textHeightBehavior: heightBehavior,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    title,
                    style: titleStyle,
                    textAlign: TextAlign.center,
                    softWrap: true,
                    locale: locale,
                    textScaler: scaler,
                    textWidthBasis: TextWidthBasis.parent,
                    textHeightBehavior: heightBehavior,
                  ),
                  if (subtitle != null)
                    Text(
                      subtitle,
                      style: subtitleStyle,
                      textAlign: TextAlign.center,
                      softWrap: true,
                      locale: locale,
                      textScaler: scaler,
                      textWidthBasis: TextWidthBasis.parent,
                      textHeightBehavior: heightBehavior,
                    ),
                ],
              ),
            ),
          ),
        );
  final content = stacked
      ? Column(
          children: [
            SizedBox(
              height: HelpyDesign.toolbar,
              child: Row(children: [start, const Spacer(), trailing]),
            ),
            Expanded(child: Center(child: titleWidget)),
          ],
        )
      : Row(
          children: [
            SizedBox(
              width: reserve,
              child: Align(alignment: Alignment.topLeft, child: start),
            ),
            Expanded(child: Center(child: titleWidget)),
            SizedBox(
              width: reserve,
              child: Align(alignment: Alignment.topRight, child: trailing),
            ),
          ],
        );
  return AppBar(
    automaticallyImplyLeading: false,
    centerTitle: true,
    excludeHeaderSemantics: true,
    toolbarHeight: height,
    titleSpacing: 0,
    backgroundColor: HelpyDesign.background,
    foregroundColor: HelpyDesign.accent,
    surfaceTintColor: Colors.transparent,
    shadowColor: Colors.transparent,
    elevation: 0,
    scrolledUnderElevation: 0,
    title: SizedBox(width: double.infinity, height: height, child: content),
  );
}
