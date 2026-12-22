import 'package:fpdart/fpdart.dart';

enum ReadFailure { denied, network, invalid, unavailable }

const readBatchLimit = 50;

typedef UnreadDialog = ({int count, String firstMessageId});

final class ReadRequest {
  ReadRequest({
    Iterable<String> eventIds = const [],
    Iterable<String> inboxIds = const [],
    this.chatId,
  }) : eventIds = List<String>.unmodifiable(eventIds.toSet().toList()..sort()),
       inboxIds = List<String>.unmodifiable(inboxIds.toSet().toList()..sort());

  final List<String> eventIds, inboxIds;
  final String? chatId;

  bool sameAs(ReadRequest other) =>
      chatId == other.chatId &&
      _sameList(eventIds, other.eventIds) &&
      _sameList(inboxIds, other.inboxIds);
}

bool _sameList<T>(List<T> a, List<T> b) =>
    a.length == b.length &&
    a.asMap().entries.every((entry) => b[entry.key] == entry.value);

bool _sameMap<K, V>(Map<K, V> a, Map<K, V> b) =>
    a.length == b.length &&
    a.entries.every(
      (entry) => b.containsKey(entry.key) && b[entry.key] == entry.value,
    );

final class NotificationReadSnapshot {
  NotificationReadSnapshot({
    required this.unreadCount,
    required Map<String, UnreadDialog> dialogs,
    Map<String, bool> chatMessages = const {},
    Map<String, bool> events = const {},
    Map<String, bool> inboxMessages = const {},
  }) : dialogs = Map<String, UnreadDialog>.unmodifiable(dialogs),
       chatMessages = Map<String, bool>.unmodifiable(chatMessages),
       events = Map<String, bool>.unmodifiable(events),
       inboxMessages = Map<String, bool>.unmodifiable(inboxMessages);

  final int unreadCount;
  final Map<String, UnreadDialog> dialogs;
  final Map<String, bool> chatMessages, events, inboxMessages;

  bool sameAs(NotificationReadSnapshot other) =>
      unreadCount == other.unreadCount &&
      _sameMap(dialogs, other.dialogs) &&
      _sameMap(chatMessages, other.chatMessages) &&
      _sameMap(events, other.events) &&
      _sameMap(inboxMessages, other.inboxMessages);
}

abstract interface class NotificationReadRepository {
  Future<Either<ReadFailure, NotificationReadSnapshot>> read(
    ReadRequest request,
  );
  Future<Either<ReadFailure, Unit>> markChat(
    String chatId,
    List<String> messageIds,
  );
  Future<Either<ReadFailure, Unit>> markInbox({
    required List<String> eventIds,
    required List<String> inboxIds,
  });
}
