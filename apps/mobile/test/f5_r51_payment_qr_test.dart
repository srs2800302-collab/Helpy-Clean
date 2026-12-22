import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/features/activity/presentation/payment_qr.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final fixture = jsonDecode(
    File('../../packages/contracts/fixtures/payment-qr.json')
        .readAsStringSync(),
  ) as Map<String, dynamic>;
  test('R51 D06 shared PNG fixture decodes fully while malformed data fails without allocation or exceptions', () async {
    expect(await paymentQr(fixture['valid'] as String), isNotNull);
    for (final value in [
      null,
      'data:image/png;base64,!',
      fixture['invalidCrc'] as String,
      (fixture['valid'] as String).substring(0, 60),
      '${fixture['valid']}AAAA',
    ]) {
      expect(await paymentQr(value), isNull);
    }
    final huge = base64Decode((fixture['valid'] as String).substring(22));
    ByteData.sublistView(huge).setUint32(16, 0xffffffff);
    expect(
      await paymentQr('data:image/png;base64,${base64Encode(huge)}'),
      isNull,
    );
  });
}
