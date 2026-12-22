import 'f5_visual_evidence.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/sync/domain/addressed_refresh_repository.dart';
import 'package:helpy_mobile/core/sync/presentation/addressed_refresh_cubit.dart';

import 'p01_r5_refresh_fixture.dart';

import 'package:helpy_mobile/features/activity/domain/activity_repository.dart';
import 'package:helpy_mobile/features/activity/domain/inbox_group.dart';
import 'package:helpy_mobile/features/activity/presentation/activity_cubit.dart';
import 'package:helpy_mobile/features/activity/presentation/activity_page.dart';
import 'package:helpy_mobile/features/activity/presentation/activity_resource_page.dart';
import 'package:helpy_mobile/features/activity/presentation/financial_record_card.dart';
import 'package:material_ui/material_ui.dart';

class _Language implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.en);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

class _Sessions implements SessionRepository {
  final controller = StreamController<CurrentIdentity?>.broadcast(sync: true);
  @override
  CurrentIdentity? current = const CurrentIdentity(
    'master',
    UserRole.master,
    'Synthetic master',
  );
  @override
  int epoch = 0;
  @override
  Stream<CurrentIdentity?> get changes => controller.stream;
  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async =>
      Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async =>
      Right(current);
  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    epoch++;
    current = null;
    controller.add(null);
    return const Right(unit);
  }
}

const _view = ActivitySnapshot(
  financial: [
    FinancialEntry(
      id: 'payout',
      jobId: 'public-order-001',
      kind: 'payout',
      amount: '9007199254740993123456789',
      state: 'needsResolution',
      attempts: [
        (id: 'attempt', amount: '9007199254740993123456789', status: 'unknown'),
      ],
    ),
  ],
  inbox: [
    InboxEntry(id: 'event', type: 'payment_status', at: 100, status: 'success'),
  ],
  eventTypes: ['payment_status'],
  availableChannels: ['test-channel'],
  events: [],
  channels: [],
  sound: false,
  debt: (amount: '300', threshold: '2000', cashAvailable: true),
);

class _Repository implements ActivityRepository {
  Completer<Either<ActivityFailure, ActivitySnapshot>>? loading;
  int requests = 0, saves = 0, loadCalls = 0, retryCalls = 0;
  ActivityFailure? readFailure;
  ActivitySnapshot snapshot = _view;
  @override
  Future<Either<ActivityFailure, ActivitySnapshot>> load({
    String? financialCursor,
    String? inboxCursor,
    ActivitySection? section,
    bool unreadOnly = false,
  }) async {
    loadCalls++;
    if (loading != null) return loading!.future;
    if (readFailure case final failure?) return Left(failure);
    return Right(snapshot);
  }

  @override
  Future<Either<ActivityFailure, Unit>> requestRepayment(String amount) async {
    requests++;
    return const Right(unit);
  }

  @override
  Future<Either<ActivityFailure, Unit>> preferences(
    List<String> events,
    List<String> channels,
    bool sound,
  ) async {
    saves++;
    return const Right(unit);
  }

  @override
  Future<Either<ActivityFailure, Unit>> retry({
    ActivitySection? section,
  }) async {
    retryCalls++;
    return const Right(unit);
  }
}

class _ResourceRepository extends _Repository
    implements ActivityResourceRepository {
  int reads = 0;
  String status = 'agreed';
  @override
  Future<Either<ActivityFailure, ActivityResource>> resource(
    String kind,
    String id,
  ) async {
    reads++;
    return Right(
      ActivityResource(
        id: id,
        kind: kind,
        state: status,
        subjectId: 'master',
        chatId: 'linked-chat',
        financialRecord: kind == 'repayment'
            ? FinancialEntry(
                id: id,
                kind: kind,
                amount: '100',
                agreedAmount: '80',
                state: status,
                method: 'cash',
                attempts: const [],
                supportChatId: 'linked-chat',
                receipt: status == 'received'
                    ? (
                        id: 'receipt',
                        amount: '80',
                        evidence: 'private-receipt-evidence',
                      )
                    : null,
                receivedAt: status == 'received' ? 100 : null,
                publicReceiptNumber: status == 'received'
                    ? 'HP-26-00000001'
                    : null,
              )
            : null,
      ),
    );
  }
}

class _PagedRepository extends _Repository {
  _PagedRepository({this.role = UserRole.master});
  final UserRole role;
  Completer<void>? release;
  String debtAmount = '300';
  List<InboxEntry> notifications = [
    const InboxEntry(id: 'e0', type: 'payment_status', at: 100),
    const InboxEntry(id: 'e1', type: 'payment_status', at: 99),
    const InboxEntry(id: 'e2', type: 'payment_status', at: 98),
  ];
  final reads = <({String? finance, String? inbox})>[];
  @override
  Future<Either<ActivityFailure, ActivitySnapshot>> load({
    String? financialCursor,
    String? inboxCursor,
    ActivitySection? section,
    bool unreadOnly = false,
  }) async {
    reads.add((finance: financialCursor, inbox: inboxCursor));
    await release?.future;
    final money = int.parse(financialCursor ?? '0'),
        inbox = int.parse(inboxCursor ?? '0');
    return Right(
      ActivitySnapshot(
        financial: [
          FinancialEntry(
            id: 'f$money',
            kind: role == UserRole.master ? 'payout' : 'refund',
            amount: '100',
            state: 'settled',
            attempts: const [],
          ),
        ],
        inbox: [notifications[inbox]],
        eventTypes: const ['payment_status'],
        availableChannels: const ['test-channel'],
        events: const [],
        channels: const [],
        sound: false,
        debt: role == UserRole.master
            ? (amount: debtAmount, threshold: '2000', cashAvailable: true)
            : null,
        financialCursor: money < 2 ? '${money + 1}' : null,
        inboxCursor: inbox < notifications.length - 1 ? '${inbox + 1}' : null,
      ),
    );
  }
}

