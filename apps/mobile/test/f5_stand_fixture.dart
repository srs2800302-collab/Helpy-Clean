import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:helpy_mobile/core/api_transport.dart';

class RealHttp extends HttpOverrides {}

Uint8List syntheticImage() {
  final fixture = jsonDecode(
    File('../../packages/contracts/fixtures/f5-image.json').readAsStringSync(),
  ) as Map<String, Object?>;
  return base64Decode(fixture['base64']! as String);
}

/// The same persistent API-backed stand as the address and Admin tests.
class ControlledStand {
  ControlledStand._(this.directory);
  final Directory directory;
  final errors = StringBuffer();
  Process? _process;
  int port = 0;
  bool translationOutage = false;
  String get origin => 'http://127.0.0.1:$port';
  static Future<ControlledStand> open() async {
    final stand = ControlledStand._(
      await Directory.systemTemp.createTemp('helpy-f5-conversations-'),
    );
    try {
      await stand._start();
      return stand;
    } catch (_) {
      await stand.close();
      rethrow;
    }
  }

  Future<void> _start() async {
    final process = await Process.start(
      'node',
      ['test/f5-mobile-address-server.mjs'],
      workingDirectory: '../backend',
      environment: {
        'NODE_ENV': 'test',
        'HELPY_F5_TEST_ONLY': 'true',
        'HELPY_F5_STORAGE': directory.path,
        'PORT': '$port',
        'HELPY_F5_TRANSLATION_OUTAGE': '$translationOutage',
      },
    );
    _process = process;
    process.stderr.transform(utf8.decoder).listen(errors.write);
    final ready = await process.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .first
        .timeout(const Duration(seconds: 30));
    port = (jsonDecode(ready) as Map<String, Object?>)['port']! as int;
  }

  ApiTransport transport() => ApiTransport(
    baseUrl: origin,
    localTest: true,
    client: RealHttp().createHttpClient(null),
  );
  Future<void> restart({bool translationOutage = false}) async {
    this.translationOutage = translationOutage;
    _process!.kill(ProcessSignal.sigkill);
    await _process!.exitCode.timeout(const Duration(seconds: 10));
    await _start();
  }

  Future<String> token(ApiTransport api, String fixture) async {
    final result = await api.post(
      '/api/v1/test/session',
      {'fixture': fixture},
      (value) {
        if (value is! Map<String, Object?> ||
            value.length != 2 ||
            value['token'] is! String ||
            value['expiresAt'] is! int) {
          throw const FormatException('Invalid fixture session');
        }
        return value['token']! as String;
      },
    );
    return result.getRight().toNullable() ??
        (throw StateError('Fixture session unavailable'));
  }

  Future<void> close() async {
    if (_process != null) {
      _process!.kill();
      await _process!.exitCode.timeout(const Duration(seconds: 10));
    }
    await directory.delete(recursive: true);
  }
}
