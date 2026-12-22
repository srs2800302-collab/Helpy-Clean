import 'dart:convert';

import 'package:flutter/painting.dart' as painting;
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/photo_viewer_dialog.dart';
import 'package:material_ui/material_ui.dart';

const _portrait =
    'iVBORw0KGgoAAAANSUhEUgAAADwAAAB4CAIAAAAhVwZfAAAAlUlEQVR4nO3OQQ3AIAAAMcDKrCEC+fOwx5ElrYLO5+zxN+t24AvpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuiJdka5IV6Qr0hXpinRFuvICokUB77naERwAAAAASUVORK5CYII=';
const _landscape =
    'iVBORw0KGgoAAAANSUhEUgAAAHgAAAA8CAIAAAAiz+n/AAAAoUlEQVR4nO3QQRHAIADAMMDKrCEC+VOx8liioNf5nD343rod8BdGR4yOGB0xOmJ0xOiI0RGjI0ZHjI4YHTE6YnTE6IjREaMjRkeMjhgdMTpidMToiNERoyNGR4yOGB0xOmJ0xOiI0RGjI0ZHjI4YHTE6YnTE6IjREaMjRkeMjhgdMTpidMToiNERoyNGR4yOGB0xOmJ0xOiI0RGjI0ZHjI68dGkBd/iIfWIAAAAASUVORK5CYII=';

void main() {
  for (final landscape in [false, true]) {
    for (final removable in [false, true]) {
      testWidgets('UI-06 fit, controls and rotation $landscape/$removable', (
        tester,
      ) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(420, 840);
        tester.view.padding = const FakeViewPadding(top: 24, bottom: 16);
        addTearDown(tester.view.resetPadding);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        final bytes = base64Decode(landscape ? _landscape : _portrait);
        var removals = 0;
        const pageColor = Color(0xFFF1F0E9);
        const launch = ValueKey('launch-viewer');
        await tester.pumpWidget(
          MaterialApp(
            theme: ThemeData(scaffoldBackgroundColor: pageColor),
            home: Scaffold(
              body: Builder(
                builder: (context) => TextButton(
                  key: launch,
                  onPressed: () => showDialog<void>(
                    context: context,
                    useSafeArea: false,
                    builder: (context) => PhotoViewerDialog(
                      bytes: bytes,
                      unavailable: const Text('Unavailable'),
                      loadFailedLabel: 'Load failed',
                      removeLabel: 'Remove',
                      onRemove: removable
                          ? () {
                              removals++;
                            }
                          : null,
                    ),
                  ),
                  child: const Text('Open'),
                ),
              ),
            ),
          ),
        );
        final context = tester.element(find.byKey(launch));
        await tester.runAsync(() async {
          await precacheImage(MemoryImage(bytes), context);
        });
        await tester.tap(find.byKey(launch));
        await tester.pumpAndSettle();
        final dialog = find.byType(Dialog);
        final background = find.byKey(
          const ValueKey('photo-viewer-background'),
        );
        final photo = find.byKey(const ValueKey('photo-viewer-image'));
        final close = find.byKey(const ValueKey('photo-viewer-close'));
        final remove = find.byKey(const ValueKey('photo-viewer-remove'));
        expect(tester.widget<Dialog>(dialog).backgroundColor, pageColor);
        expect(
          find.descendant(of: dialog, matching: find.byType(AppBar)),
          findsNothing,
        );
        expect(find.byType(InteractiveViewer), findsOneWidget);
        expect(remove, removable ? findsOneWidget : findsNothing);
        void verifyControls(Rect safe) {
          final closeRect = tester.getRect(close);
          expect(closeRect.left, closeTo(safe.left + 8, 0.01));
          expect(closeRect.top, closeTo(safe.top + 8, 0.01));
          if (removable) {
            final removeRect = tester.getRect(remove);
            expect(removeRect.right, closeTo(safe.right - 8, 0.01));
            expect(removeRect.top, closeTo(safe.top + 8, 0.01));
          }
        }

        void verifyFit(Size viewport, Rect safe) {
          final expected = Alignment.center.inscribe(
            painting
                .applyBoxFit(
                  BoxFit.contain,
                  landscape ? const Size(120, 60) : const Size(60, 120),
                  viewport,
                )
                .destination,
            Offset.zero & viewport,
          );
          final actual = tester.getRect(photo);
          expect(tester.getRect(background), Offset.zero & viewport);
          expect(tester.widget<ColoredBox>(background).color, pageColor);
          expect(actual.left, closeTo(expected.left, 0.01));
          expect(actual.top, closeTo(expected.top, 0.01));
          expect(actual.width, closeTo(expected.width, 0.01));
          expect(actual.height, closeTo(expected.height, 0.01));
          verifyControls(safe);
          expect(
            (tester.widget<Image>(photo).image as MemoryImage).bytes,
            same(bytes),
          );
        }

        const portraitSafe = Rect.fromLTRB(0, 24, 420, 824);
        verifyFit(const Size(420, 840), portraitSafe);
        if (!landscape) {
          expect(tester.getRect(photo), const Rect.fromLTWH(0, 0, 420, 840));
        }
        final center = tester.getCenter(photo);
        final first = await tester.startGesture(
          center - const Offset(36, 0),
          pointer: 1,
        );
        final second = await tester.startGesture(
          center + const Offset(36, 0),
          pointer: 2,
        );
        await tester.pump();
        await first.moveBy(const Offset(-65, 0));
        await second.moveBy(const Offset(65, 0));
        await tester.pump();
        await first.up();
        await second.up();
        await tester.pumpAndSettle();
        final controller = tester
            .widget<InteractiveViewer>(find.byType(InteractiveViewer))
            .transformationController!;
        expect(controller.value.getMaxScaleOnAxis(), greaterThan(1));
        verifyControls(portraitSafe);
        tester.view.physicalSize = const Size(820, 420);
        tester.view.padding = const FakeViewPadding(
          left: 32,
          top: 24,
          right: 12,
          bottom: 16,
        );
        await tester.pumpAndSettle();
        expect(dialog, findsOneWidget);
        verifyFit(const Size(820, 420), const Rect.fromLTRB(32, 24, 808, 404));
        if (removable) {
          await tester.tap(remove);
          expect(removals, 1);
        }
        await tester.tap(close);
        await tester.pumpAndSettle();
        expect(dialog, findsNothing);
        expect(find.byKey(launch), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }

  testWidgets('UI-06 no private image or removal control after access loss', (
    tester,
  ) async {
    final bytes = base64Decode(_portrait);
    var denied = false;
    late StateSetter update;
    await tester.pumpWidget(
      MaterialApp(
        home: StatefulBuilder(
          builder: (context, setState) {
            update = setState;
            return PhotoViewerDialog(
              bytes: denied ? null : bytes,
              unavailable: const Text('Access denied'),
              loadFailedLabel: 'Load failed',
              removeLabel: 'Remove',
              onRemove: denied ? null : () {},
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('photo-viewer-image')), findsOneWidget);
    update(() {
      denied = true;
    });
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsNothing);
    expect(find.byKey(const ValueKey('photo-viewer-remove')), findsNothing);
    expect(find.byType(CloseButton), findsOneWidget);
    expect(find.text('Access denied'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
