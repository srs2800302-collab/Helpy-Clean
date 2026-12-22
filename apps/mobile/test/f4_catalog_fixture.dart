import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:http/http.dart' as http;

/// Native tests load the normal asset. Chrome tests read the identical bytes
/// from the isolated runner because this SDK's test asset channel can stall.
Future<wire.FoundationCatalog> loadF4Catalog(String asset) async {
  const supplied = String.fromEnvironment('HELPY_TEST_CATALOG_URL');
  if (supplied.isEmpty) {
    return wire.FoundationCatalog.fromJson(
      jsonDecode(await rootBundle.loadString(asset)),
    );
  }
  final uri = Uri.parse(supplied);
  if (uri.scheme != 'http' ||
      uri.host != '127.0.0.1' ||
      uri.path != '/catalog.json' ||
      !uri.hasPort) {
    throw const FormatException('Invalid test catalogue endpoint');
  }
  final client = http.Client();
  try {
    final response = await client.get(uri).timeout(const Duration(seconds: 20));
    if (response.statusCode != 200) {
      throw StateError('Test catalogue HTTP ${response.statusCode}');
    }
    return wire.FoundationCatalog.fromJson(
      jsonDecode(utf8.decode(response.bodyBytes)),
    );
  } finally {
    client.close();
  }
}
