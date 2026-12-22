import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/core/compact_time.dart';

void main() {
  int epoch(DateTime value) => value.millisecondsSinceEpoch ~/ 1000;

  test('UI-18 compact local time: day, month, minute padding and midnight', () {
    expect(compactTime(epoch(DateTime(2026, 12, 6, 7, 5, 59))), '06.12/7:05');
    expect(
      compactTime(epoch(DateTime(2026, 12, 31, 23, 59, 59))),
      '31.12/23:59',
    );
    expect(compactTime(epoch(DateTime(2027, 1, 1))), '01.01/0:00');
    final leapDay = DateTime(2028, 2, 29, 0, 1);
    expect(compactTime(epoch(leapDay.toUtc())), '29.02/0:01');
  });
}
