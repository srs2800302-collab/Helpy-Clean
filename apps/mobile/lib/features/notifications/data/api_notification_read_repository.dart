import 'dart:math' as math;

import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;

import '../../../core/api_transport.dart';
import '../../../core/new_operation_id.dart';
import '../../../core/session/domain/session_repository.dart';
import '../domain/notification_read_repository.dart';

final class ApiNotificationReadRepository
    implements NotificationReadRepository {
  const ApiNotificationReadRepository(this.api, this.sessions);
  final ApiTransport api;
  final SessionRepository sessions;

  bool _current(int epoch) =>
      sessions.current != null && sessions.epoch == epoch;

  ReadFailure _failure(TransportFailure value) => switch (value.kind) {
    TransportFailureKind.denied => ReadFailure.denied,
    TransportFailureKind.network ||
    TransportFailureKind.timeout => ReadFailure.network,
    TransportFailureKind.invalid => ReadFailure.invalid,
    _ => ReadFailure.unavailable,
  };

  @override
  Future<Either<ReadFailure, NotificationReadSnapshot>> read(
    ReadRequest request,
  ) async {
    final epoch = sessions.epoch;
    if (!_current(epoch)) return const Left(ReadFailure.denied);
    final events = <String, bool>{}, inbox = <String, bool>{};
    var dialogs = <String, UnreadDialog>{};
    var messages = <String, bool>{};
    var unreadCount = 0;
    final length = math.max(request.eventIds.length, request.inboxIds.length);
    // The server admits at most 50 IDs of each kind per query. Even with no
    // selected records we fetch the complete server summary, not a page count.
    for (
      var offset = 0;
      offset < math.max(1, length);
      offset += readBatchLimit
    ) {
      final eventIds = request.eventIds
          .skip(offset)
          .take(readBatchLimit)
          .toList(growable: false);
      final inboxIds = request.inboxIds
          .skip(offset)
          .take(readBatchLimit)
          .toList(growable: false);
      final result = await api.query(
        wire.ReadStateQuery(
          eventIds: eventIds,
          inboxIds: inboxIds,
          chatId: request.chatId,
        ),
      );
      if (!_current(epoch)) return const Left(ReadFailure.denied);
      final value = result.getRight().toNullable();
      if (value == null) return Left(_failure(result.getLeft().toNullable()!));
      if (value is! wire.ReadStateQueryView ||
          value.unreadCount < 0 ||
          value.dialogs.any(
            (item) =>
                item.chatId.isEmpty ||
                item.unreadCount <= 0 ||
                item.firstUnreadMessageId.isEmpty,
          )) {
        return const Left(ReadFailure.invalid);
      }
      dialogs = {
        for (final item in value.dialogs)
          item.chatId: (
            count: item.unreadCount,
            firstMessageId: item.firstUnreadMessageId,
          ),
      };
      messages = {for (final item in value.chatMessages) item.id: item.read};
      if (dialogs.length != value.dialogs.length ||
          messages.length != value.chatMessages.length ||
          (request.chatId == null && messages.isNotEmpty) ||
          value.events.any((item) => !eventIds.contains(item.id)) ||
          value.inboxMessages.any((item) => !inboxIds.contains(item.id)) ||
          value.events.map((item) => item.id).toSet().length !=
              value.events.length ||
          value.inboxMessages.map((item) => item.id).toSet().length !=
              value.inboxMessages.length) {
        return const Left(ReadFailure.invalid);
      }
      unreadCount = value.unreadCount;
      events.addEntries(
        value.events.map((item) => MapEntry(item.id, item.read)),
      );
      inbox.addEntries(
        value.inboxMessages.map((item) => MapEntry(item.id, item.read)),
      );
    }
    return Right(
      NotificationReadSnapshot(
        unreadCount: unreadCount,
        dialogs: dialogs,
        chatMessages: messages,
        events: events,
        inboxMessages: inbox,
      ),
    );
  }

  Future<Either<ReadFailure, Unit>> _mark(wire.ApiCommand command) async {
    final epoch = sessions.epoch;
    if (!_current(epoch)) return const Left(ReadFailure.denied);
    final result = await api.command(
      wire.CommandEnvelope(operationId: newOperationId(), command: command),
    );
    if (!_current(epoch)) return const Left(ReadFailure.denied);
    // The read proof is idempotent even if the previous response was lost.
    // Reconcile through read_state; never optimistically decrement a counter.
    return result.mapLeft(_failure).map((_) => unit);
  }

  @override
  Future<Either<ReadFailure, Unit>> markChat(
    String chatId,
    List<String> messageIds,
  ) => _mark(wire.MarkChatReadCommand(chatId: chatId, messageIds: messageIds));

  @override
  Future<Either<ReadFailure, Unit>> markInbox({
    required List<String> eventIds,
    required List<String> inboxIds,
  }) =>
      _mark(wire.MarkInboxReadCommand(eventIds: eventIds, inboxIds: inboxIds));
}
