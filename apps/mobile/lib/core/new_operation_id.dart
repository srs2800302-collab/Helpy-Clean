import 'dart:convert';
import 'dart:math';

String newOperationId() {
  final random = Random.secure();
  return base64Url
      .encode(List.generate(32, (_) => random.nextInt(256)))
      .replaceAll('=', '');
}
