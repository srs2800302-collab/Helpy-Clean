import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_mobile/features/activity/domain/activity_repository.dart';
import 'package:helpy_mobile/features/activity/domain/inbox_group.dart';

InboxEntry message(String id, int at, String job, String? chat) => InboxEntry(
  id: id,
  type: 'chat_message',
  at: at,
  resourceKind: 'job',
  resourceId: job,
  chatId: chat,
);

void main() {
  test('D03 exact groups, deduplication and business events', () {
    final first = message('first', 10, 'job-a', 'chat-a');
    final second = message('second', 30, 'job-a', 'chat-a');
    final other = message('other', 20, 'job-a', 'chat-b');
    final differentJob = message('different-job', 19, 'job-b', 'chat-a');
    const event = InboxEntry(
      id: 'reminder',
      type: 'negotiation_reminder',
      at: 25,
      resourceKind: 'job',
      resourceId: 'job-a',
      chatId: 'chat-a',
    );
    final groups = groupInbox([
      first,
      other,
      event,
      second,
      first,
      differentJob,
    ]);
    expect(groups.map((group) => group.latest.id), [
      'second',
      'reminder',
      'other',
      'different-job',
    ]);
    expect(groups.first.entries.map((entry) => entry.id), ['second', 'first']);
    expect(groups.first.target, ('chat', 'chat-a'));
    expect(groups.first.key, groupInbox([first]).single.key);
    expect(groups[1].entries.single, event);
    expect(groups[2].target, ('chat', 'chat-b'));
    expect(groups[3].key, isNot(groups.first.key));
  });

  test('D03 support identities and unresolved conversation references', () {
    const support = InboxEntry(
      id: 's1',
      type: 'chat_message',
      at: 10,
      resourceKind: 'support',
      resourceId: 'support-a',
    );
    const supportNew = InboxEntry(
      id: 's2',
      type: 'chat_message',
      at: 11,
      resourceKind: 'support',
      resourceId: 'support-a',
      chatId: 'support-a',
    );
    const supportOther = InboxEntry(
      id: 's3',
      type: 'chat_message',
      at: 12,
      resourceKind: 'support',
      resourceId: 'support-b',
    );
    const conflicting = InboxEntry(
      id: 's4',
      type: 'chat_message',
      at: 13,
      resourceKind: 'support',
      resourceId: 'support-a',
      chatId: 'support-b',
    );
    final groups = groupInbox([
      support,
      supportNew,
      supportOther,
      conflicting,
      message('missing-a', 14, 'job', null),
      message('missing-b', 15, 'job', null),
    ]);
    expect(groups, hasLength(5));
    expect(groups.last.entries.map((entry) => entry.id), ['s2', 's1']);
    expect(groups.last.key, groupInbox([support]).single.key);
    expect(groups.last.target, ('chat', 'support-a'));
    expect(groups.first.entries, hasLength(1));
    expect(
      groups.firstWhere((group) => group.latest.id == 's4').target,
      isNull,
    );
    expect(groupInbox([supportOther]).single.target, ('support', 'support-b'));
  });
}
