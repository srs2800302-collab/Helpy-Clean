import '../../notifications/domain/notification_read_repository.dart';
import '../domain/inbox_group.dart';

/// The group count comes from the entire authorized dialogue, never the number
/// of loaded notification rows. An unresolvable reference remains unknown.
int? unreadForGroup(InboxGroup group, NotificationReadSnapshot? snapshot) {
  if (snapshot == null) return null;
  final event = group.latest;
  if (event.type == 'chat_message') {
    final target = group.target;
    if (target == null || !['chat', 'support'].contains(target.$1)) return null;
    return snapshot.dialogs[target.$2]?.count ?? 0;
  }
  final status = event.type == 'inbox_message'
      ? snapshot.inboxMessages[event.id]
      : snapshot.events[event.id];
  return status == null
      ? null
      : status
      ? 0
      : 1;
}
