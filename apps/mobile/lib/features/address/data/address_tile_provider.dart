import 'dart:async';

import 'package:flutter_map/flutter_map.dart' as map;
import 'package:http/http.dart' as http;
import 'package:http/retry.dart';

/// Retry just the failed GET, never other tiles or an obsolete request.
final class AddressTileProvider extends map.NetworkTileProvider {
  AddressTileProvider({http.Client? client, map.MapCachingProvider? caching})
    : this._(
        RetryClient(
          client ?? http.Client(),
          retries: 2,
          when: (response) =>
              const {408, 500, 502, 503, 504}.contains(response.statusCode),
          whenError: (error, _) =>
              error is http.ClientException &&
              error is! http.RequestAbortedException,
        ),
        caching,
      );

  AddressTileProvider._(this._client, map.MapCachingProvider? caching)
    : super(
        httpClient: _client,
        attemptDecodeOfHttpErrorResponses: false,
        cachingProvider: caching,
      );

  final http.Client _client;

  @override
  Future<void> dispose() async {
    _client.close();
    await super.dispose();
  }
}
