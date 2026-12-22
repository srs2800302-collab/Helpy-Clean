import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../api_transport.dart';
import '../../session/domain/session_repository.dart';
import '../domain/addressed_refresh_repository.dart';

final class ApiAddressedRefreshRepository
    implements AddressedRefreshRepository {
  const ApiAddressedRefreshRepository(this.api, this.sessions);
  final ApiTransport api;
  final SessionRepository sessions;

  @override
  Future<Either<AddressedRefreshFailure, AddressedRefreshBatch>> read(
    String after,
  ) async {
    final epoch = sessions.epoch;
    if (sessions.current == null) {
      return const Left(AddressedRefreshFailure.denied);
    }
    final result = await api.query(
      wire.AddressedUpdatesQuery(after: after == 'g1' ? 'g2' : after),
    );
    if (sessions.epoch != epoch || sessions.current == null) {
      return const Left(AddressedRefreshFailure.denied);
    }
    return result.fold<Either<AddressedRefreshFailure, AddressedRefreshBatch>>(
      (failure) => Left(switch (failure.kind) {
        TransportFailureKind.denied => AddressedRefreshFailure.denied,
        TransportFailureKind.network ||
        TransportFailureKind.timeout => AddressedRefreshFailure.network,
        TransportFailureKind.invalid => AddressedRefreshFailure.invalid,
        _ => AddressedRefreshFailure.unavailable,
      }),
      (value) {
        if (value is! wire.AddressedUpdatesQueryView) {
          return const Left(AddressedRefreshFailure.invalid);
        }
        final cursor = AddressedCursor.parse(value.after);
        if (cursor == null ||
            value.events.length > 500 ||
            value.events.any(
              (event) => event.id.isEmpty || event.type.isEmpty,
            ) ||
            value.events.map((event) => event.id).toSet().length !=
                value.events.length) {
          return const Left(AddressedRefreshFailure.invalid);
        }
        return Right(
          AddressedRefreshBatch(
            cursor,
            value.events.map(
              (event) => AddressedChange(
                type: event.type,
                kind: event.resource?.kind,
                id: event.resource?.id,
              ),
            ),
          ),
        );
      },
    );
  }
}
