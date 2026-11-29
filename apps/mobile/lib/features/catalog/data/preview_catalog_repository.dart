import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../domain/catalog_repository.dart';
import 'catalog_mapper.dart';

// Display-only, memory-only source. It has no transport, session or command port.
final class PreviewCatalogRepository implements CatalogRepository {
  PublicCatalogue? _value;
  int _serial = 0;
  final Map<String, int> _sequences = {};
  void clear(int serial) {
    if (serial <= _serial) throw const FormatException('Stale preview message');
    _serial = serial;
    _value = null;
    _sequences.clear();
  }

  void replace(Object? projection, int serial) {
    if (serial <= _serial) throw const FormatException('Stale preview message');
    final next = mapCatalogue(wire.CatalogProjection.fromJson(projection));
    if (next.sequence < (_sequences[next.key] ?? 0)) {
      throw const FormatException('Stale preview revision');
    }
    _value = next;
    _serial = serial;
    _sequences[next.key] = next.sequence;
  }

  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async =>
      Right(_value);
  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async =>
      const Right([]);
}
