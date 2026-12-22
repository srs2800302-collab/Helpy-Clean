import 'dart:async';

import 'package:fpdart/fpdart.dart';
import 'package:helpy_mobile/core/sync/domain/addressed_refresh_repository.dart';

final class FakeAddressedRefreshRepository
    implements AddressedRefreshRepository {
  final calls = <String>[];
  Either<AddressedRefreshFailure, AddressedRefreshBatch> next = Right(
    AddressedRefreshBatch(const AddressedCursor('initial', 0), const []),
  );
  Completer<Either<AddressedRefreshFailure, AddressedRefreshBatch>>? pending;

  void page(
    int sequence, {
    String generation = 'initial',
    List<AddressedChange> changes = const [],
  }) {
    next = Right(
      AddressedRefreshBatch(AddressedCursor(generation, sequence), changes),
    );
  }

  @override
  Future<Either<AddressedRefreshFailure, AddressedRefreshBatch>> read(
    String after,
  ) async {
    calls.add(after);
    final active = pending;
    return active == null ? next : await active.future;
  }
}
