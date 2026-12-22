import 'package:fpdart/fpdart.dart';

// A synchronization cursor proves progress, not authorization to read.
final class AddressedCursor {
  const AddressedCursor(
    this.generation,
    this.sequence, {
    this.anchor,
    this.reset = false,
  });
  final String generation;
  final int sequence;
  final String? anchor;
  final bool reset;

  static final _pattern = RegExp(
    r'^g1\.(initial|[a-f0-9]{32})\.(0|[1-9][0-9]{0,15})$',
  );
  static const _maxSequence = 9007199254740991;
  static final _anchored = RegExp(
    r'^g2(r?)\.(initial|[a-f0-9]{32})\.(0|[1-9][0-9]{0,15})\.([a-f0-9]{64})$',
  );

  static AddressedCursor? parse(String? value) {
    if (value == null) return null;
    final witnessed = _anchored.firstMatch(value);
    if (witnessed != null && witnessed.group(0) == value) {
      final sequence = int.tryParse(witnessed.group(3)!);
      if (sequence == null || sequence > _maxSequence) return null;
      return AddressedCursor(
        witnessed.group(2)!,
        sequence,
        anchor: witnessed.group(4),
        reset: witnessed.group(1) == 'r',
      );
    }
    final match = _pattern.firstMatch(value);
    if (match == null || match.group(0) != value) return null;
    final sequence = int.tryParse(match.group(2)!);
    if (sequence == null || sequence > _maxSequence) return null;
    return AddressedCursor(match.group(1)!, sequence);
  }

  String get wireValue => anchor == null
      ? 'g1.$generation.$sequence'
      : 'g2.$generation.$sequence.$anchor';
}

final class AddressedChange {
  const AddressedChange({required this.type, this.kind, this.id});
  final String type;
  final String? kind, id;
}

final class AddressedRefreshBatch {
  AddressedRefreshBatch(this.cursor, Iterable<AddressedChange> changes)
    : changes = List<AddressedChange>.unmodifiable(changes);
  final AddressedCursor cursor;
  final List<AddressedChange> changes;
}

enum AddressedRefreshFailure { denied, network, invalid, unavailable }

abstract interface class AddressedRefreshRepository {
  Future<Either<AddressedRefreshFailure, AddressedRefreshBatch>> read(
    String after,
  );
}
