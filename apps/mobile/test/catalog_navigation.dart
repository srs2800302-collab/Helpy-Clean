import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

Finder navigationItem(String prefix) => find.byWidgetPredicate(
  (widget) =>
      (prefix == 'category-' ? widget is OutlinedButton : widget is ListTile) &&
      widget.key is ValueKey<String> &&
      (widget.key! as ValueKey<String>).value.startsWith(prefix),
);

Future<void> openFirstForm(WidgetTester tester) async {
  for (final prefix in ['category-', 'service-', 'action-']) {
    if (find.byKey(const ValueKey('catalog-form')).evaluate().isNotEmpty) {
      break;
    }
    final items = navigationItem(prefix);
    if (items.evaluate().isEmpty && prefix != 'category-') continue;
    expect(items, findsWidgets);
    await tester.ensureVisible(items.first);
    await tester.tap(items.first);
    await tester.pumpAndSettle();
  }
  expect(find.byKey(const ValueKey('catalog-form')), findsOneWidget);
}

Future<void> returnHome(WidgetTester tester) async {
  for (var count = 0; count < 8; count++) {
    if (find.byType(BackButton).evaluate().isEmpty) break;
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
  }
  expect(find.byType(BackButton), findsNothing);
}

Future<void> selectMaster(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('settings')));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const ValueKey('role-master')));
  await tester.pumpAndSettle();
}
