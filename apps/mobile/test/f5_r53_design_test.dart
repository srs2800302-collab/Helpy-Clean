import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/design/helpy_app_bar.dart';
import 'package:helpy_mobile/core/design/helpy_theme.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  test('D10 explicit palette, geometry, typography and state tokens', () {
    final theme = HelpyDesign.theme();
    final colors = theme.colorScheme;
    expect(theme.scaffoldBackgroundColor, const Color(0xFFF1F0E9));
    expect(theme.cardTheme.color, const Color(0xFFEFF5F1));
    expect(colors.primaryContainer, const Color(0xFFDAE3DB));
    expect(colors.onSurface, const Color(0xFF171D1B));
    expect(colors.onSurfaceVariant, const Color(0xFF3F4946));
    expect(colors.primary, const Color(0xFF066B5B));
    expect(colors.outlineVariant, const Color(0xFFBFC9C4));
    expect(colors.outline, const Color(0xFF6F7976));
    expect(theme.cardTheme.shape, HelpyDesign.cardShape);
    expect(theme.cardTheme.elevation, 0);
    expect(theme.inputDecorationTheme.border, HelpyDesign.fieldBorder);
    expect(theme.inputDecorationTheme.fillColor, HelpyDesign.panel);
    expect(theme.dialogTheme.shape, HelpyDesign.cardShape);
    expect(theme.textTheme.titleLarge?.fontSize, 20);
    expect(theme.textTheme.titleMedium?.fontSize, 16);
    expect(theme.textTheme.bodyMedium?.fontSize, 14);
    expect(theme.textTheme.labelLarge?.fontSize, 14);
    expect(theme.textTheme.bodySmall?.fontSize, 12);
    expect(theme.textTheme.bodyMedium?.fontFamily, 'HelpySans');
    expect(
      theme.textTheme.bodyMedium?.fontFamilyFallback,
      contains('HelpyThai'),
    );
    for (final style in [
      theme.filledButtonTheme.style!,
      theme.outlinedButtonTheme.style!,
    ]) {
      expect(
        style.minimumSize?.resolve(const <WidgetState>{}),
        const Size(48, 48),
      );
      expect(style.shape?.resolve(const <WidgetState>{}), HelpyDesign.shape);
      expect(
        style.backgroundColor?.resolve(const <WidgetState>{}),
        HelpyDesign.panel,
      );
      expect(
        style.side?.resolve(const <WidgetState>{}),
        const BorderSide(color: HelpyDesign.controlBorder),
      );
      expect(
        style.foregroundColor?.resolve(const <WidgetState>{
          WidgetState.disabled,
        }),
        isNot(HelpyDesign.accent),
      );
    }
  });

  const titles = [
    ('ru', 'Настройки уведомлений', 'Исполнитель'),
    ('en', 'Notification settings', 'Assigned professional'),
    ('th', 'การตั้งค่าการแจ้งเตือน', 'ผู้ให้บริการ'),
  ];
  for (final (language, title, subtitle) in titles) {
    for (final width in [320.0, 400.0, 720.0]) {
      for (final scale in [1.0, 2.0]) {
        testWidgets(
          'D10 center $language/$width/$scale with asymmetric actions',
          (tester) async {
            tester.view.devicePixelRatio = 1;
            tester.view.physicalSize = Size(width, 900);
            addTearDown(tester.view.resetDevicePixelRatio);
            addTearDown(tester.view.resetPhysicalSize);
            var back = 0;
            var action = 0;
            await tester.pumpWidget(
              MaterialApp(
                theme: HelpyDesign.theme(),
                locale: Locale(language),
                supportedLocales: const [
                  Locale('ru'),
                  Locale('en'),
                  Locale('th'),
                ],
                localizationsDelegates: GlobalMaterialLocalizations.delegates,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(context)
                      .copyWith(textScaler: TextScaler.linear(scale)),
                  child: child!,
                ),
                home: Builder(
                  builder: (context) => HelpyScaffold(
                    appBar: HelpyAppBar(
                      title: title,
                      subtitle: subtitle,
                      leading: BackButton(
                        key: const ValueKey('d10-back'),
                        onPressed: () {
                          back++;
                        },
                      ),
                      actions: [
                        IconButton(
                          key: const ValueKey('d10-one'),
                          tooltip: 'one',
                          onPressed: () {
                            action++;
                          },
                          icon: const Icon(Icons.notifications_none),
                        ),
                        IconButton(
                          key: const ValueKey('d10-two'),
                          tooltip: 'two',
                          onPressed: () {
                            action++;
                          },
                          icon: const Icon(Icons.language),
                        ),
                        IconButton(
                          key: const ValueKey('d10-three'),
                          tooltip: 'three',
                          onPressed: () {
                            action++;
                          },
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                    body: const SizedBox.expand(),
                  ),
                ),
              ),
            );
            await tester.pumpAndSettle();
            final heading = tester.getRect(find.text(title));
            final sub = tester.getRect(find.text(subtitle));
            expect(heading.center.dx, closeTo(width / 2, 0.5));
            expect(sub.center.dx, closeTo(width / 2, 0.5));
            expect(heading.overlaps(sub), isFalse);
            for (final key in ['d10-back', 'd10-one', 'd10-two', 'd10-three']) {
              final bounds = tester.getRect(find.byKey(ValueKey(key)));
              expect(bounds.width, greaterThanOrEqualTo(48));
              expect(bounds.height, greaterThanOrEqualTo(48));
              expect(bounds.overlaps(heading) || bounds.overlaps(sub), isFalse);
            }
            await tester.tap(find.byKey(const ValueKey('d10-one')));
            await tester.tap(find.byKey(const ValueKey('d10-back')));
            expect(action, 1);
            expect(back, 1);
            expect(tester.takeException(), isNull);
          },
        );
      }
    }
  }
  testWidgets('D10 actual layout width governs header and retains body', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(800, 900);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(() => tester.binding.setSurfaceSize(null));
    const title = 'Notification settings and account preferences';
    const subtitle = 'Assigned professional';
    const body = SizedBox.expand(key: ValueKey('d10-stable-body'));
    await tester.pumpWidget(
      MaterialApp(
        theme: HelpyDesign.theme(),
        home: HelpyScaffold(
          appBar: HelpyAppBar(
            title: title,
            subtitle: subtitle,
            leading: const BackButton(),
            actions: [
              for (final icon in [Icons.close, Icons.language, Icons.settings])
                IconButton(onPressed: () {}, icon: Icon(icon)),
            ],
          ),
          body: body,
        ),
      ),
    );
    for (final width in [390.0, 320.0, 720.0]) {
      await tester.binding.setSurfaceSize(Size(width, 900));
      await tester.pumpAndSettle();
      final bar = tester.getRect(find.byType(AppBar));
      for (final label in [title, subtitle]) {
        final rect = tester.getRect(find.text(label));
        expect(rect.center.dx, closeTo(width / 2, 0.5));
        expect(rect.top, greaterThanOrEqualTo(bar.top));
        expect(rect.bottom, lessThanOrEqualTo(bar.bottom));
      }
      expect(
        tester.widget(find.byKey(const ValueKey('d10-stable-body'))),
        same(body),
      );
      expect(tester.takeException(), isNull);
    }
  });
  testWidgets('D10 automatic Back keeps normal route semantics', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: HelpyDesign.theme(),
        home: Builder(
          builder: (context) => Scaffold(
            body: FilledButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (context) => const HelpyScaffold(
                    appBar: HelpyAppBar(title: 'Address'),
                  ),
                ),
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    expect(find.text('Address'), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.text('Open'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
