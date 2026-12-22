import 'dart:convert';

import 'activity_repository.dart';

/// A presentation projection over loaded, authorized Inbox events.
/// Never combines different chats or non-message business events.
final class InboxGroup {
  InboxGroup._(this.key, List<InboxEntry> entries)
    : entries = List<InboxEntry>.unmodifiable(entries);

  final String key;
  final List<InboxEntry> entries;
  InboxEntry get latest => entries.first;

  (String, String)? get target {
    final event = latest;
    final resource = event.resourceId;
    if (resource == null ||
        resource.isEmpty ||
        !['job', 'support', 'repayment'].contains(event.resourceKind)) {
      return null;
    }
    final chat = event.chatId;
    if (event.resourceKind == 'support' && chat != null && chat != resource) {
      return null;
    }
    return chat != null && chat.isNotEmpty
        ? ('chat', chat)
        : (event.resourceKind!, resource);
  }
}

String _groupKey(InboxEntry entry) {
  if (entry.type != 'chat_message') return entry.key;
  final resource = entry.resourceId;
  if (resource == null || resource.isEmpty) return entry.key;
  final chat = entry.chatId;
  if (entry.resourceKind == 'support' && (chat == null || chat == resource)) {
    return 'chat:${jsonEncode(['support', resource])}';
  }
  if (entry.resourceKind == 'job' && chat != null && chat.isNotEmpty) {
    return 'chat:${jsonEncode(['job', resource, chat])}';
  }
  // An absent or contradictory conversation reference is not an identity.
  return entry.key;
}

List<InboxGroup> groupInbox(Iterable<InboxEntry> entries) {
  final ordered = entries.toList()..sort((a, b) => a.compareChronological(b));
  final seen = <String>{};
  final groups = <String, List<InboxEntry>>{};
  for (final entry in ordered) {
    if (seen.add(entry.key)) {
      (groups[_groupKey(entry)] ??= []).add(entry);
    }
  }
  return List<InboxGroup>.unmodifiable([
    for (final group in groups.entries) InboxGroup._(group.key, group.value),
  ]);
}
