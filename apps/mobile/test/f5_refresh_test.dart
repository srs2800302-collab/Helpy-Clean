import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/anchored_scroll_controller.dart';
import 'package:helpy_mobile/core/data_refresh.dart';
import 'package:helpy_mobile/core/photo_thumbnail.dart';
import 'package:material_ui/material_ui.dart';

import 'f5_stand_fixture.dart';

void main() {
  testWidgets('F5 scroll correction invalidates the current viewport layout', (
    tester,
  ) async {
    final scroll = AnchoredScrollController(pinEmpty: true);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListView(
            controller: scroll,
            children: const [SizedBox(height: 2000)],
          ),
        ),
      ),
    );
    final position = scroll.position;
    scroll.jumpTo(position.maxScrollExtent);
    await tester.pumpAndSettle();
    final end = position.maxScrollExtent + 100;
    final accepted = position.applyContentDimensions(
      position.minScrollExtent,
      end,
    );
    final actual = position.pixels;
    await tester.pumpWidget(const SizedBox.shrink());
    scroll.dispose();
    expect(actual, closeTo(end, 0.1));
    expect(
      accepted,
      isFalse,
      reason: 'Corrected pixels require another viewport layout',
    );
  });

  testWidgets('F5 scroll appended lazy child is visible without a gesture', (
    tester,
  ) async {
    final scroll = AnchoredScrollController(pinEmpty: true);
    final heights = <double>[100, 100, 100, 100];
    late StateSetter update;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, setState) {
              update = setState;
              return Align(
                alignment: Alignment.topCenter,
                child: SizedBox(
                  height: 200,
                  child: ListView.builder(
                    key: const ValueKey('scroll-viewport'),
                    controller: scroll,
                    itemCount: heights.length,
                    itemBuilder: (_, index) => SizedBox(
                      key: ValueKey('scroll-row-$index'),
                      height: heights[index],
                      child: Text('Row $index'),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
    scroll.jumpTo(scroll.position.maxScrollExtent);
    await tester.pumpAndSettle();
    update(() => heights.add(80));
    await tester.pump();
    final last = find.byKey(const ValueKey('scroll-row-4'));
    expect(last, findsOneWidget);
    final viewport = tester.getRect(
      find.byKey(const ValueKey('scroll-viewport')),
    );
    expect(
      tester.getRect(last).bottom,
      lessThanOrEqualTo(viewport.bottom + 0.5),
    );
    expect(tester.getRect(last).top, greaterThanOrEqualTo(viewport.top - 0.5));
    expect(scroll.position.extentAfter, closeTo(0, 0.5));
    await tester.pumpWidget(const SizedBox.shrink());
    scroll.dispose();
  });

  testWidgets(
    'R79 RE20 an evicted mounted thumbnail offers a bounded explicit reload instead of an endless spinner',
    (tester) async {
      final image = syntheticImage();
      var bytes = image, loading = false, loads = 0;
      late StateSetter update;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) {
                update = setState;
                return PhotoThumbnail(
                  bytes: bytes.isEmpty ? null : bytes,
                  loading: loading,
                  load: () => loads++,
                  open: () {},
                  label: 'Photo',
                  retryLabel: 'Reload',
                );
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(loads, 0);
      update(() => bytes = image.sublist(0, 0));
      await tester.pumpAndSettle();
      expect(find.byType(CircularProgressIndicator), findsNothing);
      await tester.tap(find.byTooltip('Reload'));
      expect(loads, 1);
      update(() => loading = true);
      await tester.pump();
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      update(() {
        bytes = image;
        loading = false;
      });
      await tester.pumpAndSettle();
      expect(find.byType(Image), findsOneWidget);
      expect(loads, 1);
    },
  );
  for (final empty in [true, false]) {
    testWidgets(
      'UX-05 / R79 RE03 edge refresh without hold on ${empty ? 'empty' : 'short'} content does not repeat an active read',
      (tester) async {
        var reads = 0;
        var pending = Completer<void>();
        final busy = ValueNotifier(false);
        addTearDown(busy.dispose);
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: DataRefresh(
                onRefresh: () async {
                  reads++;
                  busy.value = true;
                  try {
                    await pending.future;
                  } finally {
                    busy.value = false;
                  }
                },
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    ValueListenableBuilder<bool>(
                      valueListenable: busy,
                      builder: (_, active, _) => DataProgress(
                        loading: false,
                        busy: active,
                        key: const ValueKey('secondary-progress'),
                      ),
                    ),
                    if (!empty) const Text('Confirmed data'),
                  ],
                ),
              ),
            ),
          ),
        );
        final shortPull = await tester.startGesture(const Offset(100, 100));
        await shortPull.moveBy(const Offset(0, 30));
        await shortPull.up();
        await tester.pumpAndSettle();
        expect(reads, 0);

        // Reach the normal threshold and release without any hold.
        final gesture = await tester.startGesture(const Offset(100, 100));
        await gesture.moveBy(const Offset(0, 180));
        await tester.pump();
        await gesture.moveBy(const Offset(0, 180));
        await tester.pump();
        expect(find.byType(RefreshProgressIndicator), findsOneWidget);
        expect(reads, 0);
        await gesture.up();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
        expect(reads, 1);
        expect(find.byType(LinearProgressIndicator), findsNothing);
        expect(
          find.descendant(
            of: find.byKey(const ValueKey('secondary-progress')),
            matching: find.byType(CircularProgressIndicator),
          ),
          findsNothing,
        );
        expect(
          tester
              .widget<RefreshProgressIndicator>(
                find.byType(RefreshProgressIndicator),
              )
              .value,
          isNull,
        );
        await tester.drag(find.byType(ListView), const Offset(0, 360));
        await tester.pump(const Duration(milliseconds: 300));
        expect(reads, 1);
        pending.complete();
        await tester.pumpAndSettle();
        expect(find.byType(RefreshProgressIndicator), findsNothing);
        if (!empty) expect(find.text('Confirmed data'), findsOneWidget);

        pending = Completer<void>();
        final next = await tester.startGesture(const Offset(100, 100));
        await next.moveBy(const Offset(0, 180));
        await tester.pump();
        await next.moveBy(const Offset(0, 180));
        await tester.pump();
        await next.up();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
        expect(reads, 2);
        pending.complete();
        await tester.pumpAndSettle();
      },
    );
  }

  testWidgets('UX-05 ordinary scrolling does not refresh long content', (
    tester,
  ) async {
    var reads = 0;
    final scroll = ScrollController();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: DataRefresh(
            onRefresh: () async {
              reads++;
            },
            child: ListView.builder(
              controller: scroll,
              physics: const AlwaysScrollableScrollPhysics(),
              itemExtent: 100,
              itemCount: 30,
              itemBuilder: (_, index) => Text('Item $index'),
            ),
          ),
        ),
      ),
    );
    scroll.jumpTo(1000);
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView), const Offset(0, 100));
    await tester.pumpAndSettle();
    expect(scroll.offset, greaterThan(0));
    expect(reads, 0);
    scroll.jumpTo(0);
    await tester.pumpAndSettle();
    final pull = await tester.startGesture(const Offset(100, 100));
    await pull.moveBy(const Offset(0, 180));
    await tester.pump();
    await pull.moveBy(const Offset(0, 180));
    await tester.pump();
    await pull.up();
    await tester.pumpAndSettle();
    expect(reads, 1);
    await tester.pumpWidget(const SizedBox.shrink());
    scroll.dispose();
  });

  testWidgets(
    'UX-05 refresh after a reported read failure preserves confirmed data',
    (tester) async {
      var reads = 0;
      var failed = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, update) => DataRefresh(
                onRefresh: () async => update(() {
                  reads++;
                  failed = reads == 1;
                }),
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    const Text('Confirmed data'),
                    if (failed) const Text('Read failed'),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
      for (var attempt = 1; attempt <= 2; attempt++) {
        final pull = await tester.startGesture(const Offset(100, 100));
        await pull.moveBy(const Offset(0, 180));
        await tester.pump();
        await pull.moveBy(const Offset(0, 180));
        await tester.pump();
        await pull.up();
        await tester.pumpAndSettle();
        expect(reads, attempt);
        expect(find.text('Confirmed data'), findsOneWidget);
        expect(
          find.text('Read failed'),
          attempt == 1 ? findsOneWidget : findsNothing,
        );
        expect(find.byType(RefreshProgressIndicator), findsNothing);
      }
    },
  );

  testWidgets(
    'R79 RE15/20 the initially unscrollable history stays at its end on viewport shrink, but old reading position is retained',
    (tester) async {
      final scroll = AnchoredScrollController(pinEmpty: true);
      var height = 600.0;
      late StateSetter resize;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) {
                resize = setState;
                return Align(
                  alignment: Alignment.topCenter,
                  child: SizedBox(
                    height: height,
                    child: ListView(
                      controller: scroll,
                      children: const [
                        SizedBox(height: 400, child: Text('History')),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      );
      expect(scroll.position.maxScrollExtent, 0);
      resize(() => height = 200);
      await tester.pumpAndSettle();
      expect(scroll.position.extentAfter, 0);
      scroll.jumpTo(80);
      resize(() => height = 120);
      await tester.pumpAndSettle();
      expect(scroll.offset, 80);
      await tester.pumpWidget(const SizedBox.shrink());
      scroll.dispose();
    },
  );
}
