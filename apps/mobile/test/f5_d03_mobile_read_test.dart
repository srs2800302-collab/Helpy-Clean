import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/anchored_scroll_controller.dart';
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/core/design/helpy_app_bar.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_menu.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/route_polling.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/sync/presentation/addressed_refresh_cubit.dart';

import 'p01_r5_refresh_fixture.dart';
import 'f5_visual_evidence.dart';

import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/features/activity/domain/activity_repository.dart';
import 'package:helpy_mobile/features/activity/domain/inbox_group.dart';
import 'package:helpy_mobile/features/activity/presentation/inbox_read_projection.dart';
import 'package:helpy_mobile/features/messaging/domain/conversation_repository.dart';
import 'package:helpy_mobile/features/messaging/presentation/negotiation_status.dart';
import 'package:helpy_mobile/core/compact_time.dart';
import 'package:helpy_mobile/features/notifications/data/api_notification_read_repository.dart';
import 'package:helpy_mobile/features/notifications/domain/notification_read_repository.dart';
import 'package:helpy_mobile/features/notifications/presentation/notification_read_cubit.dart';
import 'package:helpy_mobile/features/notifications/presentation/notification_read_scope.dart';
import 'package:helpy_mobile/features/notifications/presentation/read_aware_history.dart';
import 'package:material_ui/material_ui.dart';

class _RealHttp extends HttpOverrides {}

class _R66Language implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() => const Right(null);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language value) async =>
      const Right(unit);
}

class _Sessions implements SessionRepository {
  final controller = StreamController<CurrentIdentity?>.broadcast(sync: true);
  @override
  CurrentIdentity? current = const CurrentIdentity(
    'client',
    UserRole.client,
    'Client',
  );
  @override
  int epoch = 0;
  @override
  Stream<CurrentIdentity?> get changes => controller.stream;
  void change(CurrentIdentity? value) {
    current = value;
    epoch++;
    controller.add(value);
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async =>
      current == null ? const Left(SessionFailure.denied) : Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async =>
      Right(current);
  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    change(null);
    return const Right(unit);
  }
}

class _Reads implements NotificationReadRepository {
  NotificationReadSnapshot snapshot = NotificationReadSnapshot(
    unreadCount: 6,
    dialogs: {
      'chat-a': (count: 4, firstMessageId: 'message-15'),
      'chat-b': (count: 1, firstMessageId: 'other'),
    },
    chatMessages: {'message-15': false, 'message-16': false, 'already': true},
    events: {'event': false},
    inboxMessages: {'inbox': false},
  );
  Completer<Either<ReadFailure, NotificationReadSnapshot>>? pending;
  final marked = <List<String>>[];
  final inboxMarked = <List<String>>[];
  bool reject = false, reconcile = false, lostAck = false;
  final reads = <ReadRequest>[];
  final deniedChats = <String>{};
  @override
  Future<Either<ReadFailure, NotificationReadSnapshot>> read(
    ReadRequest request,
  ) async {
    reads.add(request);
    if (deniedChats.contains(request.chatId)) {
      return const Left(ReadFailure.denied);
    }
    return pending == null ? Right(snapshot) : pending!.future;
  }

  @override
  Future<Either<ReadFailure, Unit>> markChat(
    String chatId,
    List<String> messageIds,
  ) async {
    marked.add(messageIds);
    if ((!reject || lostAck) && reconcile) {
      final before = snapshot;
      final ids = messageIds
          .where((id) => before.chatMessages[id] == false)
          .toSet();
      final remaining = before.chatMessages.entries
          .where((entry) => !entry.value && !ids.contains(entry.key))
          .map((entry) => entry.key)
          .toList();
      final dialogs = Map<String, UnreadDialog>.of(before.dialogs)
        ..remove(chatId);
      if (remaining.isNotEmpty) {
        dialogs[chatId] = (
          count: remaining.length,
          firstMessageId: remaining.first,
        );
      }
      snapshot = NotificationReadSnapshot(
        unreadCount: before.unreadCount - ids.length,
        dialogs: dialogs,
        chatMessages: {...before.chatMessages, for (final id in ids) id: true},
        events: before.events,
        inboxMessages: before.inboxMessages,
      );
    }
    return reject || lostAck
        ? const Left(ReadFailure.network)
        : const Right(unit);
  }

  @override
  Future<Either<ReadFailure, Unit>> markInbox({
    required List<String> eventIds,
    required List<String> inboxIds,
  }) async {
    inboxMarked.add([...eventIds, ...inboxIds]);
    return const Right(unit);
  }
}

wire.FoundationCatalog _catalog() => wire.FoundationCatalog.fromJson(
  jsonDecode(
    File('../../packages/contracts/lib/src/catalog.json').readAsStringSync(),
  ),
);

Future<void> _flush() async {
  await Future<void>.delayed(Duration.zero);
}