void main() {
  testWidgets(
    'P01 R5 preferences consume addressed invalidation without rereading empty windows',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Repository(),
          signals = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(signals, sessions);
      final cubit = ActivityCubit(repository, sessions, refreshCycle: cycle)
        ..section = ActivitySection.preferences;
      try {
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        signals.page(10);
        cycle.tick();
        await tester.pump();
        expect(
          repository.loadCalls,
          2,
        ); // initial cursor requires reconciliation
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 2);
        signals.page(
          11,
          changes: [
            const AddressedChange(
              type: 'operation:message',
              kind: 'chat',
              id: 'unrelated',
            ),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 2);
        signals.page(
          12,
          changes: [
            const AddressedChange(
              type: 'operation:preferences',
              kind: 'account',
              id: 'master',
            ),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 3);
        final pending = Completer<Either<ActivityFailure, ActivitySnapshot>>();
        repository.loading = pending;
        final manual = cubit.load();
        expect(repository.loadCalls, 4);
        signals.page(
          13,
          changes: [
            const AddressedChange(
              type: 'operation:preferences',
              kind: 'account',
              id: 'master',
            ),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 4);
        repository.loading = null;
        pending.complete(Right(repository.snapshot));
        await manual;
        signals.page(13);
        cycle.tick();
        await tester.pump();
        expect(
          repository.loadCalls,
          5,
        ); // later signal survived the in-flight read
        cubit.stop();
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 5);
        expect(
          signals.calls.length,
          5,
          reason: 'control retry replaces the window',
        );
      } finally {
        await cubit.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );
  testWidgets('R7 master policy control does not delay a job card window', (
    tester,
  ) async {
    final sessions = _Sessions(),
        repository = _ResourceRepository(),
        signals = FakeAddressedRefreshRepository();
    final cycle = AddressedRefreshCubit(signals, sessions);
    final finance = ActivityCubit(repository, sessions, refreshCycle: cycle)
      ..section = ActivitySection.finance;
    final resource = ActivityCubit(repository, sessions, refreshCycle: cycle);
    try {
      finance.start();
      resource.startResource('job', 'exact-record');
      await tester.pump();
      expect(repository.loadCalls, 1);
      expect(repository.reads, 1);
      await tester.pump(const Duration(seconds: 15));
      expect(repository.loadCalls, 1);
      expect(repository.reads, 1);
      cycle.tick();
      await tester.pump();
      expect(repository.loadCalls, greaterThanOrEqualTo(2));
      expect(repository.reads, 2);
      expect(signals.calls, ['g1']);
      final financeReads = repository.loadCalls;
      finance.stop();
      resource.stop();
      cycle.tick();
      await tester.pump();
      expect(repository.loadCalls, financeReads);
      expect(repository.reads, 2);
    } finally {
      await finance.close();
      await resource.close();
      await cycle.close();
      await sessions.controller.close();
    }
  });

  testWidgets(
    'R7 Inbox uses direct changes but keeps a control read for delivery',
    (tester) async {
      final sessions = _Sessions(), signals = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(signals, sessions);
      const direct = ActivitySnapshot(
        financial: [],
        inbox: [InboxEntry(id: 'notice', type: 'inbox_message', at: 1)],
        eventTypes: [],
        availableChannels: [],
        events: [],
        channels: [],
        sound: false,
      );
      final repository = _Repository()..snapshot = direct;
      final inbox = ActivityCubit(repository, sessions, refreshCycle: cycle)
        ..section = ActivitySection.inbox;
      try {
        inbox.start();
        await tester.pump();
        signals.page(10);
        cycle.tick();
        await tester.pump();
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 2);
        signals.page(
          11,
          changes: const [
            AddressedChange(
              type: 'support_opened',
              kind: 'support',
              id: 'chat',
            ),
            AddressedChange(
              type: 'support_closed',
              kind: 'support',
              id: 'chat',
            ),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 2);
        repository.snapshot = _view;
        signals.page(
          13,
          changes: const [
            AddressedChange(type: 'payment_status', kind: 'job', id: 'target'),
            AddressedChange(type: 'inbox_message'),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect(repository.loadCalls, 3);
        final windows = signals.calls.length;
        cycle.tick(); // A pending delivery can change without an event.
        await tester.pump();
        expect(repository.loadCalls, 4);
        expect(signals.calls.length, windows);
      } finally {
        await inbox.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'R7 tail: policy-only signal does not reload stable finance or cards',
    (tester) async {
      final sessions = _Sessions(), signals = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(signals, sessions);
      final repository = _ResourceRepository()
        ..snapshot = const ActivitySnapshot(
          financial: [],
          inbox: [],
          eventTypes: [],
          availableChannels: [],
          events: [],
          channels: [],
          sound: false,
          thresholdSource: 'individual',
          debt: (amount: '300', threshold: '300', cashAvailable: false),
        );
      final finance = ActivityCubit(repository, sessions, refreshCycle: cycle)
        ..section = ActivitySection.finance;
      final job = ActivityCubit(repository, sessions, refreshCycle: cycle);
      final repayment = ActivityCubit(
        repository,
        sessions,
        refreshCycle: cycle,
      );
      try {
        finance.start();
        job.startResource('job', 'job');
        repayment.startResource('repayment', 'repayment');
        await tester.pump();
        signals.page(1);
        cycle.tick();
        await tester.pump();
        expect((repository.loadCalls, repository.reads), (2, 4));
        signals.page(
          3,
          changes: const [
            AddressedChange(type: 'operation:publish_policy'),
            AddressedChange(type: 'operation:link_jobs'),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect((repository.loadCalls, repository.reads), (2, 4));
        signals.page(
          5,
          changes: const [
            AddressedChange(
              type: 'operation:receipt_number',
              kind: 'repayment',
              id: 'repayment',
            ),
            AddressedChange(type: 'operation:complete', kind: 'job', id: 'job'),
          ],
        );
        cycle.tick();
        await tester.pump();
        expect((repository.loadCalls, repository.reads), (3, 6));
      } finally {
        await finance.close();
        await job.close();
        await repayment.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'R6 client refunds and exact support card ignore unrelated signals',
    (tester) async {
      final sessions = _Sessions()
        ..current = const CurrentIdentity('client', UserRole.client, 'Client');
      final repository = _ResourceRepository();
      final signals = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(signals, sessions);
      final finance = ActivityCubit(repository, sessions, refreshCycle: cycle)
        ..section = ActivitySection.finance;
      final card = ActivityCubit(repository, sessions, refreshCycle: cycle);
      Future<void> tick(
        int sequence, [
        List<AddressedChange> changes = const [],
      ]) async {
        signals.page(sequence, changes: changes);
        cycle.tick();
        await tester.pump();
      }

      try {
        finance.start();
        card.startResource('support', 'exact-chat');
        await tester.pump();
        await tick(1);
        expect((repository.loadCalls, repository.reads), (2, 2));
        await tick(2, [
          const AddressedChange(
            type: 'operation:close_support',
            kind: 'support',
            id: 'other-chat',
          ),
        ]);
        expect((repository.loadCalls, repository.reads), (2, 2));
        repository.status = 'closed';
        await tick(5, [
          const AddressedChange(
            type: 'operation:decide_resolution',
            kind: 'job',
            id: 'job',
          ),
          const AddressedChange(
            type: 'operation:start_settlement',
            kind: 'job',
            id: 'job',
          ),
          const AddressedChange(
            type: 'operation:close_support',
            kind: 'support',
            id: 'exact-chat',
          ),
        ]);
        expect((repository.loadCalls, repository.reads), (3, 3));
        expect(card.state.resource!.state, 'closed');
        expect(
          signals.calls.length,
          3,
          reason: 'one addressed query for both consumers',
        );
      } finally {
        await finance.close();
        await card.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets('R6 repayment card reacts to its own chat link and receipt', (
    tester,
  ) async {
    final sessions = _Sessions(), repository = _ResourceRepository();
    final signals = FakeAddressedRefreshRepository();
    final cycle = AddressedRefreshCubit(signals, sessions);
    final card = ActivityCubit(repository, sessions, refreshCycle: cycle);
    Future<void> tick(
      int sequence, [
      List<AddressedChange> changes = const [],
    ]) async {
      signals.page(sequence, changes: changes);
      cycle.tick();
      await tester.pump();
    }

    try {
      card.startResource('repayment', 'exact-request');
      await tester.pump();
      await tick(1);
      expect(repository.reads, 2);
      await tick(2, [
        const AddressedChange(
          type: 'operation:receipt_number',
          kind: 'repayment',
          id: 'other-request',
        ),
      ]);
      expect(repository.reads, 2);
      repository.status = 'received';
      await tick(4, [
        const AddressedChange(
          type: 'operation:support',
          kind: 'repayment',
          id: 'exact-request',
        ),
        const AddressedChange(
          type: 'operation:receipt_number',
          kind: 'repayment',
          id: 'exact-request',
        ),
      ]);
      expect(repository.reads, 3);
      expect(
        card.state.resource!.financialRecord!.publicReceiptNumber,
        'HP-26-00000001',
      );
      card.stop();
      await tick(5);
      expect(repository.reads, 3);
      card.startResource('repayment', 'exact-request');
      await tester.pump();
      expect(repository.reads, 4);
    } finally {
      await card.close();
      await cycle.close();
      await sessions.controller.close();
    }
  });

  for (final section in ActivitySection.values) {
    testWidgets('P01 repeated ${section.name} start is not a second read', (
      tester,
    ) async {
      final sessions = _Sessions(), repository = _Repository();
      final cubit = ActivityCubit(repository, sessions)..section = section;
      try {
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        await cubit.load();
        expect(repository.loadCalls, 2);
        cubit.stop();
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 3);
        await tester.pump(const Duration(seconds: 5));
        expect(
          repository.loadCalls,
          section == ActivitySection.preferences ? 3 : 4,
        );
      } finally {
        await cubit.close();
        await sessions.controller.close();
      }
    });
  }
  testWidgets('P01 resource start is idempotent for its route', (tester) async {
    final sessions = _Sessions(), repository = _ResourceRepository();
    final cubit = ActivityCubit(repository, sessions);
    try {
      cubit.startResource('repayment', 'exact-record');
      await tester.pump();
      expect(repository.reads, 1);
      cubit.startResource('repayment', 'exact-record');
      await tester.pump();
      expect(repository.reads, 1);
      await cubit.loadResource('repayment', 'exact-record');
      expect(repository.reads, 2);
      cubit.stop();
      cubit.startResource('repayment', 'exact-record');
      await tester.pump();
      expect(repository.reads, 3);
      await tester.pump(const Duration(seconds: 5));
      expect(repository.reads, 4);
    } finally {
      await cubit.close();
      await sessions.controller.close();
    }
  });
  for (final resource in [false, true]) {
    testWidgets(
      'P01 activity foreground-only periodic reads (resource=$resource)',
      (tester) async {
        final sessions = _Sessions(),
            repository = _ResourceRepository(),
            language = LanguageCubit(_Language()),
            cubit = ActivityCubit(repository, sessions);
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        int reads() => resource ? repository.reads : repository.loadCalls;
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: resource
                  ? ActivityResourcePage(
                      catalog: catalog,
                      cubit: cubit,
                      kind: 'repayment',
                      id: 'exact-record',
                      openChat: (_) async {},
                    )
                  : ActivityPage(
                      catalog: catalog,
                      cubit: cubit,
                      section: ActivitySection.finance,
                    ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final initial = reads();
        expect(initial, greaterThan(0));
        await tester.pump(const Duration(seconds: 6));
        await tester.pumpAndSettle();
        expect(reads(), greaterThan(initial));
        final beforePause = reads();
        for (final state in [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
          await tester.pump(const Duration(seconds: 11));
          expect(reads(), beforePause, reason: state.name);
        }
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(reads(), greaterThan(beforePause));
        final resumed = reads();
        await tester.pump(const Duration(seconds: 6));
        await tester.pumpAndSettle();
        expect(reads(), greaterThan(resumed));
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  testWidgets(
    'P01 stable notification settings do not poll; manual refresh, resume and save still read',
    (tester) async {
      final sessions = _Sessions(), repository = _Repository();
      final cubit = ActivityCubit(repository, sessions)
        ..section = ActivitySection.preferences;
      try {
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        expect(cubit.state.snapshot, isNotNull);
        cubit.preferences(sound: true);
        for (var cycle = 0; cycle < 12; cycle++) {
          await tester.pump(const Duration(seconds: 5));
        }
        expect(repository.loadCalls, 1);
        expect(cubit.state.dirty, isTrue);
        expect(cubit.state.sound, isTrue);
        await cubit.load();
        expect(repository.loadCalls, 2);
        expect(cubit.state.dirty, isTrue);
        cubit.stop();
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 2);
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 3);
        expect(cubit.state.dirty, isTrue);
        repository.snapshot = const ActivitySnapshot(
          financial: [],
          inbox: [],
          eventTypes: ['payment_status'],
          availableChannels: ['test-channel'],
          events: [],
          channels: [],
          sound: true,
        );
        await cubit.savePreferences();
        expect(repository.saves, 1);
        expect(repository.loadCalls, 4);
        expect(cubit.state.dirty, isFalse);
        expect(cubit.state.sound, isTrue);
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 4);
      } finally {
        await cubit.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'P01 notification settings recover failed reads and keep unresolved commands explicit',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Repository()..readFailure = ActivityFailure.network;
      final cubit = ActivityCubit(repository, sessions)
        ..section = ActivitySection.preferences;
      try {
        cubit.start();
        await tester.pump();
        expect(cubit.state.failure, ActivityFailure.network);
        expect(repository.loadCalls, 1);
        repository.readFailure = null;
        repository.snapshot = const ActivitySnapshot(
          financial: [],
          inbox: [],
          eventTypes: ['payment_status'],
          availableChannels: ['test-channel'],
          events: [],
          channels: [],
          sound: false,
          pendingOperation: 'unresolved',
        );
        await tester.pump(const Duration(seconds: 5));
        expect(repository.loadCalls, 2);
        expect(cubit.state.snapshot?.pendingOperation, 'unresolved');
        await tester.pump(const Duration(seconds: 5));
        expect(repository.loadCalls, 3);
        expect(repository.retryCalls, 0);
        expect(repository.saves, 0);
        repository.snapshot = _view;
        await cubit.retry();
        expect(repository.retryCalls, 1);
        expect(repository.loadCalls, 4);
        expect(cubit.state.snapshot?.pendingOperation, isNull);
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 4);
        repository.readFailure = ActivityFailure.network;
        await cubit.load();
        expect(repository.loadCalls, 5);
        repository.readFailure = null;
        await tester.pump(const Duration(seconds: 5));
        expect(repository.loadCalls, 6);
        expect(cubit.state.failure, isNull);
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 6);
      } finally {
        await cubit.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'P01 stopped notification settings cannot restart polling from a late read',
    (tester) async {
      final sessions = _Sessions(), repository = _Repository();
      final pending = Completer<Either<ActivityFailure, ActivitySnapshot>>();
      repository.loading = pending;
      final cubit = ActivityCubit(repository, sessions)
        ..section = ActivitySection.preferences;
      try {
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        cubit.stop();
        repository.loading = null;
        pending.complete(const Left(ActivityFailure.network));
        await tester.pump();
        await tester.pump(const Duration(seconds: 15));
        expect(repository.loadCalls, 1);
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 2);
        expect(cubit.state.failure, isNull);
        await sessions.signOut();
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 2);
        expect(cubit.state.snapshot, isNull);
      } finally {
        await cubit.close();
        await sessions.controller.close();
      }
    },
  );

  for (final section in [ActivitySection.inbox, ActivitySection.finance]) {
    testWidgets('P01 live ${section.name} keeps its recovery cycle', (
      tester,
    ) async {
      final sessions = _Sessions(), repository = _Repository();
      final cubit = ActivityCubit(repository, sessions)..section = section;
      try {
        cubit.start();
        await tester.pump();
        expect(repository.loadCalls, 1);
        await tester.pump(const Duration(seconds: 5));
        expect(repository.loadCalls, 2);
        cubit.stop();
        await tester.pump(const Duration(seconds: 10));
        expect(repository.loadCalls, 2);
      } finally {
        await cubit.close();
        await sessions.controller.close();
      }
    });
  }

  for (final scenario in [
    (active: 'outside-page', debt: '300'),
    (active: null, debt: '0'),
    (active: null, debt: '300'),
  ]) {
    testWidgets(
      'R50 D06 repayment form follows unpaged active flag and positive debt $scenario',
      (tester) async {
        final sessions = _Sessions(), repository = _Repository();
        repository.snapshot = ActivitySnapshot(
          financial: const [],
          inbox: const [],
          eventTypes: const [],
          availableChannels: const [],
          events: const [],
          channels: const [],
          sound: false,
          activeRepaymentId: scenario.active,
          debt: (amount: scenario.debt, threshold: '2000', cashAvailable: true),
        );
        final cubit = ActivityCubit(repository, sessions),
            language = LanguageCubit(_Language());
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: MaterialApp(
              home: ActivityPage(
                catalog: catalog,
                cubit: cubit,
                section: ActivitySection.finance,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final available = scenario.active == null && scenario.debt != '0';
        expect(
          find.byKey(const ValueKey('repayment-amount')),
          available ? findsOneWidget : findsNothing,
        );
        expect(
          find.byKey(const ValueKey('request-repayment')),
          available ? findsOneWidget : findsNothing,
        );
        expect(cubit.validAmount('100'), available);
        if (!available) {
          await cubit.requestRepayment('100');
          expect(repository.requests, 0);
        }
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  for (final locale in wire.Language.values) {
    testWidgets(
      'UI-14 ${locale.name}: server debt summary, order, threshold changes and role isolation',
      (tester) async {
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        final language = LanguageCubit(_Language());
        final sessions = _Sessions();
        final repository = _Repository();
        final cubit = ActivityCubit(repository, sessions);
        await language.select(locale);
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        String text(wire.UiKey key) => catalog.ui(locale, key);
        ActivitySnapshot snapshot(
          String debt,
          String threshold,
          bool cash,
          String source,
        ) => ActivitySnapshot(
          financial: const [],
          inbox: const [],
          eventTypes: const [],
          availableChannels: const [],
          events: const [],
          channels: const [],
          sound: false,
          debt: (amount: debt, threshold: threshold, cashAvailable: cash),
          thresholdSource: source,
        );
        final labels = switch (locale) {
          wire.Language.ru => (
            'Порог задолженности',
            'Задолженность перед Helpy',
          ),
          wire.Language.en => ('Debt threshold', 'Debt owed to Helpy'),
          wire.Language.th => ('เกณฑ์หนี้', 'ยอดหนี้ต่อ Helpy'),
        };
        final separator = locale == wire.Language.ru ? '\u00a0' : ',';
        repository.snapshot = snapshot('0', '1000', true, 'global');
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ActivityPage(
                catalog: catalog,
                cubit: cubit,
                section: ActivitySection.finance,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        for (final (
              source,
              amount,
              threshold,
              cash,
              shownAmount,
              shownThreshold,
            )
            in [
              ('global', '0', '1000', true, '0', '1${separator}000'),
              ('global', '300', '1000', true, '300', '1${separator}000'),
              (
                'global',
                '1000',
                '1000',
                false,
                '1${separator}000',
                '1${separator}000',
              ),
              (
                'global',
                '1200',
                '1000',
                false,
                '1${separator}200',
                '1${separator}000',
              ),
              ('individual', '300', '200', false, '300', '200'),
              ('individual', '0', '0', false, '0', '0'),
              // A disabled Cash route can also prohibit Cash below the threshold.
              ('individual', '300', '900', false, '300', '900'),
              ('global', '300', '1000', true, '300', '1${separator}000'),
            ]) {
          repository.snapshot = snapshot(amount, threshold, cash, source);
          await cubit.load(background: true);
          await tester.pumpAndSettle();
          final thresholdLine = find.text('${labels.$1}: $shownThreshold THB');
          final debtLine = find.text('${labels.$2}: $shownAmount THB');
          final cashLine = find.text(
            text(cash ? wire.UiKey.cashAvailable : wire.UiKey.noncashOnly),
          );
          expect(thresholdLine, findsOneWidget);
          expect(debtLine, findsOneWidget);
          expect(cashLine, findsOneWidget);
          expect(
            tester.getBottomLeft(thresholdLine).dy,
            lessThanOrEqualTo(tester.getTopLeft(debtLine).dy),
          );
          expect(
            tester.getBottomLeft(debtLine).dy,
            lessThanOrEqualTo(tester.getTopLeft(cashLine).dy),
          );
          expect(tester.getBottomLeft(cashLine).dy, lessThan(844));
          expect(find.text(text(wire.UiKey.globalSource)), findsNothing);
          expect(find.text(text(wire.UiKey.individualSource)), findsNothing);
          expect(cubit.state.snapshot!.thresholdSource, source);
          expect(cubit.state.snapshot!.debt!.amount, amount);
          expect(cubit.state.snapshot!.debt!.threshold, threshold);
          expect(cubit.state.snapshot!.debt!.cashAvailable, cash);
          expect(tester.takeException(), isNull);
        }
        repository.snapshot = snapshot(
          '9007199254740993123456789',
          '1000',
          false,
          'global',
        );
        await cubit.load(background: true);
        await tester.pumpAndSettle();
        expect(
          find.text(
            '${labels.$2}: '
            '9${separator}007${separator}199${separator}254${separator}740'
            '${separator}993${separator}123${separator}456${separator}789 THB',
          ),
          findsOneWidget,
        );
        expect(repository.requests, 0);
        expect(repository.saves, 0);
        // Even if a malformed client projection contains debt, do not render it.
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        expect(cubit.isClosed, true);
        final clientSessions = _Sessions()
          ..current = const CurrentIdentity(
            'client',
            UserRole.client,
            'Client',
          );
        final clientCubit = ActivityCubit(repository, clientSessions);
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ActivityPage(
                catalog: catalog,
                cubit: clientCubit,
                section: ActivitySection.finance,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('${labels.$1}:'), findsNothing);
        expect(find.textContaining('${labels.$2}:'), findsNothing);
        expect(find.text(text(wire.UiKey.noncashOnly)), findsNothing);
        expect(find.byKey(const ValueKey('repayment-amount')), findsNothing);
        expect(repository.requests, 0);
        expect(repository.saves, 0);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await clientSessions.controller.close();
        await sessions.controller.close();
        await language.close();
      },
    );
  }

  testWidgets(
    'F5 INT-04 / UI-15 financial cards hide technical details and preserve scroll storage',
    (tester) async {
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final bucket = PageStorageBucket(),
          languageCubit = LanguageCubit(_Language());
      addTearDown(languageCubit.close);
      Widget page(wire.Language language) => BlocProvider.value(
        value: languageCubit,
        child: EvidenceApp(
          home: Scaffold(
            body: PageStorage(
              bucket: bucket,
              child: ListView(
                key: const PageStorageKey('financial-list'),
                children: [
                  FinancialRecordCard(
                    record: _view.financial.first,
                    catalog: catalog,
                    language: language,
                  ),
                  const SizedBox(height: 1000),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pumpWidget(page(wire.Language.en));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      for (final language in wire.Language.values) {
        await languageCubit.select(language);
        await tester.pumpWidget(page(language));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.byType(ExpansionTile), findsNothing);
        expect(find.byType(SelectableText), findsNothing);
        expect(find.textContaining('ID: payout'), findsNothing);
        expect(find.textContaining('attempt'), findsNothing);
        expect(find.textContaining('public-order-001'), findsOneWidget);
        expect(
          find.text(catalog.ui(language, wire.UiKey.technicalData)),
          findsNothing,
        );
        expect(
          find.textContaining('9007199254740993123456789'),
          findsOneWidget,
        );
        expect(
          find.text(catalog.code(language, 'needsResolution')),
          findsOneWidget,
        );
        expect(
          bucket.readState(tester.element(find.byType(ListView))),
          isNot(isA<bool>()),
        );
      }
      await tester.drag(find.byType(ListView), const Offset(0, -100));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    },
  );
  for (final role in [UserRole.client, UserRole.master]) {
    testWidgets(
      'D03/UI-15 ${role.name}: compact Inbox hides raw references, preserves context and routes',
      (tester) async {
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        final sessions = _Sessions()
          ..current = CurrentIdentity('synthetic', role, 'Synthetic');
        final language = LanguageCubit(_Language());
        final repository = _Repository();
        final events = <InboxEntry>[
          const InboxEntry(
            id: 'support-event',
            type: 'chat_message',
            at: 103,
            resourceKind: 'support',
            resourceId: 'private-support-resource',
          ),
          if (role == UserRole.master)
            const InboxEntry(
              id: 'repayment-event',
              type: 'debt_repayment_received',
              at: 102,
              resourceKind: 'repayment',
              resourceId: 'private-repayment-resource',
            ),
          const InboxEntry(
            id: 'account-event',
            type: 'payment_status',
            at: 101,
            resourceKind: 'account',
            resourceId: 'private-account-resource',
          ),
          InboxEntry(
            id: 'job-event',
            type: 'chat_message',
            at: 100,
            resourceKind: 'job',
            resourceId: 'public-job-number',
            chatId: 'private-job-chat',
            jobLabels: {
              'en': 'Service EN',
              'ru': 'Service RU',
              'th': 'Service TH',
            },
            counterpartRole: role == UserRole.master ? 'client' : 'master',
            counterpartId: 'public-user-id',
            counterpartName: 'Counterpart',
          ),
        ];
        events.addAll([
          const InboxEntry(
            id: 'support-older',
            type: 'chat_message',
            at: 90,
            resourceKind: 'support',
            resourceId: 'private-support-resource',
          ),
          const InboxEntry(
            id: 'support-other',
            type: 'chat_message',
            at: 89,
            resourceKind: 'support',
            resourceId: 'private-support-other',
          ),
        ]);
        repository.snapshot = ActivitySnapshot(
          financial: const [],
          inbox: events,
          eventTypes: const [],
          availableChannels: const [],
          events: const [],
          channels: const [],
          sound: false,
        );
        final cubit = ActivityCubit(repository, sessions);
        final opened = <(String, String)>[];
        await tester.binding.setSurfaceSize(const Size(600, 1100));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ActivityPage(
                catalog: catalog,
                cubit: cubit,
                openResource: (kind, id) => opened.add((kind, id)),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        for (final locale in wire.Language.values) {
          await language.select(locale);
          await tester.pumpAndSettle();
          expect(find.textContaining('private-'), findsNothing);
          expect(find.textContaining('public-job-number'), findsNothing);
          expect(find.textContaining('public-user-id'), findsNothing);
          expect(
            find.textContaining('Service ${locale.name.toUpperCase()}'),
            findsOneWidget,
          );
          expect(find.textContaining('Counterpart'), findsOneWidget);
          expect(
            find.text(catalog.ui(locale, wire.UiKey.supportTeam)),
            findsNWidgets(2),
          );
          expect(
            find.textContaining(
              catalog
                  .ui(locale, wire.UiKey.shownFewRecords)
                  .replaceAll('{count}', '2'),
            ),
            findsOneWidget,
          );
          final other = find.byKey(
            ValueKey(
              'inbox-${groupInbox(events).firstWhere((group) => group.latest.id == 'support-other').key}',
            ),
          );
          await tester.ensureVisible(other);
          await tester.tap(other);
          expect(opened.last, ('support', 'private-support-other'));
          final support = find.byKey(
            ValueKey(
              'inbox-${groupInbox(events).firstWhere((group) => group.latest.id == 'support-event').key}',
            ),
          );
          await tester.ensureVisible(support);
          await tester.tap(support);
          expect(opened.last, ('support', 'private-support-resource'));
          if (role == UserRole.master) {
            final repayment = find.byKey(
              const ValueKey('inbox-event:repayment-event'),
            );
            await tester.ensureVisible(repayment);
            await tester.tap(repayment);
            expect(opened.last, ('repayment', 'private-repayment-resource'));
          }
          final job = find.byKey(
            ValueKey(
              'inbox-${groupInbox(events).firstWhere((group) => group.latest.id == 'job-event').key}',
            ),
          );
          await tester.ensureVisible(job);
          await tester.tap(job);
          expect(opened.last, ('chat', 'private-job-chat'));
          expect(
            tester
                .widget<ListTile>(
                  find.byKey(const ValueKey('inbox-event:account-event')),
                )
                .onTap,
            isNull,
          );
        }
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  test('R79 RE29 a confirmed repayment clears only its amount draft; invalid input preserves it', () async {
    final sessions = _Sessions(),
        repository = _Repository(),
        cubit = ActivityCubit(repository, sessions);
    await cubit.load();
    cubit.amount('50');
    await cubit.requestRepayment('50');
    expect(repository.requests, 1);
    expect(cubit.state.repaymentAmount, '');
    cubit.amount('500');
    await cubit.requestRepayment('500');
    expect(repository.requests, 1);
    expect(cubit.state.repaymentAmount, '500');
    await cubit.close();
    await sessions.controller.close();
  });
  test('R60 D14 preserves a previously loaded boundary through insertion and mixed cursor keys', () async {
    final sessions = _Sessions(), repository = _PagedRepository();
    final cubit = ActivityCubit(repository, sessions);
    await cubit.load();
    await cubit.load(moreInbox: true);
    repository.notifications = [
      const InboxEntry(id: 'e0', type: 'inbox_message', at: 100),
      ...repository.notifications,
    ];
    await cubit.load(background: true);
    expect(cubit.state.snapshot!.inbox.map((entry) => entry.key), [
      'message:e0',
      'event:e0',
      'event:e1',
    ]);
    repository.notifications.removeWhere((entry) => entry.id == 'e1');
    await cubit.load(background: true);
    expect(cubit.state.snapshot!.inbox.map((entry) => entry.key), [
      'message:e0',
      'event:e0',
      'event:e2',
    ]);
    await cubit.close();
    await sessions.controller.close();
  });

  test('R60 D16 re-reads current debt before dispatch and rejects an outdated confirmed amount', () async {
    final sessions = _Sessions(), repository = _PagedRepository();
    final cubit = ActivityCubit(repository, sessions);
    await cubit.load();
    expect(cubit.validAmount('80'), true);
    repository.debtAmount = '70';
    await cubit.requestRepayment('80');
    expect(repository.requests, 0);
    expect(cubit.state.failure, ActivityFailure.invalid);
    expect(cubit.validAmount('80'), false);
    await cubit.requestRepayment('70');
    expect(repository.requests, 1);
    await cubit.close();
    await sessions.controller.close();
  });

  testWidgets(
    'R60 D14 a newly inserted notification preserves the visible history row',
    (tester) async {
      final sessions = _Sessions(),
          repository = _PagedRepository(),
          language = LanguageCubit(_Language());
      repository.notifications = [
        for (var index = 0; index < 14; index++)
          InboxEntry(
            id: 'history-$index',
            type: 'payment_status',
            at: 100 - index,
          ),
      ];
      final cubit = ActivityCubit(repository, sessions);
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      await tester.binding.setSurfaceSize(const Size(390, 500));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: EvidenceApp(
            home: ActivityPage(catalog: catalog, cubit: cubit),
          ),
        ),
      );
      await tester.pumpAndSettle();
      for (var index = 1; index < 14; index++) {
        await cubit.load(moreInbox: true);
        await tester.pumpAndSettle();
      }
      final row = find.byKey(const ValueKey('inbox-event:history-5'));
      await tester.scrollUntilVisible(row, 200);
      await tester.pumpAndSettle();
      final offset = tester.getTopLeft(row).dy;
      repository.notifications.insert(
        0,
        const InboxEntry(id: 'newest', type: 'payment_status', at: 101),
      );
      await cubit.load(background: true);
      await tester.pumpAndSettle();
      expect(tester.getTopLeft(row).dy, closeTo(offset, 1));
      expect(cubit.state.snapshot!.inbox.length, 15);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
      await sessions.controller.close();
    },
  );

  for (final scope in [
    (UserRole.client, 'job'),
    (UserRole.master, 'job'),
    (UserRole.master, 'repayment'),
  ]) {
    testWidgets(
      'R60 D08/D11/D13/D14 ${scope.$1.name} ${scope.$2} exact resource: locales, three reads, changed fact, chat and revoke',
      (tester) async {
        await prepareVisuals(tester);
        final language = LanguageCubit(_Language()),
            sessions = _Sessions()
              ..current = CurrentIdentity('synthetic', scope.$1, 'Synthetic');
        final repository = _ResourceRepository(),
            cubit = ActivityCubit(repository, sessions);
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        final opened = <String>[];
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ActivityResourcePage(
                catalog: catalog,
                cubit: cubit,
                kind: scope.$2,
                id: 'exact-record',
                openChat: (id) async {
                  opened.add(id);
                },
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(cubit.state.resource?.id, 'exact-record');
        for (final locale in wire.Language.values) {
          await language.select(locale);
          await tester.pumpAndSettle();
          if (scope.$2 == 'repayment') {
            expect(find.textContaining('exact-record'), findsNothing);
            expect(find.textContaining('linked-chat'), findsNothing);
            expect(
              find.text(catalog.ui(locale, wire.UiKey.awaitingReceipt)),
              findsOneWidget,
            );
            expect(find.text(catalog.code(locale, 'agreed')), findsNothing);
            expect(
              find.widgetWithText(
                TextButton,
                catalog.ui(locale, wire.UiKey.openSupportChat),
              ),
              findsOneWidget,
            );
            expect(
              find.widgetWithText(
                TextButton,
                catalog.ui(locale, wire.UiKey.dialogs),
              ),
              findsNothing,
            );
          } else {
            expect(find.textContaining('exact-record'), findsNothing);
            expect(
              find.widgetWithText(
                AppBar,
                catalog.ui(locale, wire.UiKey.jobContext),
              ),
              findsOneWidget,
            );
            expect(
              find.widgetWithText(
                TextButton,
                catalog.ui(locale, wire.UiKey.dialogs),
              ),
              findsOneWidget,
            );
          }
          await captureVisual(
            tester,
            '${scope.$1.name}-resource-${scope.$2}-${locale.name}',
          );
          for (var cycle = 0; cycle < 3; cycle++) {
            await tester.pump(const Duration(seconds: 5));
            await tester.pumpAndSettle();
            expect(cubit.state.busy, false);
            expect(cubit.state.resource?.id, 'exact-record');
          }
        }
        expect(repository.reads, greaterThanOrEqualTo(10));
        repository.status = 'received';
        await tester.pump(const Duration(seconds: 5));
        await tester.pumpAndSettle();
        expect(cubit.state.resource?.state, 'received');
        if (scope.$2 == 'repayment') {
          expect(cubit.state.resource?.financialRecord?.amount, '100');
          expect(cubit.state.resource?.financialRecord?.receipt?.amount, '80');
          expect(
            find.text(catalog.code(wire.Language.en, 'received')),
            findsOneWidget,
          );
          expect(find.textContaining('HP-26-00000001'), findsWidgets);
          expect(cubit.state.resource?.financialRecord?.receipt?.id, 'receipt');
          expect(find.textContaining('private-receipt-evidence'), findsNothing);
        }
        await tester.tap(
          find.widgetWithText(
            TextButton,
            catalog.ui(
              wire.Language.en,
              scope.$2 == 'repayment'
                  ? wire.UiKey.openSupportChat
                  : wire.UiKey.dialogs,
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(opened, ['linked-chat']);
        await sessions.signOut();
        await tester.pumpAndSettle();
        expect(cubit.state.resource, isNull);
        expect(find.text('exact-record'), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        expect(cubit.isClosed, true);
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  test('F5 R60 D14 independent ranges, concurrent preference edits and amounts survive refresh without holding the form busy', () async {
    final sessions = _Sessions(),
        repository = _PagedRepository(),
        cubit = ActivityCubit(repository, sessions);
    await cubit.load();
    await cubit.load(moreFinance: true);
    await cubit.load(moreInbox: true);
    expect(cubit.state.snapshot!.financial.map((value) => value.id), [
      'f0',
      'f1',
    ]);
    expect(cubit.state.snapshot!.inbox.map((value) => value.id), ['e0', 'e1']);
    cubit.amount('50');
    repository.release = Completer();
    final refresh = cubit.load(background: true);
    expect(cubit.state.busy, false);
    cubit.preferences(channels: {'test-channel'}, sound: true);
    repository.release!.complete();
    await refresh;
    expect(cubit.state.snapshot!.financial.map((value) => value.id), [
      'f0',
      'f1',
    ]);
    expect(cubit.state.snapshot!.inbox.map((value) => value.id), ['e0', 'e1']);
    expect(cubit.state.channels, {'test-channel'});
    expect(cubit.state.sound, true);
    expect(cubit.state.dirty, true);
    expect(cubit.state.repaymentAmount, '50');
    for (final invalid in ['', ' ', '0', '-1', '1.5', '301']) {
      expect(cubit.validAmount(invalid), false);
      await cubit.requestRepayment(invalid);
    }
    expect(repository.requests, 0);
    expect(cubit.validAmount('300'), true);
    await sessions.signOut();
    expect(cubit.state.snapshot, isNull);
    await cubit.close();
    await sessions.controller.close();
  });
  for (final role in UserRole.values) {
    for (final section in ActivitySection.values) {
      testWidgets(
        'F5 R60 D11/D13/D14 ${role.name} ${section.name}: locale, scroll, draft, three refreshes, resume and revoke',
        (tester) async {
          await prepareVisuals(tester);
          final catalog = wire.FoundationCatalog.fromJson(
                jsonDecode(
                  File('../../packages/contracts/lib/src/catalog.json')
                      .readAsStringSync(),
                ),
              ),
              language = LanguageCubit(_Language()),
              sessions = _Sessions()
                ..current = CurrentIdentity('synthetic', role, 'Synthetic'),
              repository = _PagedRepository(role: role),
              cubit = ActivityCubit(repository, sessions);
          await tester.binding.setSurfaceSize(const Size(390, 844));
          addTearDown(() => tester.binding.setSurfaceSize(null));
          await tester.pumpWidget(
            BlocProvider.value(
              value: language,
              child: EvidenceApp(
                home: ActivityPage(
                  catalog: catalog,
                  cubit: cubit,
                  section: section,
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();
          await cubit.load(moreFinance: true);
          await cubit.load(moreInbox: true);
          await tester.pumpAndSettle();
          if (section == ActivitySection.preferences) {
            cubit.preferences(channels: {'test-channel'}, sound: true);
          }
          if (section == ActivitySection.finance && role == UserRole.master) {
            await tester.enterText(
              find.byKey(const ValueKey('repayment-amount')),
              '50',
            );
          }
          FocusManager.instance.primaryFocus?.unfocus();
          await tester.pumpAndSettle();
          final position = tester
              .state<ScrollableState>(find.byType(Scrollable).first)
              .position;
          position.jumpTo(position.maxScrollExtent);
          await tester.pump();
          for (final locale in wire.Language.values) {
            await language.select(locale);
            await tester.pumpAndSettle();
            expect(position.pixels, position.maxScrollExtent);
            final localeOffset = position.pixels;
            position.jumpTo(0);
            await tester.pumpAndSettle();
            await captureVisual(
              tester,
              '${role.name}-${section.name}-${locale.name}',
            );
            position.jumpTo(position.maxScrollExtent);
            await tester.pumpAndSettle();
            for (var cycle = 0; cycle < 3; cycle++) {
              await tester.pump(const Duration(seconds: 5));
              await tester.pumpAndSettle();
              expect(position.pixels, localeOffset);
              expect(cubit.state.busy, false);
            }
            expect(cubit.state.snapshot!.financial.length, 2);
            expect(cubit.state.snapshot!.inbox.length, 2);
            if (section == ActivitySection.preferences) {
              expect(cubit.state.channels, {'test-channel'});
              expect(cubit.state.sound, true);
              expect(cubit.state.dirty, true);
            }
            if (section == ActivitySection.finance && role == UserRole.master) {
              expect(cubit.state.repaymentAmount, '50');
            }
          }
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.inactive,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.hidden,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.paused,
          );
          await tester.pump();
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.hidden,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.inactive,
          );
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.resumed,
          );
          await tester.pumpAndSettle();
          expect(position.pixels, position.maxScrollExtent);
          await sessions.signOut();
          await tester.pumpAndSettle();
          expect(cubit.state.snapshot, isNull);
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.pumpAndSettle();
          expect(cubit.isClosed, true);
          await language.close();
          await sessions.controller.close();
        },
      );
    }
  }
  testWidgets(
    'F5 FIN-07 NOT-04 real activity widget retains exact server amounts, changes language without a mutation and clears confirmation/private state on session loss',
    (tester) async {
      final catalog = wire.FoundationCatalog.fromJson(
            jsonDecode(
              File('../../packages/contracts/lib/src/catalog.json')
                  .readAsStringSync(),
            ),
          ),
          language = LanguageCubit(_Language()),
          sessions = _Sessions(),
          repository = _Repository(),
          cubit = ActivityCubit(repository, sessions);
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: MaterialApp(
            home: ActivityPage(
              catalog: catalog,
              cubit: cubit,
              section: ActivitySection.finance,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('9007199254740993123456789'), findsWidgets);
      await tester.enterText(
        find.byKey(const ValueKey('repayment-amount')),
        '50',
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('request-repayment')));
      await tester.pumpAndSettle();
      expect(repository.requests, 0);
      await tester.tap(
        find.text(catalog.ui(wire.Language.en, wire.UiKey.cancel)),
      );
      await tester.pumpAndSettle();
      expect(repository.requests, 0);
      for (final locale in wire.Language.values) {
        await language.select(locale);
        await tester.pumpAndSettle();
        expect(
          find.text(catalog.ui(locale, wire.UiKey.finance)),
          findsOneWidget,
        );
        expect(find.byKey(const ValueKey('repayment-amount')), findsOneWidget);
      }
      expect(repository.requests, 0);
      expect(repository.saves, 0);
      await tester.tap(find.byKey(const ValueKey('request-repayment')));
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      await sessions.signOut();
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.textContaining('9007199254740993123456789'), findsNothing);
      expect(repository.requests, 0);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
      await sessions.controller.close();
    },
  );
  test(
    'F5 API-05 Activity Cubit rejects a late response from the former session',
    () async {
      final sessions = _Sessions(),
          repository = _Repository()..loading = Completer(),
          cubit = ActivityCubit(repository, sessions),
          pending = cubit.load();
      await sessions.signOut();
      repository.loading!.complete(const Right(_view));
      await pending;
      expect(cubit.state.snapshot, isNull);
      expect(cubit.state.failure, ActivityFailure.denied);
      await cubit.close();
      await sessions.controller.close();
    },
  );
}
