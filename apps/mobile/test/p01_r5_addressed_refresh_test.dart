import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/sync/domain/addressed_refresh_repository.dart';
import 'package:helpy_mobile/core/sync/presentation/addressed_refresh_cubit.dart';
import 'package:helpy_mobile/features/messaging/domain/conversation_repository.dart';
import 'package:helpy_mobile/features/messaging/presentation/conversation_cubit.dart';
import 'package:helpy_mobile/features/messaging/presentation/support_cubit.dart';

import 'p01_r5_refresh_fixture.dart';

final class _Sessions implements SessionRepository {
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
    epoch++;
    current = value;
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

const _generation = '0123456789abcdef0123456789abcdef';
const _preference = AddressedChange(
  type: 'operation:preferences',
  kind: 'account',
  id: 'client',
);

final class _SupportRepository
    implements ConversationRepository, SupportPolicyReader {
  int reads = 0, checks = 0;
  String policy = 'initial';
  bool pending = false;
  Completer<Either<ConversationFailure, SupportDesk>>? waiting;

  SupportDesk get desk => SupportDesk(
    requests: const [],
    reason: '',
    photoLimit: 3,
    policyVersion: policy,
    pendingOperation: pending ? 'unknown-command' : null,
  );

  @override
  Future<Either<ConversationFailure, SupportDesk>> support() async {
    reads++;
    final deferred = waiting;
    return deferred == null ? Right(desk) : deferred.future;
  }

  @override
  Future<Either<ConversationFailure, String>> supportPolicyVersion() async {
    checks++;
    return Right(policy);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final class _ConversationRepository implements ConversationRepository {
  static const dialog = DialogSummary(
    id: 'support',
    support: true,
    mode: ConversationMode.support,
    canSend: true,
    canPhoto: false,
    canClose: true,
    canTerminate: false,
  );
  int reads = 0, translations = 0;
  List<DialogSummary> listed = const [dialog];
  Completer<Either<ConversationFailure, List<DialogSummary>>>? pendingList;
  final detailReads = <String>[];
  final forgotten = <String>[];
  bool translationReady = false;
  @override
  ConversationReadCycle readCycle(String? chatId) {
    reads++;
    return ConversationReadCycle(
      dialogs: pendingList?.future ?? Future.value(Right(listed)),
      selected: chatId == null ? null : read(chatId),
    );
  }

  @override
  Future<Either<ConversationFailure, Conversation>> read(String chatId) async {
    detailReads.add(chatId);
    return const Right(
      Conversation(
        dialog: dialog,
        draft: '',
        draftPhotoIds: [],
        pendingOperation: null,
        messages: [
          ConversationMessage(
            id: 'message',
            original: 'Synthetic',
            photoIds: [],
            at: 1,
            fromHelpy: true,
            mine: false,
            originalLanguage: 'ru',
          ),
        ],
      ),
    );
  }

  @override
  Future<Either<ConversationFailure, Unit>> forget(String chatId) async {
    forgotten.add(chatId);
    return const Right(unit);
  }

  @override
  Future<Either<ConversationFailure, String>> translate(
    ConversationMessage message,
    String locale,
  ) async {
    translations++;
    return translationReady
        ? const Right('Synthetic translation')
        : const Left(ConversationFailure.translationPending);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets(
    'R7 tail: mixed dialogs poll the list, not quiet support history',
    (tester) async {
      const job = DialogSummary(
        id: 'job-chat',
        support: false,
        mode: ConversationMode.temporary,
        canSend: true,
        canPhoto: false,
        canClose: false,
        canTerminate: true,
      );
      final sessions = _Sessions(), wire = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(wire, sessions);
      final repository = _ConversationRepository()
        ..listed = const [_ConversationRepository.dialog, job];
      var now = DateTime.utc(2026);
      final cubit = ConversationCubit(
        repository,
        sessions,
        refreshCycle: cycle,
        now: () => now,
      );
      try {
        cubit.startPolling();
        await tester.pump();
        await cubit.open('support');
        wire.page(10);
        cycle.tick();
        await tester.pump();
        expect(repository.detailReads.length, 2);
        final previousLists = repository.reads;
        final slow =
            Completer<Either<AddressedRefreshFailure, AddressedRefreshBatch>>();
        wire.pending = slow;
        cycle.tick();
        await tester.pump();
        expect(repository.reads, previousLists + 1);
        expect(repository.detailReads.length, 2);
        wire.pending = null;
        wire.page(
          11,
          changes: const [
            AddressedChange(
              type: 'chat_message',
              kind: 'support',
              id: 'support',
            ),
          ],
        );
        slow.complete(wire.next);
        await tester.pump();
        expect(
          repository.detailReads.length,
          3,
          reason:
              'signal refreshes detail even when lastMessageAt is unchanged',
        );

        now = now.add(addressedControlReadInterval);
        cycle.tick();
        await tester.pump();
        expect(repository.detailReads.length, 4);
        wire.page(11);
        final pendingList =
            Completer<Either<ConversationFailure, List<DialogSummary>>>();
        repository.pendingList = pendingList;
        cycle.tick();
        await tester.pump();
        final manual = cubit.refresh();
        expect(repository.detailReads.length, 4);
        repository.pendingList = null;
        pendingList.complete(Right(repository.listed));
        await manual;
        expect(
          repository.detailReads.length,
          5,
          reason: 'manual refresh cannot finish on a list-only read',
        );

        repository.listed = const [job];
        cycle.tick();
        await tester.pump();
        expect(cubit.state.conversation, isNull);
        expect(repository.forgotten, ['support']);
        expect(
          repository.detailReads.length,
          5,
          reason: 'the authoritative list lost admission',
        );
      } finally {
        await cubit.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );
  testWidgets(
    'R7 a pending translation can complete without reading history again',
    (tester) async {
      final sessions = _Sessions(), wire = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(wire, sessions);
      final repository = _ConversationRepository();
      final cubit = ConversationCubit(
        repository,
        sessions,
        refreshCycle: cycle,
      );
      try {
        cubit.startPolling();
        await tester.pump();
        await cubit.open('support');
        await tester.pump();
        wire.page(10);
        cycle.tick();
        await tester.pump();
        expect(repository.reads, 2);
        expect(cubit.state.translations, isEmpty);
        repository.translationReady = true;
        cycle.tick();
        await tester.pump();
        expect(repository.reads, 2);
        expect(cubit.state.translations['message'], 'Synthetic translation');
      } finally {
        await cubit.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );
  testWidgets(
    'R6 Support coalesces addressed changes and keeps control reads',
    (tester) async {
      final sessions = _Sessions(), wire = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(wire, sessions);
      final repository = _SupportRepository();
      var now = DateTime.utc(2026);
      final cubit = SupportCubit(
        repository,
        sessions,
        refreshCycle: cycle,
        now: () => now,
      );
      const contact = AddressedChange(
        type: 'operation:request_support',
        kind: 'contact',
        id: 'request',
      );
      const reply = AddressedChange(
        type: 'chat_message',
        kind: 'support',
        id: 'chat',
      );
      var sequence = 10;
      Future<void> tick([List<AddressedChange> signals = const []]) async {
        sequence += signals.length;
        wire.page(sequence, changes: signals);
        cycle.tick();
        await tester.pump();
      }

      try {
        cubit.startPolling();
        await tester.pump();
        expect(repository.reads, 1);
        await tick(); // Tail reconciliation.
        expect(repository.reads, 2);
        await tick();
        await tick([_preference]);
        expect((repository.reads, repository.checks), (2, 2));

        repository.policy = 'effective-without-event';
        await tick();
        expect(repository.reads, 3);
        expect(cubit.state.desk!.policyVersion, repository.policy);

        final delayed = Completer<Either<ConversationFailure, SupportDesk>>();
        repository.waiting = delayed;
        await tick([contact, reply]);
        expect(
          repository.reads,
          4,
          reason: 'one authoritative read per window',
        );
        await tick([reply]);
        expect(repository.reads, 4, reason: 'no overlapping Support reads');
        repository.waiting = null;
        delayed.complete(Right(repository.desk));
        await tester.pump();
        await tick();
        expect(
          repository.reads,
          5,
          reason: 'in-flight read cannot swallow an invalidation',
        );

        wire.next = const Left(AddressedRefreshFailure.network);
        cycle.tick();
        await tester.pump();
        expect(repository.reads, 6);
        now = now.add(addressedControlReadInterval);
        await tick();
        expect(repository.reads, 7, reason: 'same-admission restore control');

        repository.pending = true;
        await tick([contact]);
        expect(cubit.state.pending, isTrue);
        await tick();
        expect(
          repository.reads,
          9,
          reason: 'uncertain command bypasses quiet mode',
        );

        cubit.stopPolling();
        await tick([reply]);
        expect(repository.reads, 9);
        cubit.startPolling();
        await tester.pump();
        expect(repository.reads, 10);
        await cubit.refresh();
        expect(repository.reads, 11);

        final oldRole = Completer<Either<ConversationFailure, SupportDesk>>();
        repository.waiting = oldRole;
        unawaited(cubit.refresh());
        sessions.change(
          const CurrentIdentity('client', UserRole.master, 'Master'),
        );
        oldRole.complete(Right(repository.desk));
        await tester.pump();
        expect(cubit.state.desk, isNull);
        expect(cubit.state.failure, ConversationFailure.denied);
      } finally {
        await cubit.close();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  test('P01 R5 accepts only canonical generation cursors', () {
    expect(AddressedCursor.parse('g1.initial.0')?.wireValue, 'g1.initial.0');
    expect(
      AddressedCursor.parse('g1.$_generation.9007199254740991')?.sequence,
      9007199254740991,
    );
    for (final value in [
      null,
      '0',
      'g1',
      'g1.initial.01',
      'g1.initial.-1',
      'g1.initial.9007199254740992',
      'g1.$_generation.1\n',
    ]) {
      expect(AddressedCursor.parse(value), isNull);
    }
  });

  testWidgets(
    'R7 control reads are independent of a slow window; an equal-tail reset reconciles',
    (tester) async {
      final sessions = _Sessions(), wire = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(wire, sessions);
      final windows = <AddressedRefreshPulse>[],
          controls = <AddressedRefreshPulse>[];
      final stopControl = cycle.watch(
        controls.add,
        addressed: true,
        controlDue: () => true,
      );
      final stopWindow = cycle.watch(windows.add, addressed: true);
      try {
        final anchor = List.filled(64, 'a').join();
        final cursor = AddressedCursor('initial', 10, anchor: anchor);
        wire.next = Right(AddressedRefreshBatch(cursor, []));
        cycle.tick();
        await tester.pump();
        expect(windows.single.reconcile, isTrue);
        final pending =
            Completer<Either<AddressedRefreshFailure, AddressedRefreshBatch>>();
        wire.pending = pending;
        cycle.tick();
        await tester.pump();
        final received = controls.length;
        cycle.tick();
        await tester.pump();
        expect(controls.length, received + 1);
        expect(wire.calls, ['g1', cursor.wireValue]);
        final reset = AddressedCursor.parse(
          'g2r.initial.10.${List.filled(64, 'b').join()}',
        )!;
        pending.complete(Right(AddressedRefreshBatch(reset, [])));
        await tester.pump();
        expect(windows.last.reconcile, isTrue);
        expect(reset.wireValue.startsWith('g2.initial.10.'), isTrue);
      } finally {
        stopControl();
        stopWindow();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'P01 R5 periodic consumers require no addressed request or own timer',
    (tester) async {
      final sessions = _Sessions(),
          repository = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(repository, sessions);
      final pulses = <AddressedRefreshPulse>[];
      final stop = cycle.watch(pulses.add);
      try {
        await tester.pump(const Duration(seconds: 15));
        expect(pulses, isEmpty);
        cycle.tick();
        await tester.pump();
        cycle.tick();
        await tester.pump();
        expect(pulses.length, 2);
        expect(pulses.every((pulse) => pulse.periodic), isTrue);
        expect(repository.calls, isEmpty);
        stop();
        cycle.tick();
        await tester.pump();
        expect(pulses.length, 2);
      } finally {
        stop();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'P01 R5 one addressed result per tick; generation, failure and backlog reconcile',
    (tester) async {
      final sessions = _Sessions(),
          repository = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(repository, sessions);
      final pulses = <AddressedRefreshPulse>[];
      final periodic = <AddressedRefreshPulse>[];
      final stop = cycle.watch(pulses.add, addressed: true);
      final stopPeriodic = cycle.watch(periodic.add);
      try {
        repository.page(10);
        cycle.tick();
        await tester.pump();
        expect(repository.calls, ['g1']);
        expect(pulses.single.reconcile, isTrue);
        cycle.tick();
        await tester.pump();
        expect(repository.calls.last, 'g1.initial.10');
        expect(pulses.last.reconcile, isFalse);
        expect(pulses.last.changes, isEmpty);
        repository.next = const Left(AddressedRefreshFailure.network);
        cycle.tick();
        await tester.pump();
        expect(pulses.last.reconcile, isTrue);
        repository.page(11, changes: [_preference]);
        cycle.tick();
        await tester.pump();
        expect(repository.calls.last, 'g1.initial.10');
        expect(pulses.last.changes, [_preference]);
        expect(pulses.last.reconcile, isFalse);
        repository.page(511);
        cycle.tick();
        await tester.pump();
        expect(pulses.last.reconcile, isTrue);
        repository.page(511, generation: _generation);
        cycle.tick();
        await tester.pump();
        expect(pulses.last.reconcile, isTrue);
        repository.page(1, generation: _generation);
        cycle.tick();
        await tester.pump();
        expect(pulses.last.reconcile, isTrue);
        expect(pulses.length, 7);
        expect(periodic.length, 7);
        expect(periodic.every((pulse) => pulse.periodic), isTrue);
        expect(pulses.every((pulse) => !pulse.periodic), isTrue);
      } finally {
        stop();
        stopPeriodic();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );

  testWidgets(
    'P01 R5 late address response cannot cross session or route suspension',
    (tester) async {
      final sessions = _Sessions(),
          repository = FakeAddressedRefreshRepository();
      final cycle = AddressedRefreshCubit(repository, sessions);
      final pulses = <AddressedRefreshPulse>[];
      var stop = cycle.watch(pulses.add, addressed: true);
      try {
        final pending =
            Completer<Either<AddressedRefreshFailure, AddressedRefreshBatch>>();
        repository.pending = pending;
        cycle.tick();
        cycle.tick();
        await tester.pump();
        expect(repository.calls, ['g1']);
        stop();
        sessions.change(
          const CurrentIdentity('master', UserRole.master, 'Master'),
        );
        cycle.suspend();
        stop = cycle.watch(pulses.add, addressed: true);
        repository.pending = null;
        pending.complete(
          Right(
            AddressedRefreshBatch(
              const AddressedCursor('initial', 10),
              const [],
            ),
          ),
        );
        await tester.pump();
        expect(pulses, isEmpty);
        repository.page(20, generation: _generation);
        cycle.tick();
        await tester.pump();
        expect(repository.calls, ['g1', 'g1']);
        expect(pulses.single.epoch, sessions.epoch);
        expect(pulses.single.reconcile, isTrue);
      } finally {
        stop();
        await cycle.close();
        await sessions.controller.close();
      }
    },
  );
}