// Drive both zones while the readers and their subscriptions close.
// Matches the D03 mobile tap test's bounded asynchronous teardown.
Future<void> _closeP01Readers(
  WidgetTester tester,
  NotificationReadCubit? local,
  NotificationReadCubit global,
  _Sessions sessions, {
  AddressedRefreshCubit? cycle,
}) async {
  local?.stop();
  global.stop();
  var closed = false;
  final closing = () async {
    if (local != null) {
      await local.close();
    }
    await global.close();
    if (cycle != null) {
      await cycle.close();
    }
    await sessions.controller.close();
    closed = true;
  }();
  unawaited(closing);
  for (var i = 0; i < 120 && !closed; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 25)),
    );
    await tester.pump(const Duration(milliseconds: 20));
  }
  expect(closed, true, reason: 'P01 notification readers did not close');
  await closing;
  if (local != null) {
    expect(local.isClosed, isTrue);
  }
  expect(global.isClosed, isTrue);
  if (cycle != null) {
    expect(cycle.isClosed, isTrue);
  }
  expect(sessions.controller.isClosed, isTrue);
}

void main() {
  testWidgets(
    'P01 R5 global reader owns resource clock and stops it with admission',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Reads(),
          signals = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(signals, sessions);
      var pulses = 0;
      final stop = cycle.watch((_) => pulses++);
      final global = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
        refreshCycle: cycle,
      );
      try {
        global.start();
        await tester.pump();
        expect(repository.reads.length, 1);
        expect(pulses, 0);
        await tester.pump(const Duration(seconds: 5));
        expect(repository.reads.length, 2);
        expect(pulses, 1);
        global.stop();
        await tester.pump(const Duration(seconds: 15));
        expect(repository.reads.length, 2);
        expect(pulses, 1);
        global.start();
        await tester.pump();
        await tester.pump(const Duration(seconds: 5));
        expect(repository.reads.length, 4);
        expect(pulses, 2);
        expect(signals.calls, isEmpty);
      } finally {
        stop();
        await _closeP01Readers(tester, null, global, sessions, cycle: cycle);
      }
    },
  );

  test('P01 repeated read starts do not repeat an active cycle', () async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      interval: const Duration(hours: 1),
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await _flush();
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await _flush();
      repository.reads.clear();
      for (var i = 0; i < 10; i++) {
        global.start();
        local.start();
      }
      await _flush();
      expect(repository.reads, isEmpty);
      local.refresh();
      await _flush();
      expect(repository.reads.map((request) => request.chatId), ['chat-a']);
      local.stop();
      global.stop();
      repository.reads.clear();
      global.start();
      await _flush();
      local.start();
      await _flush();
      expect(repository.reads.map((request) => request.chatId), [
        null,
        'chat-a',
      ]);
    } finally {
      await local.close();
      await global.close();
      await sessions.controller.close();
    }
  });

  test('P01 unchanged session uses one delegated read cycle', () async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      interval: const Duration(hours: 1),
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await _flush();
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await _flush();
      repository.reads.clear();
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 2,
        dialogs: {},
      );
      // ApiSessionRepository can publish the current identity on revalidation
      // without changing the epoch. This is not a new account or role.
      sessions.controller.add(sessions.current);
      await _flush();
      expect(repository.reads.map((request) => request.chatId), ['chat-a']);
      expect(global.state.snapshot?.unreadCount, 2);
      expect(local.state.snapshot?.unreadCount, 2);
      local.stop();
      repository.reads.clear();
      sessions.controller.add(sessions.current);
      await _flush();
      expect(repository.reads.map((request) => request.chatId), [null]);
    } finally {
      await local.close();
      await global.close();
      await sessions.controller.close();
    }
  });

  test(
    'P01 unchanged session preserves independent slow-reader fallback',
    () async {
      final sessions = _Sessions(), repository = _Reads();
      final global = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
        interval: const Duration(hours: 1),
      );
      final local = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
        summaryReader: global,
      );
      final pending =
          Completer<Either<ReadFailure, NotificationReadSnapshot>>();
      final previous = repository.snapshot;
      try {
        global.start();
        await _flush();
        repository.pending = pending;
        local.select(ReadRequest(chatId: 'chat-a'));
        local.start();
        await _flush();
        repository.pending = null;
        repository.snapshot = NotificationReadSnapshot(
          unreadCount: 2,
          dialogs: {},
        );
        repository.reads.clear();
        sessions.controller.add(sessions.current);
        await _flush();
        expect(repository.reads.map((request) => request.chatId), [null]);
        expect(global.state.snapshot?.unreadCount, 2);
        pending.complete(Right(previous));
        await _flush();
        expect(repository.reads.map((request) => request.chatId), [null]);
        expect(global.state.snapshot?.unreadCount, 2);
      } finally {
        if (!pending.isCompleted) pending.complete(Right(previous));
        await local.close();
        await global.close();
        await sessions.controller.close();
      }
    },
  );

  test(
    'P01 unchanged session refreshes a scope if its owner is inactive',
    () async {
      final sessions = _Sessions(), repository = _Reads();
      final global = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
        interval: const Duration(hours: 1),
      );
      final local = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
        summaryReader: global,
      );
      try {
        local.select(ReadRequest(chatId: 'chat-a'));
        local.start();
        await _flush();
        repository.reads.clear();
        sessions.controller.add(sessions.current);
        await _flush();
        expect(repository.reads.map((request) => request.chatId), ['chat-a']);
        expect(global.state.snapshot, isNull);
        expect(local.state.snapshot?.unreadCount, 6);
      } finally {
        await local.close();
        await global.close();
        await sessions.controller.close();
      }
    },
  );

  test('P01 owner reactivation reconciles a registered scope', () async {
    final sessions = _Sessions(), repository = _Reads();
    var allowed = false;
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => allowed,
      interval: const Duration(hours: 1),
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => allowed,
      summaryReader: global,
    );
    try {
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await _flush();
      expect(repository.reads, isEmpty);
      allowed = true;
      global.start();
      await _flush();
      expect(repository.reads.map((request) => request.chatId), ['chat-a']);
      expect(global.state.snapshot?.unreadCount, 6);
      expect(local.state.snapshot?.unreadCount, 6);
    } finally {
      await local.close();
      await global.close();
      await sessions.controller.close();
    }
  });

  testWidgets('P01 scoped reader supplies the global summary on one cycle', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await tester.pump();
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      repository.reads.clear();
      await tester.pump(const Duration(seconds: 5));
      expect(repository.reads.map((request) => request.chatId), ['chat-a']);
      expect(global.state.snapshot?.unreadCount, 6);
      expect(global.state.snapshot?.chatMessages, isEmpty);
      expect(local.state.snapshot?.chatMessages['message-15'], false);
      local.stop();
      repository.reads.clear();
      await tester.pump(const Duration(seconds: 5));
      expect(repository.reads.map((request) => request.chatId), [null]);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  testWidgets('P01 scoped denial preserves independent summary admission', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await tester.pump();
      repository.deniedChats.add('chat-a');
      repository.reads.clear();
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      expect(repository.reads.map((request) => request.chatId), [
        'chat-a',
        null,
      ]);
      expect(local.state.failure, ReadFailure.denied);
      expect(global.state.failure, isNull);
      expect(global.state.snapshot?.unreadCount, 6);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  testWidgets('P01 late global reply cannot overwrite a newer summary', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      final pending =
          Completer<Either<ReadFailure, NotificationReadSnapshot>>();
      final previous = repository.snapshot;
      repository.pending = pending;
      global.start();
      await tester.pump();
      repository.pending = null;
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 2,
        dialogs: {},
      );
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      expect(global.state.snapshot?.unreadCount, 2);
      pending.complete(Right(previous));
      await tester.pump();
      expect(global.state.snapshot?.unreadCount, 2);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  testWidgets('P01 lost acknowledgement reconciles through the active reader', (
    tester,
  ) async {
    final sessions = _Sessions();
    final repository = _Reads()
      ..reconcile = true
      ..lostAck = true;
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await tester.pump();
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      repository.reads.clear();
      await local.acknowledgeChat('chat-a', ['message-15']);
      await tester.pump();
      expect(repository.reads.map((request) => request.chatId), ['chat-a']);
      expect(global.state.snapshot?.unreadCount, 5);
      expect(repository.marked, [
        ['message-15'],
      ]);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  testWidgets('P01 slow scoped read has an independent global fallback', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await tester.pump();
      final pending =
          Completer<Either<ReadFailure, NotificationReadSnapshot>>();
      final previous = repository.snapshot;
      repository.pending = pending;
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      repository.pending = null;
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 2,
        dialogs: {},
      );
      repository.reads.clear();
      await tester.pump(const Duration(seconds: 5));
      expect(repository.reads.map((request) => request.chatId), [null]);
      expect(global.state.snapshot?.unreadCount, 2);
      pending.complete(Right(previous));
      await tester.pump();
      expect(global.state.snapshot?.unreadCount, 2);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  testWidgets('P01 stopped reader and previous role cannot publish a summary', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _Reads();
    final global = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    final local = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      summaryReader: global,
    );
    try {
      global.start();
      await tester.pump();
      final pending =
          Completer<Either<ReadFailure, NotificationReadSnapshot>>();
      final previous = repository.snapshot;
      repository.pending = pending;
      local.select(ReadRequest(chatId: 'chat-a'));
      local.start();
      await tester.pump();
      repository.pending = null;
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 0,
        dialogs: {},
      );
      global.stop(clear: true);
      local.stop(clear: true);
      sessions.change(
        const CurrentIdentity('client', UserRole.master, 'Master'),
      );
      pending.complete(Right(previous));
      repository.reads.clear();
      await tester.pump(const Duration(seconds: 5));
      expect(repository.reads, isEmpty);
      expect(global.state.snapshot, isNull);
      global.start();
      await tester.pump();
      expect(global.state.snapshot?.unreadCount, 0);
      expect(repository.reads.map((request) => request.chatId), [null]);
    } finally {
      await _closeP01Readers(tester, local, global, sessions);
    }
  });

  test(
    'D03 server counts are exact, separate chats and independent events',
    () {
      final snapshot = _Reads().snapshot;
      final groups = groupInbox(const [
        InboxEntry(
          id: 'e1',
          type: 'chat_message',
          at: 2,
          resourceKind: 'support',
          resourceId: 'chat-a',
        ),
        InboxEntry(
          id: 'e2',
          type: 'chat_message',
          at: 3,
          resourceKind: 'support',
          resourceId: 'chat-b',
        ),
        InboxEntry(id: 'event', type: 'payment_status', at: 1),
        InboxEntry(id: 'inbox', type: 'inbox_message', at: 0),
      ]);
      expect(
        unreadForGroup(groups.firstWhere((g) => g.latest.id == 'e1'), snapshot),
        4,
      );
      expect(
        unreadForGroup(groups.firstWhere((g) => g.latest.id == 'e2'), snapshot),
        1,
      );
      expect(
        unreadForGroup(
          groups.firstWhere((g) => g.latest.id == 'event'),
          snapshot,
        ),
        1,
      );
      expect(
        unreadForGroup(
          groups.firstWhere((g) => g.latest.id == 'inbox'),
          snapshot,
        ),
        1,
      );
      expect(unreadForGroup(groups.first, null), isNull);
    },
  );

  test('D03 only requested incoming unread IDs are acknowledged, counters remain server-owned', () async {
    final sessions = _Sessions(), repository = _Reads();
    var refreshes = 0;
    final cubit = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
      onAcknowledged: () => refreshes++,
    );
    addTearDown(() async {
      await cubit.close();
      await sessions.controller.close();
    });
    cubit.select(ReadRequest(chatId: 'chat-a'));
    cubit.start();
    await _flush();
    expect(cubit.state.snapshot?.unreadCount, 6);
    await cubit.acknowledgeChat('other', ['message-15']);
    expect(repository.marked, isEmpty);
    await cubit.acknowledgeChat('chat-a', [
      'message-15',
      'already',
      'unknown',
      'message-15',
    ]);
    await _flush();
    expect(repository.marked, [
      ['message-15'],
    ]);
    expect(refreshes, 1);
    expect(cubit.state.snapshot?.unreadCount, 6);
    repository.snapshot = NotificationReadSnapshot(
      unreadCount: 5,
      dialogs: {'chat-a': (count: 3, firstMessageId: 'message-16')},
      chatMessages: {'message-15': true, 'message-16': false},
    );
    cubit.refresh();
    await _flush();
    expect(cubit.state.snapshot?.unreadCount, 5);
    expect(
      cubit.state.snapshot?.dialogs['chat-a']?.firstMessageId,
      'message-16',
    );
    cubit.stop();
    await cubit.acknowledgeChat('chat-a', ['message-16']);
    expect(repository.marked, hasLength(1));
  });

  test(
    'D03 delayed reply cannot restore counts for a different identity or role',
    () async {
      final sessions = _Sessions(), repository = _Reads();
      final cubit = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
      );
      addTearDown(() async {
        await cubit.close();
        await sessions.controller.close();
      });
      final pending =
          Completer<Either<ReadFailure, NotificationReadSnapshot>>();
      repository.pending = pending;
      cubit.start();
      sessions.change(
        const CurrentIdentity('client', UserRole.master, 'Master'),
      );
      expect(cubit.state.snapshot, isNull);
      final old = repository.snapshot;
      repository.pending = null;
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 0,
        dialogs: {},
      );
      pending.complete(Right(old));
      await _flush();
      expect(cubit.state.snapshot?.unreadCount, 0);
      sessions.change(null);
      expect(cubit.state.snapshot, isNull);
    },
  );

  test(
    'D03 failure to acknowledge reconciles without an optimistic decrement',
    () async {
      final sessions = _Sessions();
      final repository = _Reads()..reject = true;
      final cubit = NotificationReadCubit(
        repository,
        sessions,
        allowed: () => true,
      );
      addTearDown(() async {
        await cubit.close();
        await sessions.controller.close();
      });
      cubit.select(ReadRequest(chatId: 'chat-a'));
      cubit.start();
      await _flush();
      await cubit.acknowledgeChat('chat-a', ['message-15']);
      await _flush();
      expect(repository.marked, hasLength(1));
      expect(cubit.state.snapshot?.unreadCount, 6);
      await cubit.acknowledgeChat('chat-a', ['message-15']);
      expect(repository.marked, hasLength(1));
    },
  );

  test('D03 standalone Inbox receipts use distinct ID namespaces and explicit taps', () async {
    final sessions = _Sessions(), repository = _Reads();
    final cubit = NotificationReadCubit(
      repository,
      sessions,
      allowed: () => true,
    );
    addTearDown(() async {
      await cubit.close();
      await sessions.controller.close();
    });
    cubit.select(ReadRequest(eventIds: ['event'], inboxIds: ['inbox']));
    cubit.start();
    await _flush();
    expect(repository.inboxMarked, isEmpty);
    await cubit.acknowledgeInbox('event', direct: true);
    expect(repository.inboxMarked, isEmpty);
    await cubit.acknowledgeInbox('event', direct: false);
    await _flush();
    await cubit.acknowledgeInbox('inbox', direct: true);
    await _flush();
    expect(repository.inboxMarked, [
      ['event'],
      ['inbox'],
    ]);
    cubit.filter(true);
    expect(cubit.state.unreadOnly, true);
    expect(cubit.state.snapshot?.unreadCount, 6);
  });

  test('D04 visible short cards, tall card beginning and clipping', () {
    const viewport = Rect.fromLTWH(0, 0, 320, 400);
    expect(
      readableMessageRect(const Rect.fromLTWH(0, 5, 320, 80), viewport),
      true,
    );
    expect(
      readableMessageRect(const Rect.fromLTWH(0, -20, 320, 80), viewport),
      false,
    );
    expect(
      readableMessageRect(const Rect.fromLTWH(0, 360, 320, 80), viewport),
      false,
    );
    expect(
      readableMessageRect(const Rect.fromLTWH(0, 0, 320, 900), viewport),
      true,
    );
    expect(
      readableMessageRect(const Rect.fromLTWH(0, -5, 320, 900), viewport),
      false,
    );
    expect(
      readableMessageRect(const Rect.fromLTWH(-10, 5, 320, 80), viewport),
      false,
    );
  });

  test(
    'D03 typed transport splits exact event IDs into admitted batches',
    () async {
      final sessions = _Sessions();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final api = ApiTransport(
        baseUrl: 'http://127.0.0.1:${server.port}',
        localTest: true,
        client: _RealHttp().createHttpClient(null),
      );
      api.openSession('synthetic');
      addTearDown(() async {
        api.close();
        await server.close(force: true);
        await sessions.controller.close();
      });
      final counts = <int>[];
      server.listen((request) async {
        final body = wire.QueryEnvelope.fromJson(
          jsonDecode(await utf8.decoder.bind(request).join()),
        );
        final query = body.query as wire.ReadStateQuery;
        counts.add(query.eventIds.length);
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'ok': true,
            'value': {
              'type': 'read_state',
              'unreadCount': 55,
              'dialogs': <Object?>[],
              'chatMessages': <Object?>[],
              'events': query.eventIds
                  .map((id) => {'id': id, 'read': false})
                  .toList(),
              'inboxMessages': <Object?>[],
            },
          }),
        );
        await request.response.close();
      });
      final repo = ApiNotificationReadRepository(api, sessions);
      final result = await repo.read(
        ReadRequest(eventIds: List<String>.generate(55, (i) => 'event-$i')),
      );
      expect(counts, [50, 5]);
      expect(result.getRight().toNullable()?.events.length, 55);
      expect(result.getRight().toNullable()?.unreadCount, 55);
    },
  );

  testWidgets(
    'D04 first unread is positioned in a lazy history, not at the last message',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Reads(),
          controller = AnchoredScrollController(pinEmpty: true);
      final session = SessionCubit(sessions);
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final messages = List<ConversationMessage>.generate(
        45,
        (i) => ConversationMessage(
          id: 'message-$i',
          original: 'Message $i',
          photoIds: const [],
          at: i,
          fromHelpy: true,
          mine: false,
        ),
      );
      await tester.pumpWidget(
        MaterialApp(
          navigatorObservers: [featureRouteObserver],
          builder: (context, child) => NotificationReadScope(
            repository: repository,
            sessions: session,
            openInbox: (_) {},
            child: child!,
          ),
          home: Scaffold(
            body: ConversationHistory(
              chatId: 'chat-a',
              messages: messages,
              controller: controller,
              language: wire.Language.en,
              catalog: catalog,
              photoReady: (_) => true,
              itemBuilder: (context, index, readKey) => SizedBox(
                key: readKey,
                height: 100,
                child: Text('Message $index', key: ValueKey('fixture-$index')),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      final history = find.byKey(const ValueKey('conversation-messages'));
      final first = find.byKey(const ValueKey('fixture-15'));
      expect(first, findsOneWidget);
      expect(tester.getRect(history).contains(tester.getCenter(first)), true);
      expect(find.byKey(const ValueKey('fixture-44')), findsNothing);
      expect(repository.marked, isEmpty);
      await tester.tap(find.byKey(const ValueKey('conversation-latest')));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      final last = find.byKey(const ValueKey('fixture-44'));
      final previous = find.byKey(const ValueKey('fixture-43'));
      expect(last, findsOneWidget);
      expect(previous, findsOneWidget);
      final viewport = tester.getRect(history);
      expect(viewport.contains(tester.getCenter(previous)), true);
      expect(tester.getRect(last).bottom, closeTo(viewport.bottom, 2));
      // A jump to the end does not acknowledge skipped earlier messages.
      await tester.pump(const Duration(milliseconds: 250));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      expect(
        find.text(firstUnreadMessageLabel(wire.Language.en)),
        findsOneWidget,
      );
      expect(repository.marked, isEmpty);
      await tester.tap(find.byKey(const ValueKey('conversation-latest')));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      expect(tester.getRect(history).contains(tester.getCenter(first)), true);
      expect(find.byKey(const ValueKey('fixture-44')), findsNothing);
      // A subsequent authoritative server update clears the skipped count.
      repository.snapshot = NotificationReadSnapshot(
        unreadCount: 0,
        dialogs: {},
      );
      await tester.tap(find.byKey(const ValueKey('conversation-latest')));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      expect(find.byKey(const ValueKey('conversation-latest')), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      controller.dispose();
      await session.close();
      await sessions.controller.close();
    },
  );

  for (final length in [1, 3]) {
    testWidgets(
      'R5 short history $length starts at the top with natural bounds',
      (tester) async {
        final sessions = _Sessions();
        final repository = _Reads()
          ..snapshot = NotificationReadSnapshot(unreadCount: 0, dialogs: {});
        final controller = AnchoredScrollController(pinEmpty: true);
        final session = SessionCubit(sessions);
        final messages = List<ConversationMessage>.generate(
          length,
          (i) => ConversationMessage(
            id: 'm$i',
            original: 'Message $i',
            photoIds: const [],
            at: i,
            fromHelpy: true,
            mine: false,
          ),
        );
        await tester.pumpWidget(
          MaterialApp(
            navigatorObservers: [featureRouteObserver],
            builder: (_, child) => NotificationReadScope(
              repository: repository,
              sessions: session,
              openInbox: (_) {},
              child: child!,
            ),
            home: Scaffold(
              body: ConversationHistory(
                chatId: 'chat-a',
                messages: messages,
                controller: controller,
                language: wire.Language.en,
                catalog: _catalog(),
                photoReady: (_) => true,
                itemBuilder: (_, i, readKey) => Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: SizedBox(
                    key: readKey,
                    height: 72,
                    child: Text('Short $i', key: ValueKey('short-$i')),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        final history = find.byKey(const ValueKey('conversation-messages'));
        final first = find.byKey(const ValueKey('short-0'));
        expect(
          tester.getRect(first).top,
          closeTo(tester.getRect(history).top, 1),
        );
        expect(controller.position.minScrollExtent, 0);
        expect(controller.position.maxScrollExtent, 0);
        await tester.drag(history, const Offset(0, 400));
        await tester.pumpAndSettle();
        expect(controller.offset, 0);
        expect(
          tester.getRect(first).top,
          closeTo(tester.getRect(history).top, 1),
        );
        expect(find.byKey(const ValueKey('conversation-latest')), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
        controller.dispose();
        await session.close();
        await sessions.controller.close();
      },
    );
  }

  testWidgets(
    'R5 variable-height history starts at first unread and clamps the actual beginning and end',
    (tester) async {
      final sessions = _Sessions();
      final repository = _Reads()
        ..snapshot = NotificationReadSnapshot(
          unreadCount: 2,
          dialogs: {'chat-a': (count: 2, firstMessageId: 'm32')},
          chatMessages: {'m32': false, 'm59': false},
        );
      final controller = AnchoredScrollController(pinEmpty: true);
      final session = SessionCubit(sessions);
      final messages = List<ConversationMessage>.generate(
        60,
        (i) => ConversationMessage(
          id: 'm$i',
          original: 'Message $i',
          photoIds: const [],
          at: i,
          fromHelpy: true,
          mine: false,
        ),
      );
      await tester.pumpWidget(
        MaterialApp(
          navigatorObservers: [featureRouteObserver],
          builder: (_, child) => NotificationReadScope(
            repository: repository,
            sessions: session,
            openInbox: (_) {},
            child: child!,
          ),
          home: Scaffold(
            body: ConversationHistory(
              chatId: 'chat-a',
              messages: messages,
              controller: controller,
              language: wire.Language.en,
              catalog: _catalog(),
              photoReady: (_) => true,
              itemBuilder: (_, i, readKey) => SizedBox(
                key: readKey,
                height: 60 + (i * 73 % 180).toDouble(),
                child: Text('Variable $i', key: ValueKey('variable-$i')),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      final history = find.byKey(const ValueKey('conversation-messages'));
      final first = find.byKey(const ValueKey('variable-32'));
      expect(first, findsOneWidget);
      expect(
        tester.getRect(first).top,
        closeTo(tester.getRect(history).top, 2),
      );
      expect(controller.position.minScrollExtent, 0);
      expect(find.byKey(const ValueKey('variable-59')), findsNothing);
      await tester.tap(find.byKey(const ValueKey('conversation-latest')));
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      expect(
        tester.getRect(find.byKey(const ValueKey('variable-59'))).bottom,
        closeTo(tester.getRect(history).bottom, 2),
      );
      expect(controller.position.extentAfter, closeTo(0, 1));
      controller.pinEnabled = false;
      controller.jumpTo(controller.position.minScrollExtent);
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      expect(
        tester.getRect(find.byKey(const ValueKey('variable-0'))).top,
        closeTo(tester.getRect(history).top, 2),
      );
      expect(controller.offset, 0);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      controller.dispose();
      await session.close();
      await sessions.controller.close();
    },
  );

  testWidgets(
    'R5 read actual cards after photo decode and visible dwell; never read placeholder',
    (tester) async {
      final sessions = _Sessions();
      final repository = _Reads()
        ..reconcile = true
        ..snapshot = NotificationReadSnapshot(
          unreadCount: 2,
          dialogs: {'chat-a': (count: 2, firstMessageId: 'photo')},
          chatMessages: {'photo': false, 'text': false},
        );
      final controller = AnchoredScrollController(pinEmpty: true);
      final session = SessionCubit(sessions);
      final ready = ValueNotifier(false);
      final recorder = ui.PictureRecorder();
      ui.Canvas(recorder).drawRect(const Rect.fromLTWH(0, 0, 4, 4), ui.Paint());
      final picture = recorder.endRecording();
      final image = picture.toImageSync(4, 4);
      const messages = [
        ConversationMessage(
          id: 'photo',
          original: 'Photo',
          photoIds: ['p'],
          at: 1,
          fromHelpy: true,
          mine: false,
        ),
        ConversationMessage(
          id: 'text',
          original: 'Text',
          photoIds: [],
          at: 2,
          fromHelpy: true,
          mine: false,
        ),
      ];
      await tester.pumpWidget(
        MaterialApp(
          navigatorObservers: [featureRouteObserver],
          builder: (_, child) => NotificationReadScope(
            repository: repository,
            sessions: session,
            openInbox: (_) {},
            child: child!,
          ),
          home: Scaffold(
            body: ValueListenableBuilder<bool>(
              valueListenable: ready,
              builder: (_, loaded, _) => ConversationHistory(
                chatId: 'chat-a',
                messages: messages,
                controller: controller,
                language: wire.Language.en,
                catalog: _catalog(),
                photoReady: (_) => loaded,
                itemBuilder: (_, i, readKey) => Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: SizedBox(
                    key: readKey,
                    height: 140,
                    child: i == 0
                        ? RawImage(image: loaded ? image : null)
                        : const Text('Visible text'),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      await tester.pump(const Duration(milliseconds: 250));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 400)),
      );
      await tester.pump(const Duration(milliseconds: 250));
      await tester.pump();
      expect(repository.marked.expand((ids) => ids).toSet(), {'text'});
      ready.value = true;
      await tester.pumpAndSettle(const Duration(milliseconds: 16));
      await tester.pump(const Duration(milliseconds: 250));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 400)),
      );
      await tester.pump(const Duration(milliseconds: 250));
      await tester.pump();
      expect(repository.marked.expand((ids) => ids).toSet(), {'text', 'photo'});
      expect(repository.snapshot.unreadCount, 0);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      image.dispose();
      picture.dispose();
      ready.dispose();
      controller.dispose();
      await session.close();
      await sessions.controller.close();
    },
  );

  for (final language in wire.Language.values) {
    testWidgets(
      'R5 global filter badge uses server count in ${language.name}',
      (tester) async {
        final sessions = _Sessions();
        final session = SessionCubit(sessions);
        final repository = _Reads()
          ..snapshot = NotificationReadSnapshot(unreadCount: 9, dialogs: {});
        late NotificationReadAccess access;
        final selected = ValueNotifier(false);
        await tester.binding.setSurfaceSize(const Size(320, 600));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        await tester.pumpWidget(
          MaterialApp(
            navigatorObservers: [featureRouteObserver],
            builder: (_, child) => NotificationReadScope(
              repository: repository,
              sessions: session,
              openInbox: (_) {},
              child: child!,
            ),
            home: Scaffold(
              body: Builder(
                builder: (context) {
                  access = NotificationReadScope.maybeOf(context)!;
                  return ValueListenableBuilder<bool>(
                    valueListenable: selected,
                    builder: (_, value, _) => Wrap(
                      children: [
                        ChoiceChip(
                          label: const Text('All'),
                          selected: !value,
                          onSelected: (_) => selected.value = false,
                        ),
                        ChoiceChip(
                          label: InboxUnreadLabel(language: language),
                          selected: value,
                          onSelected: (_) => selected.value = true,
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final badge = find.byKey(const ValueKey('inbox-global-unread-count'));
        expect(badge, findsOneWidget);
        expect(
          find.descendant(of: badge, matching: find.text('9')),
          findsOneWidget,
        );
        await tester.tap(find.text(unreadLabel(language)));
        await tester.pumpAndSettle();
        expect(badge, findsOneWidget);
        repository.snapshot = NotificationReadSnapshot(
          unreadCount: 0,
          dialogs: {},
        );
        access.global.refresh();
        await tester.pumpAndSettle();
        expect(badge, findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
        selected.dispose();
        await session.close();
        await sessions.controller.close();
      },
    );

    testWidgets(
      'R66 shared header geometry with and without close ${language.name}',
      (tester) async {
        await prepareVisuals(tester);
        await tester.binding.setSurfaceSize(const Size(320, 650));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final sessions = _Sessions(),
            repository = _Reads(),
            catalog = _catalog();
        final session = SessionCubit(sessions),
            locale = LanguageCubit(_R66Language());
        await locale.select(language);
        var close = true;
        late StateSetter update;
        await tester.pumpWidget(
          BlocProvider.value(
            value: locale,
            child: NotificationReadScope(
              repository: repository,
              sessions: session,
              openInbox: (_) {},
              child: EvidenceApp(
                home: StatefulBuilder(
                  builder: (_, state) {
                    update = state;
                    return HelpyScaffold(
                      appBar: HelpyAppBar(
                        title: catalog.ui(language, wire.UiKey.supportTitle),
                        leading: BackButton(onPressed: () {}),
                        inboxCatalog: catalog,
                        actions: [
                          LanguageMenu(catalog: catalog),
                          if (close)
                            IconButton(
                              onPressed: () {},
                              icon: const Icon(Icons.close),
                            ),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final back = tester.getRect(find.byType(BackButton));
        final bell = tester.getRect(
          find.byKey(const ValueKey('global-notifications')),
        );
        final globe = tester.getRect(
          find.byKey(const ValueKey('language-menu')),
        );
        final closeIcon = tester.getRect(find.byIcon(Icons.close));
        final globeIcon = tester.getRect(find.byIcon(Icons.language));
        expect(back.left, 0);
        expect(globe.right, 320);
        expect(back.overlaps(bell), false);
        expect(globeIcon.left - closeIcon.right, closeTo(16.8, 0.15));
        expect(
          tester.getCenter(find.byIcon(Icons.notifications_none)).dx -
              back.center.dx,
          closeTo(40.8, 0.15),
        );
        await captureVisual(tester, 'header-close-${language.name}');
        update(() => close = false);
        repository.snapshot = NotificationReadSnapshot(
          unreadCount: 12345,
          dialogs: {},
        );
        final access = NotificationReadScope.maybeOf(
          tester.element(find.byType(HelpyScaffold)),
        )!;
        access.global.refresh();
        await tester.pumpAndSettle();
        expect(
          tester.getRect(find.byKey(const ValueKey('language-menu'))),
          globe,
        );
        expect(tester.getRect(find.byType(BackButton)), back);
        await captureVisual(tester, 'header-without-close-${language.name}');
        await tester.pumpWidget(const SizedBox.shrink());
        await session.close();
        await sessions.controller.close();
        await locale.close();
      },
    );

    testWidgets('R5 compact negotiation states ${language.name}', (
      tester,
    ) async {
      final catalog = _catalog();
      await prepareVisuals(tester);
      var now = 100000;
      String t(wire.UiKey key) => catalog.ui(language, key);
      DialogSummary dialog(
        ConversationMode mode, {
        bool protected = false,
        bool expiry = false,
        int? deadline,
        bool canSend = true,
      }) => DialogSummary(
        id: 'chat-a',
        support: mode == ConversationMode.support,
        mode: mode,
        canSend: canSend,
        canPhoto: false,
        canClose: false,
        canTerminate: false,
        deadline: deadline,
        deadlineKind: ConversationDeadlineKind.publication,
        publishedAt: mode == ConversationMode.temporary ? 90000 : null,
        publicationProtected: protected,
        closedByExpiry: expiry,
      );
      Future<void> show(DialogSummary value) => tester.pumpWidget(
        MaterialApp(
          theme: evidenceTheme,
          debugShowCheckedModeBanner: false,
          home: Scaffold(
            body: Column(
              children: [
                const SizedBox(height: 64),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: NegotiationStatus(
                    dialog: value,
                    catalog: catalog,
                    language: language,
                    now: () => now,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
      await show(dialog(ConversationMode.temporary, deadline: now + 61));
      expect(
        find.text('${t(wire.UiKey.published)} ${compactTime(90000)}'),
        findsOneWidget,
      );
      expect(find.text('0:01:01'), findsOneWidget);
      now += 1;
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('0:01:00'), findsOneWidget);
      await show(
        dialog(ConversationMode.temporary, protected: true, deadline: now - 1),
      );
      expect(find.text(t(wire.UiKey.negotiationsContinue)), findsOneWidget);
      expect(find.text(t(wire.UiKey.chatClosedByExpiry)), findsNothing);
      await show(
        dialog(ConversationMode.temporary, deadline: now - 1, canSend: false),
      );
      expect(find.text(t(wire.UiKey.negotiationTimeExpired)), findsOneWidget);
      await show(dialog(ConversationMode.closed, expiry: true, canSend: false));
      expect(find.text(t(wire.UiKey.chatClosedByExpiry)), findsOneWidget);
      expect(
        tester.getCenter(find.text(t(wire.UiKey.chatClosedByExpiry))).dx,
        tester.getCenter(find.byType(Scaffold)).dx,
      );
      await captureVisual(tester, 'chat-expired-${language.name}');
      await show(dialog(ConversationMode.closed, canSend: false));
      expect(find.text(t(wire.UiKey.closedChat)), findsOneWidget);
      expect(
        tester.getCenter(find.text(t(wire.UiKey.closedChat))).dx,
        tester.getCenter(find.byType(Scaffold)).dx,
      );
      await captureVisual(tester, 'chat-closed-${language.name}');
      for (final mode in [ConversationMode.working, ConversationMode.support]) {
        await show(dialog(mode));
        expect(
          find.descendant(
            of: find.byType(NegotiationStatus),
            matching: find.byType(Text),
          ),
          findsNothing,
        );
      }
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }
}
