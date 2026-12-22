import 'f5_visual_evidence.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/core/sync/presentation/addressed_refresh_cubit.dart';

import 'p01_r5_refresh_fixture.dart';

import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/core/session/presentation/session_lifecycle.dart';
import 'package:helpy_mobile/local_test_workbench.dart';
import 'package:helpy_mobile/core/user_feature_routes.dart';
import 'package:helpy_mobile/features/messaging/domain/conversation_repository.dart';
import 'package:helpy_mobile/features/messaging/presentation/conversation_cubit.dart';
import 'package:helpy_mobile/features/messaging/presentation/conversation_page.dart';
import 'package:helpy_mobile/features/messaging/presentation/support_cubit.dart';
import 'package:helpy_mobile/features/messaging/presentation/support_page.dart';
import 'package:helpy_mobile/features/notifications/domain/notification_read_repository.dart';
import 'package:helpy_mobile/features/notifications/presentation/notification_read_scope.dart';
import 'package:helpy_mobile/core/anchored_scroll_controller.dart';
import 'package:helpy_mobile/core/route_polling.dart';
import 'package:material_ui/material_ui.dart';

import 'f5_stand_fixture.dart';

class _Preference implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.en);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

class _Sessions implements SessionRepository {
  final controller = StreamController<CurrentIdentity?>.broadcast(sync: true);
  SessionFailure? refreshFailure;
  int refreshes = 0;
  @override
  CurrentIdentity? current = const CurrentIdentity(
    'client',
    UserRole.client,
    'Synthetic client',
  );
  @override
  int epoch = 0;
  @override
  Stream<CurrentIdentity?> get changes => controller.stream;
  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async {
    refreshes++;
    return refreshFailure != null
        ? Left(refreshFailure!)
        : current == null
        ? const Left(SessionFailure.denied)
        : Right(current!);
  }

  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async =>
      refreshFailure != null ? Left(refreshFailure!) : Right(current);
  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    current = null;
    epoch++;
    controller.add(null);
    return const Right(unit);
  }
}

DialogSummary _dialog(
  String id, {
  bool support = false,
  bool closed = false,
  bool photos = false,
}) => DialogSummary(
  id: id,
  support: support,
  mode: closed
      ? ConversationMode.closed
      : support
      ? ConversationMode.support
      : photos
      ? ConversationMode.working
      : ConversationMode.temporary,
  canSend: !closed,
  canPhoto: photos && !closed,
  canClose: support && !closed,
  canTerminate: !support && !closed,
  jobId: support ? null : 'job',
  masterId: support ? null : 'master',
  counterpartId: support ? null : 'master-identifier',
  counterpartName: support ? null : 'Synthetic master',
  jobLabels: support
      ? const {}
      : const {
          'en': 'Washing machine installation',
          'ru': 'Установка стиральной машины',
          'th': 'ติดตั้งเครื่องซักผ้า',
        },
);
const _message = ConversationMessage(
  id: 'message',
  original: 'Original message',
  originalLanguage: 'en',
  photoIds: [],
  at: 100,
  fromHelpy: false,
  mine: false,
);

class _Repository implements ConversationRepository {
  SupportDesk? supportSnapshot;
  Conversation? snapshot;
  ConversationFailure? supportFailure;
  ConversationFailure? dialogsFailure;
  ConversationFailure? supportReadFailure;
  String supportReason = '';
  String? supportSet;
  final supportPhotos = <String>[];
  int supportPhotoLimit = 5, supportPhotoCalls = 0;
  int supportReads = 0, dialogReads = 0;
  int? supportPhotoFailAt;
  bool supportPendingUpload = false;
  SelectedPhoto? supportLastSource;
  final contacts = <ContactRequest>[];
  final supportActions = <SupportAction>[];
  @override
  Future<Either<ConversationFailure, SupportDesk>> support() async {
    supportReads++;
    return supportReadFailure != null
        ? Left(supportReadFailure!)
        : Right(
            supportSnapshot ??
                SupportDesk(
                  requests: List.of(contacts),
                  photoLimit: supportPhotoLimit,
                  policyVersion: 'fixture',
                  reason: supportReason,
                  attachmentSetId: supportSet,
                  photoIds: List.of(supportPhotos),
                  pendingUpload: supportPendingUpload,
                ),
          );
  }

  @override
  Future<Either<ConversationFailure, Unit>> checkpointSupport(
    String reason,
  ) async {
    supportReason = reason;
    return const Right(unit);
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> applySupport(
    SupportAction action, {
    String reason = '',
    String? requestId,
    void Function(String operationId)? onPrepared,
  }) async {
    supportActions.add(action);
    onPrepared?.call('operation');
    if (supportFailure != null) return Left(supportFailure!);
    if (action == SupportAction.submit) {
      contacts.add(
        ContactRequest(
          id: 'contact',
          reason: reason,
          photoIds: List.of(supportPhotos),
          status: SupportRequestStatus.pending,
        ),
      );
      supportReason = '';
      supportSet = null;
      supportPhotos.clear();
    }
    if (action == SupportAction.cancel) {
      supportReason = '';
      supportSet = null;
      supportPhotos.clear();
    }
    if (action == SupportAction.prepareAttachments) supportSet = 'fixture-set';
    if (action == SupportAction.withdraw) {
      final request = contacts.single;
      contacts[0] = ContactRequest(
        id: request.id,
        reason: request.reason,
        photoIds: request.photoIds,
        status: SupportRequestStatus.withdrawn,
      );
    }
    return support();
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> attachSupportPhoto(
    SelectedPhoto? source,
  ) async {
    supportPhotoCalls++;
    supportLastSource = source;
    if (supportPhotoFailAt == supportPhotoCalls) {
      supportPendingUpload = true;
      return const Left(ConversationFailure.network);
    }
    supportPendingUpload = false;
    supportPhotos.add(
      supportPhotos.isEmpty
          ? 'fixture-photo'
          : 'fixture-photo-$supportPhotoCalls',
    );
    return support();
  }

  @override
  Future<Either<ConversationFailure, SupportDesk>> removeSupportPhoto(
    String id,
  ) async {
    supportPhotos.remove(id);
    return support();
  }

  List<DialogSummary> summaries = [
    _dialog('job-chat'),
    _dialog('support', support: true),
  ];
  List<ConversationMessage> messages = [_message];
  final drafts = <String, String>{};
  final draftPhotos = <String, List<String>>{};
  final applied = <ConversationAction>[];
  final translated = <String>[];
  final forgotten = <String>[];
  Completer<Either<ConversationFailure, String>>? translation;
  Completer<Either<ConversationFailure, Conversation>>? mutation, reading;
  Completer<Either<ConversationFailure, Uint8List>>? photoResult;
  Either<ConversationFailure, Uint8List> image = const Left(
    ConversationFailure.unavailable,
  );
  Conversation record(String id) => Conversation(
    dialog: summaries.firstWhere((item) => item.id == id),
    messages: messages,
    draft: drafts[id] ?? '',
    draftPhotoIds: draftPhotos[id] ?? const [],
  );
  @override
  Future<Either<ConversationFailure, List<DialogSummary>>> dialogs() async {
    dialogReads++;
    return dialogsFailure == null ? Right(summaries) : Left(dialogsFailure!);
  }

  @override
  ConversationReadCycle readCycle(String? chatId) => ConversationReadCycle(
    dialogs: dialogs(),
    selected: chatId == null ? null : read(chatId),
  );
  @override
  Future<Either<ConversationFailure, Conversation>> read(String chatId) async =>
      reading?.future ??
      Future.value(
        snapshot == null && !summaries.any((dialog) => dialog.id == chatId)
            ? const Left(ConversationFailure.denied)
            : Right(snapshot ?? record(chatId)),
      );
  @override
  Future<Either<ConversationFailure, Unit>> checkpoint(
    String chatId,
    String text,
  ) async {
    drafts[chatId] = text;
    return const Right(unit);
  }

  @override
  Future<Either<ConversationFailure, Unit>> forget(String chatId) async {
    forgotten.add(chatId);
    drafts.remove(chatId);
    return const Right(unit);
  }

  @override
  Future<Either<ConversationFailure, Uint8List>> photo(String photoId) async =>
      photoResult?.future ?? Future.value(image);
  @override
  Future<Either<ConversationFailure, Conversation>> attachPhoto(
    String chatId,
    SelectedPhoto? source,
  ) async {
    draftPhotos[chatId] = ['pending-photo'];
    return Right(record(chatId));
  }

  @override
  Future<Either<ConversationFailure, Conversation>> discardPhoto(
    String chatId,
  ) async {
    draftPhotos.remove(chatId);
    return Right(record(chatId));
  }

  @override
  Future<Either<ConversationFailure, Conversation>> apply(
    String chatId,
    ConversationAction action, {
    String text = '',
    List<String> photoIds = const [],
    void Function(String operationId)? onPrepared,
  }) async {
    applied.add(action);
    onPrepared?.call('operation');
    if (mutation != null) return mutation!.future;
    if (action == ConversationAction.closeSupport ||
        action == ConversationAction.terminateNegotiation) {
      summaries = summaries
          .map(
            (item) => item.id == chatId
                ? _dialog(chatId, support: item.support, closed: true)
                : item,
          )
          .toList();
    }
    if (action == ConversationAction.send) {
      messages = [
        ...messages,
        ConversationMessage(
          id: 'sent',
          original: text,
          originalLanguage: 'en',
          photoIds: List.of(photoIds),
          at: 101,
          fromHelpy: false,
          mine: true,
        ),
      ];
    }
    drafts.remove(chatId);
    draftPhotos.remove(chatId);
    return Right(record(chatId));
  }

  @override
  Future<Either<ConversationFailure, String>> translate(
    ConversationMessage message,
    String locale,
  ) {
    translated.add(locale);
    return translation?.future ??
        Future.value(Right('$locale:${message.original}'));
  }
}

class _HistoryReads implements NotificationReadRepository {
  NotificationReadSnapshot snapshot = NotificationReadSnapshot(
    unreadCount: 0,
    dialogs: {},
  );
  final acknowledged = <String>[];

  void incoming(String chatId, String id) {
    snapshot = NotificationReadSnapshot(
      unreadCount: 1,
      dialogs: {chatId: (count: 1, firstMessageId: id)},
      chatMessages: {id: false},
    );
  }

  @override
  Future<Either<ReadFailure, NotificationReadSnapshot>> read(
    ReadRequest request,
  ) async => Right(snapshot);

  @override
  Future<Either<ReadFailure, Unit>> markChat(
    String chatId,
    List<String> messageIds,
  ) async {
    final ids = messageIds.where((id) => snapshot.chatMessages[id] == false);
    acknowledged.addAll(ids);
    if (ids.isNotEmpty) {
      snapshot = NotificationReadSnapshot(
        unreadCount: 0,
        dialogs: {},
        chatMessages: {for (final id in ids) id: true},
      );
    }
    return const Right(unit);
  }

  @override
  Future<Either<ReadFailure, Unit>> markInbox({
    required List<String> eventIds,
    required List<String> inboxIds,
  }) async => const Right(unit);
}

class _Picker implements PhotoPicker {
  @override
  Future<Either<ConversationFailure, SelectedPhoto?>> pick() async =>
      Right(SelectedPhoto(syntheticImage(), 'image/png'));

  @override
  Stream<Either<ConversationFailure, SelectedPhoto>> pickMany(
    int limit,
  ) async* {
    if (limit > 0) {
      yield Right(SelectedPhoto(syntheticImage(), 'image/png'));
    }
  }
}

class _BatchPicker extends _Picker {
  _BatchPicker(this.count, {this.onOpened});
  final int count;
  final Future<void> Function()? onOpened;
  final requested = <int>[];
  int delivered = 0;
  bool released = false;

  @override
  Stream<Either<ConversationFailure, SelectedPhoto>> pickMany(
    int limit,
  ) async* {
    requested.add(limit);
    try {
      await onOpened?.call();
      for (var index = 0; index < count; index++) {
        delivered++;
        yield Right(SelectedPhoto(syntheticImage(), 'image/png'));
      }
    } finally {
      released = true;
    }
  }
}

Widget _supportSettings(
  _Repository repository,
  _Sessions sessions,
  LanguageCubit language,
  wire.FoundationCatalog catalog,
) => BlocProvider.value(
  value: language,
  child: EvidenceApp(
    home: Builder(
      builder: (context) => Scaffold(
        body: TextButton(
          key: const ValueKey('settings-support'),
          onPressed: () {
            final cubit = SupportCubit(
              repository,
              sessions,
              picker: _Picker(),
              pollInterval: const Duration(days: 1),
            );
            Navigator.of(context).push<void>(
              MaterialPageRoute(
                builder: (_) => SupportPage(catalog: catalog, cubit: cubit),
              ),
            );
          },
          child: const Text('Support from settings'),
        ),
      ),
    ),
  ),
);

Future<void> _openSupport(WidgetTester tester, {bool blocked = false}) async {
  await tester.tap(find.byKey(const ValueKey('settings-support')));
  await tester.pumpAndSettle();
  expect(
    find.byKey(const ValueKey('support-reason')),
    blocked ? findsNothing : findsOneWidget,
  );
  expect(find.byKey(const ValueKey('new-support-request')), findsNothing);
}

void main() {
  testWidgets('P01 R5 conversation and support consume only shared clock', (
    tester,
  ) async {
    final sessions = _Sessions(),
        repository = _Repository(),
        signals = FakeAddressedRefreshRepository();
    final cycle = AddressedRefreshCubit(signals, sessions);
    final conversation = ConversationCubit(
      repository,
      sessions,
      refreshCycle: cycle,
    );
    final support = SupportCubit(repository, sessions, refreshCycle: cycle);
    try {
      conversation.startPolling();
      support.startPolling();
      await tester.pump();
      expect(repository.dialogReads, 1);
      expect(repository.supportReads, 1);
      await tester.pump(const Duration(seconds: 15));
      expect(repository.dialogReads, 1);
      expect(repository.supportReads, 1);
      cycle.tick();
      await tester.pump();
      expect(repository.dialogReads, 2);
      expect(repository.supportReads, 2);
      expect(signals.calls, isEmpty);
      conversation.stopPolling();
      support.stopPolling();
      cycle.tick();
      await tester.pump();
      expect(repository.dialogReads, 2);
      expect(repository.supportReads, 2);
    } finally {
      await conversation.close();
      await support.close();
      await cycle.close();
      await sessions.controller.close();
    }
  });

  for (final support in [false, true]) {
    testWidgets(
      'P01 messaging repeated start is not a second read (support=$support)',
      (tester) async {
        final sessions = _Sessions(), repository = _Repository();
        final conversation = ConversationCubit(repository, sessions);
        final desk = SupportCubit(repository, sessions);
        final start = support ? desk.startPolling : conversation.startPolling;
        final stop = support ? desk.stopPolling : conversation.stopPolling;
        final refresh = support ? desk.refresh : conversation.refresh;
        int reads() =>
            support ? repository.supportReads : repository.dialogReads;
        try {
          start();
          await tester.pump();
          expect(reads(), 1);
          start();
          await tester.pump();
          expect(reads(), 1);
          await refresh();
          expect(reads(), 2);
          stop();
          start();
          await tester.pump();
          expect(reads(), 3);
          await tester.pump(const Duration(seconds: 5));
          expect(reads(), 4);
        } finally {
          await conversation.close();
          await desk.close();
          await sessions.controller.close();
        }
      },
    );
  }
  for (final support in [false, true]) {
    testWidgets(
      'P01 messaging foreground-only periodic reads (support=$support)',
      (tester) async {
        final repository = _Repository(),
            sessions = _Sessions(),
            language = LanguageCubit(_Preference());
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        int reads() =>
            support ? repository.supportReads : repository.dialogReads;
        final navigation = GlobalKey<NavigatorState>();
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: MaterialApp(
              navigatorKey: navigation,
              navigatorObservers: [featureRouteObserver],
              home: support
                  ? SupportPage(
                      catalog: catalog,
                      cubit: SupportCubit(repository, sessions),
                    )
                  : ConversationPage(
                      catalog: catalog,
                      cubit: ConversationCubit(repository, sessions),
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

        // Returning to a route while inactive must not rearm its timer.
        unawaited(
          navigation.currentState!.push<void>(
            MaterialPageRoute<void>(
              builder: (_) => const Scaffold(body: SizedBox.shrink()),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final covered = reads();
        await tester.pump(const Duration(seconds: 6));
        expect(reads(), covered);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        navigation.currentState!.pop();
        await tester.pump(const Duration(seconds: 11));
        expect(reads(), covered);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        expect(reads(), greaterThan(covered));
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  testWidgets(
    'P01 delayed initial chat cannot restart periodic reads while inactive',
    (tester) async {
      final repository = _Repository()..reading = Completer(),
          sessions = _Sessions(),
          language = LanguageCubit(_Preference()),
          cubit = ConversationCubit(repository, sessions);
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
            home: ConversationPage(
              catalog: catalog,
              cubit: cubit,
              direct: true,
              initialChatId: 'job-chat',
            ),
          ),
        ),
      );
      await tester.pump();
      expect(repository.dialogReads, 0);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      repository.reading!.complete(Right(repository.record('job-chat')));
      repository.reading = null;
      await tester.pump();
      expect(cubit.state.conversation?.dialog.id, 'job-chat');
      await tester.pump(const Duration(seconds: 11));
      expect(repository.dialogReads, 0);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(repository.dialogReads, greaterThan(0));
      expect(cubit.state.conversation?.dialog.id, 'job-chat');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
      await sessions.controller.close();
    },
  );
  for (final role in UserRole.values) {
    test(
      'R50 D04 $role list failure does not block authorized history or erase draft',
      () async {
        final repository = _Repository(),
            sessions = _Sessions()
              ..current = CurrentIdentity(
                role.name,
                role,
                'Synthetic participant',
              );
        final cubit = ConversationCubit(repository, sessions);
        await cubit.open('job-chat');
        cubit.edit('Retained draft');
        repository.dialogsFailure = ConversationFailure.network;
        repository.messages = [
          ...repository.messages,
          const ConversationMessage(
            id: 'incoming',
            original: 'New message',
            photoIds: [],
            at: 101,
            fromHelpy: false,
            mine: false,
          ),
        ];
        await cubit.refresh(background: true);
        expect(cubit.state.conversation!.messages.last.id, 'incoming');
        expect(cubit.state.draft, 'Retained draft');
        expect(cubit.state.readFailures, {
          'dialogs': ConversationFailure.network,
        });
        repository.dialogsFailure = null;
        await cubit.refresh(background: true);
        expect(cubit.state.readFailures, isEmpty);
        expect(cubit.state.draft, 'Retained draft');
        expect(repository.applied, isEmpty);
        await cubit.close();
        await sessions.controller.close();
      },
    );
    test(
      'R50 D04 $role polling restores initial failed open, Back cancels intent and denial clears it',
      () async {
        final repository = _Repository(),
            sessions = _Sessions()
              ..current = CurrentIdentity(
                role.name,
                role,
                'Synthetic participant',
              );
        final cubit = ConversationCubit(repository, sessions);
        repository.reading = Completer()
          ..complete(const Left(ConversationFailure.network));
        await cubit.open('job-chat');
        expect(cubit.state.conversation, isNull);
        expect(cubit.state.readFailures, {
          'chat_history': ConversationFailure.network,
        });
        repository.reading = null;
        await cubit.refresh(background: true);
        expect(cubit.state.conversation!.dialog.id, 'job-chat');
        expect(cubit.state.readFailures, isEmpty);
        cubit.leave();
        await cubit.refresh(background: true);
        expect(cubit.state.conversation, isNull);
        await cubit.open('job-chat');
        cubit.edit('Private draft');
        repository.reading = Completer()
          ..complete(const Left(ConversationFailure.denied));
        await cubit.refresh(background: true);
        expect(cubit.state.conversation, isNull);
        expect(cubit.state.draft, isEmpty);
        expect(repository.forgotten, contains('job-chat'));
        repository.reading = null;
        await cubit.refresh(background: true);
        expect(cubit.state.conversation, isNull);
        expect(repository.applied, isEmpty);
        await cubit.close();
        await sessions.controller.close();
      },
    );
  }
  for (final role in UserRole.values) {
    for (final count in [1, 2, 3, 4, 5]) {
      testWidgets('UI-06 submitted photo tiles $role/$count', (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(320, 820);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        final ids = List.generate(count, (index) => 'ui06-photo-$index');
        final repository = _Repository()..image = Right(syntheticImage());
        repository.contacts.add(
          ContactRequest(
            id: 'ui06-request',
            reason: 'Synthetic request',
            photoIds: ids,
            status: SupportRequestStatus.pending,
          ),
        );
        final sessions = _Sessions()
          ..current = CurrentIdentity(role.name, role, 'Synthetic participant');
        final language = LanguageCubit(_Preference());
        final cubit = SupportCubit(
          repository,
          sessions,
          pollInterval: const Duration(days: 1),
        );
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        await cubit.refresh();
        await cubit.apply(SupportAction.cancel);
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: SupportPage(catalog: catalog, cubit: cubit),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final tiles = find.byKey(const ValueKey('request-photos-ui06-request'));
        expect(tiles, findsOneWidget);
        final wrap = tester.widget<Wrap>(tiles);
        expect(wrap.children.length, count);
        expect(wrap.spacing, 8);
        expect(wrap.runSpacing, 8);
        void verifyGrid() {
          final width = tester.getSize(tiles).width;
          final dimension = ((width - 16) / 3).floorToDouble();
          final boxes = ids
              .map(
                (id) => tester.getRect(find.byKey(ValueKey('thumbnail-$id'))),
              )
              .toList();
          expect(width, greaterThanOrEqualTo(160));
          expect(dimension, greaterThanOrEqualTo(48));
          final withdraw = find.byKey(const ValueKey('withdraw-ui06-request'));
          expect(withdraw, findsOneWidget);
          expect(
            tester.getRect(withdraw).top,
            greaterThanOrEqualTo(tester.getRect(tiles).bottom),
          );
          for (var index = 0; index < count; index++) {
            expect(boxes[index].size, Size.square(dimension));
            expect(
              boxes[index].left,
              closeTo(boxes.first.left + (index % 3) * (dimension + 8), 0.01),
            );
            expect(
              boxes[index].top,
              closeTo(boxes.first.top + (index ~/ 3) * (dimension + 8), 0.01),
            );
            expect(
              boxes[index].right,
              lessThanOrEqualTo(tester.getRect(tiles).right + 0.01),
            );
          }
        }

        verifyGrid();
        final narrowSize = tester.getSize(
          find.byKey(ValueKey('thumbnail-${ids.first}')),
        );
        tester.view.physicalSize = const Size(420, 820);
        await tester.pumpAndSettle();
        verifyGrid();
        expect(
          tester.getSize(find.byKey(ValueKey('thumbnail-${ids.first}'))).width,
          greaterThan(narrowSize.width),
        );
        expect(
          find.descendant(of: tiles, matching: find.byIcon(Icons.close)),
          findsNothing,
        );
        if (count == 5) {
          for (final id in ids) {
            final tile = find.byKey(ValueKey('thumbnail-$id'));
            await tester.ensureVisible(tile);
            await tester.pumpAndSettle();
            await tester.tap(tile);
            await tester.pumpAndSettle();
            expect(
              find.byKey(const ValueKey('photo-viewer-image')),
              findsOneWidget,
            );
            expect(
              find.byKey(const ValueKey('photo-viewer-remove')),
              findsNothing,
            );
            await tester.tap(find.byType(CloseButton));
            await tester.pumpAndSettle();
            expect(cubit.state.desk!.requests.single.photoIds, ids);
          }
        }
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      });
    }
  }
  for (final role in UserRole.values) {
    test('UI-05 support batch uses remaining policy quota for $role', () async {
      final repository = _Repository()..supportPhotoLimit = 3;
      repository.supportPhotos.add('existing');
      final sessions = _Sessions()
        ..current = CurrentIdentity(role.name, role, 'Synthetic');
      final picker = _BatchPicker(2);
      final cubit = SupportCubit(repository, sessions, picker: picker);
      addTearDown(() async {
        await cubit.close();
        await sessions.controller.close();
      });
      await cubit.refresh();
      await cubit.addPhoto();
      expect(picker.requested, [2]);
      expect(picker.released, true);
      expect(repository.supportPhotoCalls, 2);
      expect(cubit.state.desk!.photoIds.length, 3);
      expect(cubit.state.desk!.photoIds.first, 'existing');
      expect(cubit.state.busy, false);
      expect(cubit.state.failure, isNull);
      expect(repository.contacts, isEmpty);
      await cubit.addPhoto();
      expect(picker.requested, [2]);
      expect(repository.supportPhotoCalls, 2);
    });
  }
  test('UI-05 support cancellation does not upload or submit', () async {
    final repository = _Repository(),
        sessions = _Sessions(),
        picker = _BatchPicker(0);
    final cubit = SupportCubit(repository, sessions, picker: picker);
    addTearDown(() async {
      await cubit.close();
      await sessions.controller.close();
    });
    await cubit.refresh();
    await cubit.addPhoto();
    expect(picker.requested, [5]);
    expect(picker.released, true);
    expect(repository.supportPhotoCalls, 0);
    expect(repository.contacts, isEmpty);
    expect(cubit.state.busy, false);
    expect(cubit.state.failure, isNull);
  });
  test(
    'UI-05 batch stops on failed upload and retries only the journaled photo',
    () async {
      final repository = _Repository()..supportPhotoFailAt = 2;
      final sessions = _Sessions(), picker = _BatchPicker(3);
      final cubit = SupportCubit(repository, sessions, picker: picker);
      addTearDown(() async {
        await cubit.close();
        await sessions.controller.close();
      });
      await cubit.refresh();
      await cubit.addPhoto();
      expect(repository.supportPhotoCalls, 2);
      expect(picker.delivered, 2);
      expect(picker.released, true);
      expect(cubit.state.desk!.photoIds, ['fixture-photo']);
      expect(cubit.state.desk!.pendingUpload, true);
      expect(cubit.state.failure, ConversationFailure.network);
      expect(cubit.state.busy, false);
      await cubit.addPhoto(retry: true);
      expect(picker.requested, [5]);
      expect(repository.supportPhotoCalls, 3);
      expect(repository.supportLastSource, isNull);
      expect(cubit.state.desk!.pendingUpload, false);
      expect(cubit.state.desk!.photoIds.length, 2);
      expect(cubit.state.failure, isNull);
    },
  );
  test(
    'UI-05 current support policy is rechecked after returning from Android',
    () async {
      final repository = _Repository(), sessions = _Sessions();
      final picker = _BatchPicker(
        3,
        onOpened: () async {
          repository.supportPhotoLimit = 1;
        },
      );
      final cubit = SupportCubit(repository, sessions, picker: picker);
      addTearDown(() async {
        await cubit.close();
        await sessions.controller.close();
      });
      await cubit.refresh();
      await cubit.addPhoto();
      expect(picker.requested, [5]);
      expect(picker.released, true);
      expect(repository.supportPhotoCalls, 1);
      expect(cubit.state.desk!.photoIds.length, 1);
      expect(cubit.state.failure, ConversationFailure.invalidPhoto);
    },
  );
  test('UI-05 sign-out while Android picker is open cannot upload to a new session', () async {
    final repository = _Repository(), sessions = _Sessions();
    final picker = _BatchPicker(
      2,
      onOpened: () async {
        await sessions.signOut();
      },
    );
    final cubit = SupportCubit(repository, sessions, picker: picker);
    addTearDown(() async {
      await cubit.close();
      await sessions.controller.close();
    });
    await cubit.refresh();
    await cubit.addPhoto();
    expect(picker.released, true);
    expect(repository.supportPhotoCalls, 0);
    expect(cubit.state.desk, isNull);
    expect(cubit.state.failure, ConversationFailure.denied);
  });
  for (final role in UserRole.values) {
    testWidgets(
      'PASS5 RES-02 source task photos are separate, reauthorized and draft-safe for $role',
      (tester) async {
        final repository = _Repository(),
            sessions = _Sessions(),
            language = LanguageCubit(_Preference());
        sessions.current = CurrentIdentity(
          role.name,
          role,
          'Synthetic participant',
        );
        repository.image = Right(syntheticImage());
        repository.snapshot = Conversation(
          dialog: _dialog('job-chat'),
          messages: const [],
          draft: 'Permitted draft',
          jobPhotoIds: const ['source-one', 'source-two'],
        );
        final cubit = ConversationCubit(repository, sessions);
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        await cubit.open('job-chat');
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ConversationPage(catalog: catalog, cubit: cubit),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('job-scope-photos')), findsOneWidget);
        final toggle = find.byKey(const ValueKey('toggle-job-scope-photos'));
        expect(cubit.state.jobPhotosExpanded, false);
        expect(
          find.byKey(const ValueKey('view-photo-source-one')),
          findsNothing,
        );
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(cubit.state.jobPhotosExpanded, true);
        expect(cubit.state.conversation!.messages, isEmpty);
        expect(cubit.state.conversation!.dialog.canPhoto, false);
        for (final locale in wire.Language.values) {
          await language.select(locale);
          await tester.pumpAndSettle();
          expect(
            find.text(catalog.ui(locale, wire.UiKey.jobScopePhotos)),
            findsOneWidget,
          );
        }
        for (final id in ['source-one', 'source-two']) {
          await tester.tap(find.byKey(ValueKey('view-photo-$id')));
          await tester.pumpAndSettle();
          expect(
            find.descendant(
              of: find.byType(Dialog),
              matching: find.byType(Image),
            ),
            findsOneWidget,
          );
          await tester.tap(find.byType(CloseButton));
          await tester.pumpAndSettle();
          expect(cubit.state.draft, 'Permitted draft');
        }
        repository.image = const Left(ConversationFailure.denied);
        await tester.tap(find.byKey(const ValueKey('view-photo-source-one')));
        await tester.pumpAndSettle();
        expect(cubit.state.photos.containsKey('source-one'), false);
        expect(cubit.state.photos.containsKey('source-two'), true);
        expect(
          find.descendant(
            of: find.byType(Dialog),
            matching: find.byType(Image),
          ),
          findsNothing,
        );
        expect(sessions.current?.role, role);
        expect(cubit.state.draft, 'Permitted draft');
        await tester.tap(find.byType(CloseButton));
        await tester.pumpAndSettle();
        repository.image = Right(syntheticImage());
        await cubit.loadPhoto('source-one');
        await tester.pumpAndSettle();
        expect(cubit.state.photos.containsKey('source-one'), true);
        repository.snapshot = Conversation(
          dialog: _dialog('job-chat', closed: true),
          messages: const [],
          draft: 'Permitted draft',
          jobPhotosDenied: true,
        );
        await cubit.refresh();
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('job-scope-photos-denied')),
          findsOneWidget,
        );
        expect(cubit.state.photos, isEmpty);
        expect(cubit.state.jobPhotosExpanded, false);
        expect(toggle, findsNothing);
        expect(repository.applied, isEmpty);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  for (final role in UserRole.values) {
    for (final count in [1, 2, 3, 4, 5, 17]) {
      testWidgets('UI-19 three-column source grid $role/$count', (
        tester,
      ) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(375, 833);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetViewInsets);
        final ids = List.generate(count, (index) => 'ui19-source-$index');
        final repository = _Repository()..image = Right(syntheticImage());
        final sessions = _Sessions()
          ..current = CurrentIdentity(role.name, role, 'Synthetic participant');
        final language = LanguageCubit(_Preference());
        repository.snapshot = Conversation(
          dialog: _dialog('job-chat'),
          messages: const [_message],
          draft: 'Permitted draft',
          jobPhotoIds: ids,
        );
        final cubit = ConversationCubit(
          repository,
          sessions,
          pollInterval: const Duration(days: 1),
        );
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        await cubit.open('job-chat');
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: ConversationPage(catalog: catalog, cubit: cubit),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final toggle = find.byKey(const ValueKey('toggle-job-scope-photos'));
        final grid = find.descendant(
          of: find.byKey(const ValueKey('job-scope-grid-job-chat')),
          matching: find.byType(GridView),
        );
        final composer = find.byKey(const ValueKey('conversation-draft'));
        Finder tile(int index) =>
            find.byKey(ValueKey('view-photo-${ids[index]}'));
        expect(grid, findsNothing);
        for (final locale in wire.Language.values) {
          await language.select(locale);
          await tester.pumpAndSettle();
          expect(
            find.text(
              '${catalog.ui(locale, wire.UiKey.jobScopePhotos)} ($count)',
            ),
            findsOneWidget,
          );
        }
        expect(cubit.state.photos, isEmpty);
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        final view = tester.widget<GridView>(grid);
        expect(view.scrollDirection, Axis.vertical);
        expect(
          (view.gridDelegate as SliverGridDelegateWithFixedCrossAxisCount)
              .crossAxisCount,
          3,
        );
        final first = tester.getRect(tile(0));
        for (var index = 0; index < count && index < 3; index++) {
          final rect = tester.getRect(tile(index));
          expect(rect.top, closeTo(first.top, 0.01));
          expect(
            rect.left,
            closeTo(first.left + index * (first.width + 8), 0.01),
          );
          expect(
            rect.right,
            lessThanOrEqualTo(tester.getRect(grid).right + 0.01),
          );
          expect(rect.width, closeTo(rect.height, 0.01));
        }
        if (count >= 4) {
          final secondRow = tester.getRect(tile(3));
          expect(secondRow.left, closeTo(first.left, 0.01));
          expect(secondRow.top, closeTo(first.bottom + 8, 0.01));
          if (count >= 5) {
            expect(tester.getRect(tile(4)).top, closeTo(secondRow.top, 0.01));
          }
        }
        expect(composer.hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
        if (count > 5) {
          final scrollable = find.descendant(
            of: grid,
            matching: find.byType(Scrollable),
          );
          await tester.scrollUntilVisible(
            tile(count - 1),
            100,
            scrollable: scrollable,
          );
          await tester.pumpAndSettle();
          expect(tile(count - 1).hitTestable(), findsOneWidget);
          await tester.tap(tile(count - 1));
          await tester.pumpAndSettle();
          expect(
            find.descendant(
              of: find.byType(Dialog),
              matching: find.byType(Image),
            ),
            findsOneWidget,
          );
          await tester.tap(find.byType(CloseButton));
          await tester.pumpAndSettle();
        }
        await cubit.refresh();
        await tester.pumpAndSettle();
        expect(cubit.state.jobPhotosExpanded, true);
        for (final size in [const Size(320, 480), const Size(833, 375)]) {
          tester.view.physicalSize = size;
          await tester.pumpAndSettle();
          expect(composer.hitTestable(), findsOneWidget);
          expect(tester.takeException(), isNull);
        }
        tester.view.physicalSize = const Size(375, 833);
        tester.view.viewInsets = const FakeViewPadding(bottom: 320);
        await tester.pumpAndSettle();
        expect(composer.hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
        tester.view.resetViewInsets();
        await tester.pumpAndSettle();
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(grid, findsNothing);
        expect(cubit.state.draft, 'Permitted draft');
        expect(cubit.state.conversation!.messages.single.id, _message.id);
        expect(repository.applied, isEmpty);
        // A new conversation starts collapsed and has no carried-over photos.
        await cubit.open('job-chat');
        await tester.pumpAndSettle();
        expect(cubit.state.jobPhotosExpanded, false);
        expect(grid, findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      });
    }
  }
  test('PASS5 RES-02 a late source photo cannot cross a leave/reopen generation of the same chat', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.snapshot = Conversation(
      dialog: _dialog('job-chat'),
      messages: const [],
      draft: '',
      jobPhotoIds: const ['source'],
    );
    repository.photoResult = Completer();
    final cubit = ConversationCubit(repository, sessions);
    await cubit.open('job-chat');
    final pending = cubit.loadPhoto('source');
    cubit.leave();
    await cubit.open('job-chat');
    repository.photoResult!.complete(Right(syntheticImage()));
    await pending;
    expect(cubit.state.photos, isEmpty);
    expect(cubit.state.loadingPhotos, isEmpty);
    await cubit.close();
    await sessions.controller.close();
  });
  for (final supportPage in [false, true]) {
    testWidgets(
      'R79 RE20/34 cached photo reopening reauthorizes before display (support=$supportPage)',
      (tester) async {
        final repository = _Repository(), sessions = _Sessions();
        final language = LanguageCubit(_Preference());
        final conversation = ConversationCubit(repository, sessions);
        final support = SupportCubit(repository, sessions);
        repository.image = Right(syntheticImage());
        repository.supportPhotos.add('photo');
        repository.messages = [
          const ConversationMessage(
            id: 'photo-message',
            original: '',
            originalLanguage: null,
            photoIds: ['photo'],
            at: 100,
            fromHelpy: false,
            mine: false,
          ),
        ];
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        if (!supportPage) await conversation.open('job-chat');
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: EvidenceApp(
              home: supportPage
                  ? SupportPage(catalog: catalog, cubit: support)
                  : ConversationPage(catalog: catalog, cubit: conversation),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final thumbnail = find.byKey(
          ValueKey(supportPage ? 'thumbnail-photo' : 'view-photo-photo'),
        );
        final viewer = find.descendant(
          of: find.byType(Dialog),
          matching: find.byType(Image),
        );
        await tester.tap(thumbnail);
        await tester.pumpAndSettle();
        expect(viewer, findsOneWidget);
        await tester.tap(find.byType(CloseButton));
        await tester.pumpAndSettle();
        if (supportPage) {
          support.edit('Independent draft');
        } else {
          conversation.edit('Independent draft');
        }
        await tester.pumpAndSettle();
        for (final failure in [
          ConversationFailure.denied,
          ConversationFailure.unavailable,
        ]) {
          repository.photoResult = Completer();
          await tester.tap(thumbnail);
          await tester.pump();
          expect(
            supportPage ? support.state.photos : conversation.state.photos,
            isEmpty,
          );
          expect(viewer, findsNothing);
          repository.photoResult!.complete(Left(failure));
          await tester.pumpAndSettle();
          expect(viewer, findsNothing);
          expect(sessions.current, isNotNull);
          expect(
            supportPage ? support.state.reason : conversation.state.draft,
            'Independent draft',
          );
          if (!supportPage) {
            expect(
              find.text(
                catalog.ui(
                  wire.Language.en,
                  failure == ConversationFailure.denied
                      ? wire.UiKey.accessDenied
                      : wire.UiKey.loadFailed,
                ),
              ),
              findsWidgets,
            );
            await tester.tap(find.byType(CloseButton));
            await tester.pumpAndSettle();
          }
          repository.photoResult = null;
          if (supportPage) {
            await support.loadPhoto('photo');
          } else {
            await conversation.loadPhoto('photo');
          }
          await tester.pumpAndSettle();
          expect(
            supportPage ? support.state.photos : conversation.state.photos,
            contains('photo'),
          );
        }
        repository.photoResult = Completer();
        await tester.tap(thumbnail);
        await tester.pump();
        await sessions.signOut();
        repository.photoResult!.complete(Right(syntheticImage()));
        await tester.pumpAndSettle();
        expect(
          supportPage ? support.state.photos : conversation.state.photos,
          isEmpty,
        );
        expect(viewer, findsNothing);
        expect(repository.applied, isEmpty);
        expect(repository.supportActions, isEmpty);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        if (supportPage) {
          await conversation.close();
        } else {
          await support.close();
        }
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  for (final poll in [false, true]) {
    for (final action in [
      ConversationAction.send,
      ConversationAction.closeSupport,
      ConversationAction.terminateNegotiation,
    ]) {
      test(
        'R79 resume first failure before pending is observed reconciles $action (poll=$poll)',
        () async {
          final repository = _Repository(), sessions = _Sessions();
          final cubit = ConversationCubit(repository, sessions);
          await cubit.open('support');
          cubit.edit('Original intent');
          await pumpEventQueue();
          repository.mutation = Completer()
            ..complete(const Left(ConversationFailure.unknownOutcome));
          await cubit.apply(action);
          expect(cubit.state.pending, true);
          expect(cubit.state.conversation!.pendingOperation, isNull);
          repository.snapshot = Conversation(
            dialog: _dialog(
              'support',
              support: true,
              closed: action != ConversationAction.send,
            ),
            messages: const [],
            draft: '',
            confirmedOperation: 'operation',
          );
          if (poll) {
            await cubit.refresh(background: true);
          } else {
            await cubit.apply(ConversationAction.retry);
          }
          expect(cubit.state.pending, false);
          expect(cubit.state.failure, isNull);
          expect(cubit.state.completedAction, action);
          expect(cubit.state.completionRevision, 1);
          expect(cubit.state.draft, isEmpty);
          expect(repository.applied, [action]);
          await cubit.refresh(background: true);
          expect(cubit.state.completionRevision, 1);
          await cubit.close();
          await sessions.controller.close();
        },
      );
    }
    for (final action in [SupportAction.submit, SupportAction.cancel]) {
      test(
        'R79 resume first support failure keeps its exact operation for $action (poll=$poll)',
        () async {
          final repository = _Repository(), sessions = _Sessions();
          final cubit = SupportCubit(repository, sessions);
          await cubit.refresh();
          cubit.edit('Original intent');
          await pumpEventQueue();
          repository.supportFailure = ConversationFailure.unknownOutcome;
          await cubit.apply(action);
          repository.supportSnapshot = const SupportDesk(
            requests: [],
            photoLimit: 5,
            policyVersion: 'v',
            reason: '',
            confirmedOperation: 'operation',
          );
          if (poll) {
            await cubit.refresh(background: true);
          } else {
            await cubit.apply(SupportAction.retry);
          }
          expect(cubit.state.pending, false);
          expect(cubit.state.form, false);
          expect(
            cubit.state.submissionRevision,
            action == SupportAction.submit ? 1 : 0,
          );
          await cubit.refresh(background: true);
          expect(
            cubit.state.submissionRevision,
            action == SupportAction.submit ? 1 : 0,
          );
          expect(cubit.state.failure, isNull);
          expect(cubit.state.reason, isEmpty);
          expect(repository.supportActions, [action]);
          await cubit.close();
          await sessions.controller.close();
        },
      );
    }
  }
  test('R79 resume open authorized photo stays inside the bounded cache until release or denial', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.messages = [
      const ConversationMessage(
        id: 'media',
        original: '',
        photoIds: ['first', 'second'],
        at: 1,
        fromHelpy: false,
        mine: false,
      ),
    ];
    repository.supportSnapshot = const SupportDesk(
      requests: [],
      photoLimit: 5,
      policyVersion: 'v',
      reason: '',
      photoIds: ['first', 'second'],
    );
    repository.image = Right(Uint8List(5 * 1024 * 1024));
    final conversation = ConversationCubit(repository, sessions),
        support = SupportCubit(repository, sessions);
    await conversation.open('job-chat');
    await support.refresh();
    conversation.viewingPhoto = support.viewingPhoto = 'first';
    await conversation.loadPhoto('first');
    await support.loadPhoto('first');
    await conversation.loadPhoto('second');
    await support.loadPhoto('second');
    expect(conversation.state.photos.keys, ['first']);
    expect(support.state.photos.keys, ['first']);
    expect(conversation.state.deniedPhotos, isEmpty);
    expect(support.state.deniedPhotos, isEmpty);
    repository.image = const Left(ConversationFailure.timeout);
    await conversation.loadPhoto('first');
    await support.loadPhoto('first');
    expect(conversation.state.deniedPhotos, isEmpty);
    expect(support.state.deniedPhotos, isEmpty);
    repository.image = const Left(ConversationFailure.denied);
    await conversation.loadPhoto('first');
    await support.loadPhoto('first');
    expect(conversation.state.photos, isEmpty);
    expect(support.state.photos, isEmpty);
    expect(conversation.state.deniedPhotos, {'first'});
    expect(support.state.deniedPhotos, {'first'});
    repository.image = Right(Uint8List(5 * 1024 * 1024));
    await conversation.loadPhoto('first');
    await support.loadPhoto('first');
    expect(conversation.state.deniedPhotos, isEmpty);
    expect(support.state.deniedPhotos, isEmpty);
    conversation.viewingPhoto = support.viewingPhoto = null;
    await conversation.loadPhoto('second');
    await support.loadPhoto('second');
    expect(conversation.state.photos.keys, ['second']);
    expect(support.state.photos.keys, ['second']);
    await conversation.close();
    await support.close();
    await sessions.controller.close();
  });
  for (final confirmed in [false, true]) {
    test(
      'R79 resume poll reconciles only the exact support operation ($confirmed)',
      () async {
        final repository = _Repository(), sessions = _Sessions();
        final cubit = SupportCubit(repository, sessions);
        await cubit.refresh();
        cubit.edit('Original form');
        await pumpEventQueue();
        repository.supportFailure = ConversationFailure.unknownOutcome;
        await cubit.apply(SupportAction.submit);
        repository.supportSnapshot = const SupportDesk(
          requests: [],
          photoLimit: 5,
          policyVersion: 'v',
          reason: 'Original form',
          pendingOperation: 'operation',
          pendingAction: SupportAction.submit,
        );
        await cubit.refresh(background: true);
        repository.supportSnapshot = SupportDesk(
          requests: const [],
          photoLimit: 5,
          policyVersion: 'v',
          reason: '',
          confirmedOperation: confirmed ? 'operation' : 'older-operation',
        );
        await cubit.refresh(background: true);
        expect(cubit.state.pending, !confirmed);
        expect(cubit.state.form, !confirmed);
        expect(cubit.state.submissionRevision, confirmed ? 1 : 0);
        expect(cubit.state.reason, confirmed ? '' : 'Original form');
        expect(repository.supportActions, [SupportAction.submit]);
        if (confirmed) {
          cubit.openForm();
          cubit.edit('Independent next form');
          await pumpEventQueue();
          await cubit.refresh(background: true);
          expect(cubit.state.reason, 'Independent next form');
          expect(cubit.state.form, true);
        }
        await cubit.close();
        await sessions.controller.close();
      },
    );
  }
  test('R79 resume unrelated media, translation and edits do not clear a read failure', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.messages = [
      const ConversationMessage(
        id: 'message',
        original: 'Original message',
        originalLanguage: 'en',
        photoIds: ['photo'],
        at: 1,
        fromHelpy: false,
        mine: false,
      ),
    ];
    repository.translation = Completer();
    repository.photoResult = Completer();
    final conversation = ConversationCubit(repository, sessions);
    conversation.language('ru');
    await conversation.open('job-chat');
    final photo = conversation.loadPhoto('photo');
    repository.dialogsFailure = ConversationFailure.network;
    await conversation.refresh();
    repository.photoResult!.complete(Right(syntheticImage()));
    await photo;
    expect(conversation.state.photos['photo'], isNotNull);
    expect(conversation.state.failure, ConversationFailure.network);
    repository.translation!.complete(const Right('Allowed late translation'));
    await pumpEventQueue();
    expect(
      conversation.state.translations['message'],
      'Allowed late translation',
    );
    expect(conversation.state.failure, ConversationFailure.network);
    conversation.edit('Independent text');
    expect(conversation.state.failure, ConversationFailure.network);
    repository.dialogsFailure = null;
    await conversation.refresh();
    expect(conversation.state.failure, isNull);
    repository.supportSnapshot = const SupportDesk(
      requests: [],
      photoLimit: 5,
      policyVersion: 'v',
      reason: '',
      photoIds: ['support-photo'],
    );
    repository.photoResult = Completer();
    final support = SupportCubit(repository, sessions);
    await support.refresh();
    final supportPhoto = support.loadPhoto('support-photo');
    repository.supportReadFailure = ConversationFailure.timeout;
    await support.refresh();
    repository.photoResult!.complete(Right(syntheticImage()));
    await supportPhoto;
    expect(support.state.photos['support-photo'], isNotNull);
    expect(support.state.failure, ConversationFailure.timeout);
    support.edit('Independent support text');
    await pumpEventQueue();
    expect(support.state.failure, ConversationFailure.timeout);
    repository.supportReadFailure = null;
    await support.refresh();
    expect(support.state.failure, isNull);
    await support.close();
    await conversation.close();
    await sessions.controller.close();
  });
  test('R79 RE34 denied message, upload and individual support operations retain unrelated authorized drafts', () async {
    final repository = _Repository(), sessions = _Sessions();
    final conversation = ConversationCubit(repository, sessions);
    await conversation.open('job-chat');
    conversation.edit('Unrelated text');
    await pumpEventQueue();
    repository.mutation = Completer()
      ..complete(const Left(ConversationFailure.denied));
    await conversation.apply(ConversationAction.send);
    expect(conversation.state.conversation?.dialog.id, 'job-chat');
    expect(conversation.state.draft, 'Unrelated text');
    expect(conversation.state.failure, ConversationFailure.denied);
    expect(conversation.state.busy, false);
    final support = SupportCubit(repository, sessions);
    await support.refresh();
    support.edit('Independent support form');
    await pumpEventQueue();
    repository.supportFailure = ConversationFailure.denied;
    await support.apply(
      SupportAction.withdraw,
      requestId: 'unavailable-request',
    );
    expect(support.state.desk, isNotNull);
    expect(support.state.reason, 'Independent support form');
    expect(support.state.form, true);
    expect(support.state.failure, ConversationFailure.denied);
    expect(sessions.current, isNotNull);
    await conversation.close();
    await support.close();
    await sessions.controller.close();
  });
  for (final action in [SupportAction.submit, SupportAction.cancel]) {
    for (final confirmed in [false, true]) {
      test(
        'R79 RE04 reconciled $action needs its exact confirmation ($confirmed)',
        () async {
          final repository = _Repository(), sessions = _Sessions();
          repository.supportSnapshot = SupportDesk(
            requests: const [],
            photoLimit: 5,
            policyVersion: 'v',
            reason: 'Original draft',
            pendingOperation: 'operation',
            pendingAction: action,
          );
          final cubit = SupportCubit(repository, sessions);
          await cubit.refresh();
          repository.supportSnapshot = SupportDesk(
            requests: const [],
            photoLimit: 5,
            policyVersion: 'v',
            reason: '',
            confirmedOperation: confirmed ? 'operation' : null,
          );
          await cubit.apply(SupportAction.retry);
          expect(repository.supportActions, isEmpty);
          expect(cubit.state.form, !confirmed);
          expect(cubit.state.reason, confirmed ? '' : 'Original draft');
          expect(
            cubit.state.failure,
            confirmed ? null : ConversationFailure.conflict,
          );
          if (confirmed) {
            cubit.openForm();
            cubit.edit('New unrelated draft');
            await pumpEventQueue();
            await cubit.apply(SupportAction.retry);
            expect(cubit.state.form, true);
            expect(cubit.state.reason, 'New unrelated draft');
          }
          await cubit.close();
          await sessions.controller.close();
        },
      );
    }
  }
  for (final action in [
    ConversationAction.send,
    ConversationAction.closeSupport,
    ConversationAction.terminateNegotiation,
  ]) {
    for (final confirmed in [false, true]) {
      test(
        'R79 RE15/21 reconciled $action completes once only with exact confirmation ($confirmed)',
        () async {
          final repository = _Repository(), sessions = _Sessions();
          repository.snapshot = Conversation(
            dialog: _dialog('support', support: true),
            messages: const [],
            draft: 'Original draft',
            pendingOperation: 'operation',
            pendingAction: action,
          );
          final cubit = ConversationCubit(repository, sessions);
          await cubit.open('support');
          repository.snapshot = Conversation(
            dialog: _dialog(
              'support',
              support: true,
              closed: action != ConversationAction.send,
            ),
            messages: const [],
            draft: '',
            confirmedOperation: confirmed ? 'operation' : null,
          );
          await cubit.apply(ConversationAction.retry);
          expect(repository.applied, isEmpty);
          expect(cubit.state.completionRevision, confirmed ? 1 : 0);
          expect(cubit.state.completedAction, confirmed ? action : null);
          expect(cubit.state.draft, confirmed ? '' : 'Original draft');
          expect(
            cubit.state.failure,
            confirmed ? null : ConversationFailure.conflict,
          );
          await cubit.close();
          await sessions.controller.close();
        },
      );
    }
  }
  test('R79 RE34 denied message translation preserves a reauthorized chat and draft, but a revoked chat is purged', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.translation = Completer();
    final cubit = ConversationCubit(repository, sessions);
    cubit.language('ru');
    await cubit.open('job-chat');
    cubit.edit('Unrelated text');
    repository.translation!.complete(const Left(ConversationFailure.denied));
    await pumpEventQueue();
    expect(cubit.state.conversation?.dialog.id, 'job-chat');
    expect(cubit.state.draft, 'Unrelated text');
    expect(cubit.state.translationFailures, {'message'});
    expect(sessions.current, isNotNull);
    repository.translation = Completer();
    repository.reading = Completer()
      ..complete(const Left(ConversationFailure.denied));
    cubit.retryTranslation('message');
    repository.translation!.complete(const Left(ConversationFailure.denied));
    await pumpEventQueue();
    expect(cubit.state.conversation, isNull);
    expect(cubit.state.draft, isEmpty);
    expect(repository.forgotten, ['job-chat']);
    expect(sessions.current, isNotNull);
    await cubit.close();
    await sessions.controller.close();
  });
  testWidgets(
    'R60 D11 public routes remain usable after a failed sign-in, and deferred chat opening cannot cross identity epochs',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Repository()..reading = Completer(),
          language = LanguageCubit(_Preference()),
          sessionCubit = SessionCubit(sessions),
          catalog = wire.FoundationCatalog.fromJson(
            jsonDecode(
              File('../../packages/contracts/lib/src/catalog.json')
                  .readAsStringSync(),
            ),
          ),
          cubit = ConversationCubit(repository, sessions);
      final routes = UserFeatureRoutes(
        catalog: catalog,
        sessions: sessionCubit,
        conversationCubit: () => cubit,
        supportCubit: () => throw UnimplementedError(),
        activityCubit: () => throw UnimplementedError(),
      );
      final key = GlobalKey<NavigatorState>();
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: MaterialApp(
            navigatorKey: key,
            builder: (context, child) => SessionLifecycle(
              sessions: sessionCubit,
              catalog: catalog,
              child: child!,
            ),
            home: Builder(
              builder: (context) => Scaffold(
                body: TextButton(
                  key: const ValueKey('public-action'),
                  onPressed: () {},
                  child: const Text('Public route'),
                ),
              ),
            ),
          ),
        ),
      );
      final pending = routes.chat(key.currentContext!, 'job-chat');
      await tester.pump();
      await sessions.signOut();
      repository.reading!.complete(Right(repository.record('job-chat')));
      await tester.pumpAndSettle();
      await pending;
      expect(find.byType(ConversationPage), findsNothing);
      expect(cubit.isClosed, true);
      sessions.refreshFailure = SessionFailure.network;
      await sessionCubit.revalidate();
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('public-action')).hitTestable(),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await sessionCubit.close();
      await language.close();
      await sessions.controller.close();
    },
  );
  testWidgets(
    'R60 D14 Support resume and three polling cycles preserve live form, caret, attachment and explicit pending state',
    (tester) async {
      final sessions = _Sessions(),
          repository = _Repository(),
          language = LanguageCubit(_Preference()),
          cubit = SupportCubit(repository, sessions, picker: _Picker()),
          catalog = wire.FoundationCatalog.fromJson(
            jsonDecode(
              File('../../packages/contracts/lib/src/catalog.json')
                  .readAsStringSync(),
            ),
          );
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: MaterialApp(
            home: SupportPage(catalog: catalog, cubit: cubit),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('support-reason')),
        'Retained support draft',
      );
      await tester.pumpAndSettle();
      final controller = tester
          .widget<TextField>(find.byKey(const ValueKey('support-reason')))
          .controller!;
      controller.selection = const TextSelection(
        baseOffset: 2,
        extentOffset: 7,
      );
      final attachment = await repository.applySupport(
        SupportAction.prepareAttachments,
      );
      expect(attachment.isRight(), true);
      await cubit.refresh(background: true);
      cubit.stopPolling();
      cubit.startPolling();
      expect(cubit.state.loading, false);
      await tester.pumpAndSettle();
      for (final locale in wire.Language.values) {
        await language.select(locale);
        await tester.pumpAndSettle();
        for (var cycle = 0; cycle < 3; cycle++) {
          await tester.pump(const Duration(seconds: 5));
          await tester.pumpAndSettle();
          expect(cubit.state.busy, false);
          expect(cubit.state.loading, false);
          expect(controller.text, 'Retained support draft');
          expect(
            controller.selection,
            const TextSelection(baseOffset: 2, extentOffset: 7),
          );
        }
      }
      await sessions.signOut();
      await tester.pumpAndSettle();
      expect(cubit.state.desk, isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
      await sessions.controller.close();
    },
  );

  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets(
    'F5 R60 D13 actual workbench route owns one Cubit across RU/TH/EN, retains chat and draft, disposes once',
    (tester) async {
      await prepareVisuals(tester);
      final repository = _Repository(),
          sessions = _Sessions(),
          sessionCubit = SessionCubit(sessions),
          language = LanguageCubit(_Preference());
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final instances = <ConversationCubit>[];
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: MaterialApp(
            builder: (_, child) => SessionLifecycle(
              sessions: sessionCubit,
              catalog: catalog,
              child: child!,
            ),
            localizationsDelegates: GlobalMaterialLocalizations.delegates,
            supportedLocales: const [Locale('en'), Locale('ru'), Locale('th')],
            home: LocalTestWorkbench(
              catalog: catalog,
              sessions: sessionCubit,
              addressCubit: () => throw StateError('Unused address factory'),
              activityCubit: () => throw StateError('Unused activity factory'),
              supportCubit: () => SupportCubit(repository, sessions),
              conversationCubit: () {
                final value = ConversationCubit(repository, sessions);
                instances.add(value);
                return value;
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('open-dialogs')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('dialog-job-chat')));
      await tester.pumpAndSettle();
      final first = instances.single;
      void background() {
        for (final state in [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
        }
      }

      void foreground() {
        for (final state in [
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
          AppLifecycleState.resumed,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
        }
      }

      first.edit('Retained draft');
      await tester.pumpAndSettle();
      for (final locale in [
        wire.Language.ru,
        wire.Language.th,
        wire.Language.en,
        wire.Language.ru,
      ]) {
        await language.select(locale);
        await tester.pumpAndSettle();
        await tester.pump(const Duration(seconds: 6));
        await tester.pumpAndSettle();
        expect(instances, [first]);
        expect(first.state.conversation?.dialog.id, 'job-chat');
        expect(first.state.draft, 'Retained draft');
        expect(
          first.state.conversation!.messages.single.original,
          'Original message',
        );
        expect(
          find.text(catalog.ui(locale, wire.UiKey.noDialogs)),
          findsNothing,
        );
        expect(repository.applied, isEmpty);
        background();
        await tester.pump();
        foreground();
        await tester.pumpAndSettle();
        expect(instances, [first]);
        expect(first.state.conversation?.dialog.id, 'job-chat');
        expect(first.state.draft, 'Retained draft');
      }
      expect(sessions.refreshes, 4);
      sessions.refreshFailure = SessionFailure.network;
      background();
      foreground();
      await tester.pumpAndSettle();
      expect(first.state.draft, 'Retained draft');
      expect(sessionCubit.state.failure, SessionFailure.network);
      expect(
        find.byKey(const ValueKey('conversation-draft')).hitTestable(),
        findsNothing,
      );
      sessions.refreshFailure = null;
      await sessionCubit.revalidate();
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('conversation-draft')).hitTestable(),
        findsOneWidget,
      );
      await sessions.signOut();
      await tester.pumpAndSettle();
      expect(first.state.conversation, isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      expect(first.isClosed, true);
      final closing = sessionCubit.close();
      await tester.pump();
      await closing;
      await language.close();
      await sessions.controller.close();
    },
  );
  testWidgets(
    'F5 CHAT-15/17/19 native contact form opens/cancels without a request, retains all locale edits and submits/withdraws only explicitly',
    (tester) async {
      final repository = _Repository(),
          sessions = _Sessions(),
          language = LanguageCubit(_Preference());
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      await tester.pumpWidget(
        _supportSettings(repository, sessions, language, catalog),
      );
      Future<void> openSupport() => _openSupport(tester);

      await tester.pumpAndSettle();
      await openSupport();
      expect(repository.contacts, isEmpty);
      repository.image = Right(syntheticImage());
      await tester.tap(find.byKey(const ValueKey('add-support-photo')));
      await tester.pumpAndSettle();
      expect(repository.supportPhotos, ['fixture-photo']);
      expect(repository.contacts, isEmpty);
      await tester.tap(
        find.descendant(
          of: find.byKey(const ValueKey('thumbnail-fixture-photo')),
          matching: find.byType(Image),
        ),
      );
      await tester.pumpAndSettle();
      final preview = find.descendant(
        of: find.byType(Dialog),
        matching: find.byType(Image),
      );
      expect(tester.getSize(preview).width, greaterThan(250));
      expect(tester.getSize(preview).height, greaterThan(250));
      await tester.tap(find.byType(CloseButton));
      await tester.pumpAndSettle();
      await tester.tap(
        find.descendant(
          of: find.byKey(const ValueKey('thumbnail-fixture-photo')),
          matching: find.byIcon(Icons.close),
        ),
      );
      await tester.pumpAndSettle();
      expect(repository.supportPhotos, isEmpty);
      await tester.tap(find.byKey(const ValueKey('cancel-support-request')));
      await tester.pumpAndSettle();
      expect(repository.contacts, isEmpty);
      expect(find.byKey(const ValueKey('support-reason')), findsNothing);
      expect(find.byKey(const ValueKey('new-support-request')), findsNothing);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await openSupport();
      await tester.enterText(
        find.byKey(const ValueKey('support-reason')),
        '   ',
      );
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<FilledButton>(
              find.byKey(const ValueKey('send-support-request')),
            )
            .onPressed,
        isNull,
      );
      await tester.enterText(
        find.byKey(const ValueKey('support-reason')),
        'Synthetic contact reason',
      );
      FocusManager.instance.primaryFocus?.unfocus();
      for (final source in wire.Language.values) {
        for (final target in wire.Language.values.where(
          (item) => item != source,
        )) {
          await language.select(source);
          await tester.pumpAndSettle();
          await language.select(target);
          await tester.pumpAndSettle();
          await captureVisual(tester, 'support-${target.name}');
          expect(
            tester
                .widget<TextField>(find.byKey(const ValueKey('support-reason')))
                .controller!
                .text,
            'Synthetic contact reason',
          );
        }
      }
      await tester.tap(find.byKey(const ValueKey('send-support-request')));
      await tester.pumpAndSettle();
      expect(repository.contacts.length, 1);
      expect(repository.contacts.single.chatId, isNull);
      expect(find.byType(SupportPage), findsNothing);
      expect(find.byKey(const ValueKey('settings-support')), findsOneWidget);
      await _openSupport(tester, blocked: true);
      expect(find.byKey(const ValueKey('support-reason')), findsNothing);
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('withdraw-contact')),
        200,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await tester.tap(find.byKey(const ValueKey('withdraw-contact')));
      await tester.pumpAndSettle();
      expect(repository.contacts.single.status, SupportRequestStatus.pending);
      await tester.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(TextButton),
        ),
      );
      await tester.pumpAndSettle();
      expect(repository.contacts.single.status, SupportRequestStatus.pending);
      await tester.tap(find.byKey(const ValueKey('withdraw-contact')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(FilledButton),
        ),
      );
      await tester.pumpAndSettle();
      expect(repository.contacts.single.status, SupportRequestStatus.withdrawn);
      expect(find.byKey(const ValueKey('support-reason')), findsOneWidget);
      await sessions.signOut();
      await tester.pumpAndSettle();
      expect(find.text('Synthetic contact reason'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
      await sessions.controller.close();
    },
  );
  for (final role in UserRole.values) {
    for (final locale in wire.Language.values) {
      for (final withPhoto in [false, true]) {
        testWidgets(
          'UX-01 confirmed support returns to settings ($role/$locale/photo=$withPhoto)',
          (tester) async {
            final repository = _Repository(),
                sessions = _Sessions(),
                language = LanguageCubit(_Preference());
            sessions.current = CurrentIdentity(role.name, role, role.name);
            await language.select(locale);
            final catalog = wire.FoundationCatalog.fromJson(
              jsonDecode(
                File('../../packages/contracts/lib/src/catalog.json')
                    .readAsStringSync(),
              ),
            );
            if (withPhoto) {
              repository.supportSet = 'fixture-set';
              repository.supportPhotos.add('fixture-photo');
              repository.image = Right(syntheticImage());
            }
            await tester.pumpWidget(
              _supportSettings(repository, sessions, language, catalog),
            );
            await tester.pumpAndSettle();
            await _openSupport(tester);
            await tester.enterText(
              find.byKey(const ValueKey('support-reason')),
              'Synthetic UX-01 request',
            );
            FocusManager.instance.primaryFocus?.unfocus();
            await tester.pumpAndSettle();
            final send = find.byKey(const ValueKey('send-support-request'));
            await tester.scrollUntilVisible(
              send,
              200,
              scrollable: find
                  .descendant(
                    of: find.byType(ListView),
                    matching: find.byType(Scrollable),
                  )
                  .first,
            );
            await tester.tap(send);
            await tester.pumpAndSettle();
            expect(find.byType(SupportPage), findsNothing);
            expect(
              find.byKey(const ValueKey('settings-support')),
              findsOneWidget,
            );
            expect(
              repository.contacts.single.photoIds,
              withPhoto ? ['fixture-photo'] : <String>[],
            );
            expect(repository.supportActions, [SupportAction.submit]);
            await _openSupport(tester, blocked: true);
            expect(find.byKey(const ValueKey('support-reason')), findsNothing);
            await tester.scrollUntilVisible(
              find.byKey(const ValueKey('request-contact')),
              200,
              scrollable: find
                  .descendant(
                    of: find.byType(ListView),
                    matching: find.byType(Scrollable),
                  )
                  .first,
            );
            expect(find.text('Synthetic UX-01 request'), findsOneWidget);
            expect(repository.contacts.length, 1);
            await tester.pumpWidget(const SizedBox.shrink());
            await tester.pumpAndSettle();
            await language.close();
            await sessions.controller.close();
          },
        );
      }
    }
  }
  for (final poll in [false, true]) {
    testWidgets(
      'UX-01 unresolved submission stays on support and exact confirmation returns (poll=$poll)',
      (tester) async {
        final repository = _Repository(),
            sessions = _Sessions(),
            language = LanguageCubit(_Preference());
        final catalog = wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        );
        await tester.pumpWidget(
          _supportSettings(repository, sessions, language, catalog),
        );
        await tester.pumpAndSettle();
        await _openSupport(tester);
        final cubit = tester
            .widget<SupportPage>(find.byType(SupportPage))
            .cubit;
        await tester.enterText(
          find.byKey(const ValueKey('support-reason')),
          'Retained request',
        );
        FocusManager.instance.primaryFocus?.unfocus();
        await tester.pumpAndSettle();
        repository.supportFailure = ConversationFailure.invalid;
        await cubit.apply(SupportAction.submit);
        await tester.pumpAndSettle();
        expect(find.byType(SupportPage), findsOneWidget);
        expect(find.byKey(const ValueKey('support-error')), findsOneWidget);
        expect(cubit.state.submissionRevision, 0);
        expect(cubit.state.reason, 'Retained request');
        repository.supportFailure = ConversationFailure.unknownOutcome;
        await cubit.apply(SupportAction.submit);
        await tester.pumpAndSettle();
        expect(find.byType(SupportPage), findsOneWidget);
        expect(
          find.byKey(const ValueKey('retry-support-request')),
          findsOneWidget,
        );
        expect(cubit.state.submissionRevision, 0);
        repository.supportSnapshot = const SupportDesk(
          requests: [],
          photoLimit: 5,
          policyVersion: 'fixture',
          reason: '',
          confirmedOperation: 'operation',
        );
        if (poll) {
          await cubit.refresh(background: true);
        } else {
          await cubit.apply(SupportAction.retry);
        }
        await tester.pumpAndSettle();
        expect(find.byType(SupportPage), findsNothing);
        expect(find.byKey(const ValueKey('settings-support')), findsOneWidget);
        expect(repository.supportActions, [
          SupportAction.submit,
          SupportAction.submit,
        ]);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await language.close();
        await sessions.controller.close();
      },
    );
  }
  test('F5 CHAT/TR locale changes discard late translations but cannot strand an in-flight original message mutation', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.messages = [
      const ConversationMessage(
        id: 'foreign',
        original: 'Original Russian',
        originalLanguage: 'ru',
        photoIds: [],
        at: 100,
        fromHelpy: false,
        mine: false,
      ),
    ];
    repository.translation = Completer();
    final cubit = ConversationCubit(repository, sessions);
    cubit.language('th');
    await cubit.open('job-chat');
    expect(repository.translated, ['th']);
    cubit.language('ru');
    repository.translation!.complete(const Right('STALE THAI'));
    await pumpEventQueue();
    expect(cubit.state.translations, isEmpty);
    cubit.edit('Unsent original');
    repository.mutation = Completer();
    final saving = cubit.apply(ConversationAction.send);
    expect(cubit.state.busy, true);
    repository.translation = null;
    cubit.language('en');
    repository.mutation!.complete(
      Right(
        Conversation(
          dialog: _dialog('job-chat'),
          messages: repository.messages,
          draft: '',
        ),
      ),
    );
    await saving;
    await pumpEventQueue();
    expect(cubit.state.busy, false);
    expect(cubit.state.draft, '');
    expect(cubit.state.translations['foreign'], 'en:Original Russian');
    await cubit.close();
    await sessions.controller.close();
  });

  test('F5 API-05/CHAT-10 late history after sign-out is discarded and removed resources purge their private checkpoint', () async {
    final repository = _Repository(), sessions = _Sessions();
    final actual = ConversationCubit(repository, sessions);
    repository.reading = Completer();
    final loading = actual.open('job-chat');
    await sessions.signOut();
    repository.reading!.complete(Right(repository.record('job-chat')));
    await loading;
    expect(actual.state.conversation, isNull);
    sessions.current = const CurrentIdentity(
      'client',
      UserRole.client,
      'Synthetic client',
    );
    repository.reading = null;
    await actual.open('job-chat');
    actual.edit('Private unsent draft');
    await pumpEventQueue();
    repository.summaries = [];
    await actual.refresh();
    await pumpEventQueue();
    expect(actual.state.conversation, isNull);
    expect(repository.forgotten, ['job-chat']);
    await actual.close();
    await sessions.controller.close();
  });

  test('D02 own messages never request translations, including after locale changes', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.messages = [
      _message,
      const ConversationMessage(
        id: 'own-foreign',
        original: 'My English original',
        originalLanguage: 'en',
        photoIds: [],
        at: 101,
        fromHelpy: false,
        mine: true,
      ),
      const ConversationMessage(
        id: 'own-unknown',
        original: 'My mixed оригинал',
        photoIds: [],
        at: 102,
        fromHelpy: false,
        mine: true,
      ),
    ];
    final actual = ConversationCubit(repository, sessions);
    try {
      actual.language('ru');
      await actual.open('job-chat');
      await pumpEventQueue();
      expect(repository.translated, ['ru']);
      expect(actual.state.translations, {'message': 'ru:Original message'});
      actual.language('th');
      await pumpEventQueue();
      expect(repository.translated, ['ru', 'th']);
      expect(actual.state.translations, {'message': 'th:Original message'});
      await actual.refresh();
      await pumpEventQueue();
      expect(repository.translated, ['ru', 'th']);
      expect(
        actual.state.conversation!.messages.map((message) => message.original),
        ['Original message', 'My English original', 'My mixed оригинал'],
      );
    } finally {
      await actual.close();
      await sessions.controller.close();
    }
  });

  test('F5 TR-02 another instance pending translation does not become a permanent error and normal refresh picks up its ready result', () async {
    final repository = _Repository(), sessions = _Sessions();
    repository.translation = Completer()
      ..complete(const Left(ConversationFailure.translationPending));
    final actual = ConversationCubit(repository, sessions);
    actual.language('ru');
    await actual.open('job-chat');
    await pumpEventQueue();
    expect(actual.state.translationFailures, isEmpty);
    expect(actual.state.translations, isEmpty);
    repository.translation = null;
    await actual.refresh();
    await pumpEventQueue();
    expect(actual.state.translations['message'], 'ru:Original message');
    await actual.close();
    await sessions.controller.close();
  });

  Future<
    ({
      ConversationCubit cubit,
      _Repository repository,
      _Sessions sessions,
      LanguageCubit language,
    })
  >
  host(
    WidgetTester tester, {
    UserRole role = UserRole.client,
    NotificationReadRepository? reads,
  }) async {
    await prepareVisuals(tester);
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final repository = _Repository(),
        sessions = _Sessions(),
        language = LanguageCubit(_Preference());
    sessions.current = CurrentIdentity(
      role.name,
      role,
      'Synthetic ${role.name}',
    );
    final cubit = ConversationCubit(
      repository,
      sessions,
      picker: _Picker(),
      pollInterval: const Duration(days: 1),
    );
    final catalog = wire.FoundationCatalog.fromJson(
      jsonDecode(
        File('../../packages/contracts/lib/src/catalog.json')
            .readAsStringSync(),
      ),
    );
    Widget home = ConversationPage(catalog: catalog, cubit: cubit);
    if (reads != null) {
      final session = SessionCubit(sessions);
      addTearDown(session.close);
      home = NotificationReadScope(
        repository: reads,
        sessions: session,
        openInbox: (_) {},
        child: home,
      );
    }
    await tester.pumpWidget(
      BlocProvider.value(
        value: language,
        child: EvidenceApp(home: home),
      ),
    );
    await tester.pumpAndSettle();
    return (
      cubit: cubit,
      repository: repository,
      sessions: sessions,
      language: language,
    );
  }

  for (final role in [UserRole.client, UserRole.master]) {
    testWidgets('D02 own outgoing is original only (${role.name})', (
      tester,
    ) async {
      final context = await host(tester, role: role);
      await context.language.select(wire.Language.ru);
      await tester.pumpAndSettle();
      context.repository.messages = const [
        ConversationMessage(
          id: 'own',
          original: 'My original',
          originalLanguage: 'en',
          photoIds: [],
          at: 101,
          fromHelpy: false,
          mine: true,
        ),
      ];
      await tester.tap(find.byKey(const ValueKey('dialog-support')));
      await tester.pumpAndSettle();
      expect(find.text('My original'), findsOneWidget);
      expect(find.text('ru:My original'), findsNothing);
      expect(find.byKey(const ValueKey('original-own')), findsNothing);
      expect(context.repository.translated, isEmpty);
      await context.language.select(wire.Language.th);
      await tester.pumpAndSettle();
      expect(find.text('My original'), findsOneWidget);
      expect(find.byKey(const ValueKey('original-own')), findsNothing);
      expect(context.repository.translated, isEmpty);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    });
  }

  for (final role in [UserRole.master, UserRole.client]) {
    testWidgets('D02 incoming language runs (${role.name})', (tester) async {
      final context = await host(tester, role: role);
      await tester.binding.setSurfaceSize(const Size(390, 2400));
      await context.language.select(wire.Language.ru);
      await tester.pumpAndSettle();
      final rows = <(String, String?, bool)>[
        ('a', 'en', false),
        ('own', 'th', true),
        ('b', 'en', false),
        ('photo', null, false),
        ('c', 'en', false),
        ('d', 'th', false),
        ('u1', null, false),
        ('u2', null, false),
        ('e', 'th', false),
        ('same', 'ru', false),
        ('f', 'th', false),
      ];
      context.repository.messages = [
        for (final (index, row) in rows.indexed)
          ConversationMessage(
            id: row.$1,
            original: row.$1 == 'photo' ? '' : 'original ${row.$1}',
            originalLanguage: row.$2,
            mine: row.$3,
            fromHelpy: !row.$3,
            photoIds: row.$1 == 'photo' ? const ['group-photo'] : const [],
            at: 100 + index,
          ),
      ];
      context.repository.image = Right(syntheticImage());
      await tester.tap(find.byKey(const ValueKey('dialog-support')));
      await tester.pumpAndSettle();
      final expected = role == UserRole.master
          ? {'a', 'd', 'u1', 'u2', 'e', 'f'}
          : <String>{};
      for (final row in rows) {
        expect(
          find.byKey(ValueKey('original-${row.$1}')),
          expected.contains(row.$1) ? findsOneWidget : findsNothing,
          reason: row.$1,
        );
      }
      for (final id in ['own', 'same']) {
        expect(find.text('original $id'), findsOneWidget);
        expect(find.text('ru:original $id'), findsNothing);
      }
      for (final id in ['b', 'c']) {
        expect(find.text('ru:original $id'), findsOneWidget);
      }
      expect(
        find.byKey(const ValueKey('view-photo-group-photo')),
        findsOneWidget,
      );
      await context.cubit.refresh();
      await tester.pumpAndSettle();
      for (final row in rows) {
        expect(
          find.byKey(ValueKey('original-${row.$1}')),
          expected.contains(row.$1) ? findsOneWidget : findsNothing,
          reason: row.$1,
        );
      }
      context.cubit.leave();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('dialog-support')));
      await tester.pumpAndSettle();
      for (final row in rows) {
        expect(
          find.byKey(ValueKey('original-${row.$1}')),
          expected.contains(row.$1) ? findsOneWidget : findsNothing,
          reason: row.$1,
        );
      }
      await context.language.select(wire.Language.th);
      await tester.pumpAndSettle();
      final afterChange = role == UserRole.master
          ? {'a', 'u1', 'u2', 'same'}
          : <String>{};
      for (final row in rows) {
        expect(
          find.byKey(ValueKey('original-${row.$1}')),
          afterChange.contains(row.$1) ? findsOneWidget : findsNothing,
          reason: row.$1,
        );
      }
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    });
  }

  for (final role in [UserRole.client, UserRole.master]) {
    testWidgets(
      'F5 scroll confirmed own send is visible without gestures (${role.name})',
      (tester) async {
        final context = await host(tester, role: role);
        context.repository.messages = [
          for (var index = 0; index < 18; index++)
            ConversationMessage(
              id: 'scroll-history-$index',
              original: List.filled(
                index % 3 + 1,
                'Existing message $index',
              ).join('\n'),
              originalLanguage: 'en',
              photoIds: const [],
              at: index + 1,
              fromHelpy: index.isEven,
              mine: index.isOdd,
            ),
        ];
        await tester.tap(find.byKey(const ValueKey('dialog-support')));
        await tester.pumpAndSettle();
        final list = find.byKey(const ValueKey('conversation-messages'));
        final scroll = tester.widget<ListView>(list).controller!;
        scroll.jumpTo(scroll.position.maxScrollExtent);
        await tester.pumpAndSettle();
        final draft = find.byKey(const ValueKey('conversation-draft'));
        await tester.enterText(draft, 'Check confirmed message');
        tester.view.viewInsets = const FakeViewPadding(bottom: 320);
        addTearDown(tester.view.resetViewInsets);
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('send-message')));
        await tester.pump();
        tester.view.resetViewInsets();
        await tester.pumpAndSettle();
        expect(context.repository.applied, [ConversationAction.send]);
        expect(context.cubit.state.draft, isEmpty);
        expect(context.cubit.state.conversation!.messages.last.id, 'sent');
        final sent = find.byKey(const ValueKey('message-sent'));
        expect(sent, findsOneWidget);
        final viewport = tester.getRect(list);
        expect(
          tester.getRect(sent).bottom,
          lessThanOrEqualTo(viewport.bottom + 0.5),
        );
        expect(
          tester.getRect(sent).top,
          greaterThanOrEqualTo(viewport.top - 0.5),
        );
        expect(scroll.position.extentAfter, closeTo(0, 0.5));
        // A background update while reading older history must not jump to the end.
        scroll.jumpTo(0);
        await tester.pumpAndSettle();
        context.repository.messages = [
          ...context.repository.messages,
          const ConversationMessage(
            id: 'scroll-incoming',
            original: 'Later incoming',
            originalLanguage: 'en',
            photoIds: [],
            at: 102,
            fromHelpy: true,
            mine: false,
          ),
        ];
        await context.cubit.refresh(background: true);
        await tester.pumpAndSettle();
        expect(scroll.offset, closeTo(0, 0.5));
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await context.language.close();
        await context.sessions.controller.close();
      },
    );
  }

  for (final role in [UserRole.client, UserRole.master]) {
    for (final chatId in ['support', 'job-chat']) {
      testWidgets('R6 authorized history preserves user intent $role/$chatId', (
        tester,
      ) async {
        final reads = _HistoryReads();
        final context = await host(tester, role: role, reads: reads);
        // host() changes only the test surface, not the device View. The
        // production reader intersects card bounds with MediaQuery.size.
        // Use one coherent logical coordinate space for this visibility test.
        final before = MediaQuery.sizeOf(
          tester.element(find.byKey(ValueKey('dialog-$chatId'))),
        );
        stdout.writeln(
          'R6 viewport before: media=$before, physical=${tester.view.physicalSize}, dpr=${tester.view.devicePixelRatio}',
        );
        await tester.binding.setSurfaceSize(null);
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(390, 844);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        context.repository.messages = [
          for (var index = 0; index < 24; index++)
            ConversationMessage(
              id: 'r6-$index',
              original: List.filled(index % 4 + 1, 'History $index').join('\n'),
              originalLanguage: 'en',
              photoIds: const [],
              at: index + 1,
              fromHelpy: chatId == 'support' && index.isEven,
              mine: index.isOdd,
            ),
        ];
        await tester.tap(find.byKey(ValueKey('dialog-$chatId')));
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        final list = find.byKey(const ValueKey('conversation-messages'));
        final scroll =
            tester.widget<ListView>(list).controller!
                as AnchoredScrollController;
        final jump = find.byKey(const ValueKey('conversation-latest'));
        final screen = Offset.zero & MediaQuery.sizeOf(tester.element(list));
        expect(screen.size, const Size(390, 844));
        expect(tester.getRect(list).bottom, lessThanOrEqualTo(screen.bottom));
        expect(tester.getRect(list).right, lessThanOrEqualTo(screen.right));
        stdout.writeln(
          'R6 viewport after: screen=$screen, list=${tester.getRect(list)}',
        );
        expect(scroll.position.extentAfter, closeTo(0, 1));
        expect(scroll.pinEnabled, isTrue);

        // Queue a background emission at the end, then leave before the next
        // frame. The old page-level post-frame jump could override this move.
        await context.cubit.refresh(background: true);
        await Future<void>.value();
        scroll.jumpTo(0);
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        await tester.pump(const Duration(milliseconds: 250));
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        expect(scroll.offset, closeTo(0, 1));
        expect(scroll.pinEnabled, isFalse);
        expect(jump, findsOneWidget);

        // Use a real gesture as well as the deterministic frame race.
        await tester.drag(list, const Offset(0, -180));
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        await tester.drag(list, const Offset(0, 90));
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        expect(scroll.position.extentAfter, greaterThan(1));
        final offset = scroll.offset;
        final first = find.byKey(const ValueKey('message-r6-0'));
        final firstTop = first.evaluate().isNotEmpty
            ? tester.getTopLeft(first).dy
            : null;

        Future<void> incoming(String id) async {
          reads.incoming(chatId, id);
          context.repository.messages = [
            ...context.repository.messages,
            ConversationMessage(
              id: id,
              original: 'Incoming $id',
              originalLanguage: 'en',
              photoIds: const [],
              at: 100,
              fromHelpy: chatId == 'support',
              mine: false,
            ),
          ];
          await context.cubit.refresh(background: true);
          await tester.pumpAndSettle(const Duration(milliseconds: 16));
          await tester.pump(const Duration(milliseconds: 250));
          await tester.pumpAndSettle(const Duration(milliseconds: 16));
        }

        Future<void> dwell() async {
          // The production reader uses a monotonic Stopwatch and a 250 ms
          // periodic sample. Advance both real and test time after layout;
          // allow a sample to be discarded when the jump control relayouts.
          for (var sample = 0; sample < 3; sample++) {
            await tester.pump(const Duration(milliseconds: 250));
            await tester.pumpAndSettle(const Duration(milliseconds: 16));
            await tester.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 400)),
            );
          }
          await tester.pump(const Duration(milliseconds: 250));
          await tester.pumpAndSettle(const Duration(milliseconds: 16));
        }

        void expectVisible(String id) {
          final card = find.byKey(ValueKey('message-$id'));
          expect(card, findsOneWidget);
          final viewport = tester.getRect(list).intersect(screen);
          final bounds = tester.getRect(card);
          stdout.writeln(
            'R6 $id: card=$bounds, viewport=$viewport, extentAfter=${scroll.position.extentAfter}',
          );
          expect(bounds.top, greaterThanOrEqualTo(viewport.top - 1));
          expect(bounds.bottom, lessThanOrEqualTo(viewport.bottom + 1));
          expect(bounds.left, greaterThanOrEqualTo(viewport.left - 1));
          expect(bounds.right, lessThanOrEqualTo(viewport.right + 1));
        }

        await incoming('r6-new-1');
        await dwell();
        expect(scroll.offset, closeTo(offset, 1));
        if (firstTop != null) {
          expect(tester.getTopLeft(first).dy, closeTo(firstTop, 1));
        }
        expect(scroll.pinEnabled, isFalse);
        expect(reads.acknowledged, isEmpty);
        expect(reads.snapshot.unreadCount, 1);
        expect(
          find.descendant(of: jump, matching: find.text('1')),
          findsOneWidget,
        );
        await tester.tap(jump);
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        expectVisible('r6-new-1');
        await dwell();
        expectVisible('r6-new-1');
        expect(scroll.position.extentAfter, closeTo(0, 1));
        expect(scroll.pinEnabled, isTrue);
        expect(reads.acknowledged, ['r6-new-1']);
        expect(jump, findsNothing);

        // When the user really follows the end, the next arrival must follow.
        await incoming('r6-new-2');
        await dwell();
        expectVisible('r6-new-2');
        expect(scroll.position.extentAfter, closeTo(0, 1));
        expect(reads.acknowledged, ['r6-new-1', 'r6-new-2']);
        expect(jump, findsNothing);

        // Own send and keyboard changes still keep the confirmed message visible.
        await tester.enterText(
          find.byKey(const ValueKey('conversation-draft')),
          'Own R6',
        );
        tester.view.viewInsets = const FakeViewPadding(bottom: 320);
        addTearDown(tester.view.resetViewInsets);
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        await tester.tap(find.byKey(const ValueKey('send-message')));
        await tester.pump();
        tester.view.resetViewInsets();
        await tester.pumpAndSettle(const Duration(milliseconds: 16));
        expect(context.repository.applied, [ConversationAction.send]);
        expect(find.byKey(const ValueKey('message-sent')), findsOneWidget);
        expect(scroll.position.extentAfter, closeTo(0, 1));
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await context.language.close();
        await context.sessions.controller.close();
      });
    }
  }

  testWidgets(
    'R79 RE15 an initially short lazy history remains visible above IME and an error banner',
    (tester) async {
      final context = await host(tester);
      context.repository.messages = [
        _message,
        const ConversationMessage(
          id: 'last',
          original: 'Last incoming line\nSecond line\nThird line',
          photoIds: [],
          at: 101,
          fromHelpy: false,
          mine: false,
        ),
      ];
      await tester.tap(find.byKey(const ValueKey('dialog-job-chat')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('conversation-draft')),
        'Retained draft',
      );
      tester.view.viewInsets = const FakeViewPadding(bottom: 320);
      addTearDown(tester.view.resetViewInsets);
      await tester.pumpAndSettle();
      context.repository.dialogsFailure = ConversationFailure.network;
      await context.cubit.refresh(background: true);
      await tester.pumpAndSettle();
      expect(
        tester.getBottomLeft(find.byKey(const ValueKey('message-last'))).dy,
        lessThanOrEqualTo(
          tester
              .getTopLeft(find.byKey(const ValueKey('conversation-draft')))
              .dy,
        ),
      );
      expect(context.cubit.state.draft, 'Retained draft');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );

  testWidgets(
    'F5 CHAT-02/03/12 real Flutter conversation navigation has no closure effects and all six language directions retain the composer',
    (tester) async {
      final context = await host(tester);
      await captureVisual(tester, 'dialog-list-en');
      await tester.tap(find.byKey(const ValueKey('dialog-job-chat')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('add-chat-photo')), findsNothing);
      await tester.enterText(
        find.byKey(const ValueKey('conversation-draft')),
        'Retained manual text',
      );
      FocusManager.instance.primaryFocus?.unfocus();
      for (final source in wire.Language.values) {
        for (final target in wire.Language.values.where(
          (item) => item != source,
        )) {
          await context.language.select(source);
          await tester.pumpAndSettle();
          await context.language.select(target);
          await tester.pumpAndSettle();
          await captureVisual(tester, 'conversation-${target.name}');
          expect(context.cubit.state.draft, 'Retained manual text');
          expect(
            tester
                .widget<TextField>(
                  find.byKey(const ValueKey('conversation-draft')),
                )
                .controller!
                .text,
            'Retained manual text',
          );
        }
      }
      await context.language.select(wire.Language.en);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('end-negotiation')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(context.repository.applied, isEmpty);
      await tester.tap(find.byType(BackButton).first);
      await tester.pumpAndSettle();
      expect(context.repository.applied, isEmpty);
      await tester.tap(find.byKey(const ValueKey('dialog-job-chat')));
      await tester.pumpAndSettle();
      expect(context.cubit.state.draft, 'Retained manual text');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );

  testWidgets(
    'F5 CHAT-07 native working composer selects, previews, removes and sends a photo-only original through the existing message action',
    (tester) async {
      final context = await host(tester);
      context.repository.summaries = [_dialog('working', photos: true)];
      context.repository.messages = [];
      context.repository.image = Right(syntheticImage());
      await context.cubit.refresh();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('dialog-working')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('add-chat-photo')));
      await tester.pumpAndSettle();
      expect(context.cubit.state.conversation!.draftPhotoIds, [
        'pending-photo',
      ]);
      expect(context.repository.applied, isEmpty);
      await tester.tap(find.byKey(const ValueKey('view-photo-pending-photo')));
      await tester.pumpAndSettle();
      expect(
        find.descendant(of: find.byType(Dialog), matching: find.byType(Image)),
        findsOneWidget,
      );
      final preview = find.descendant(
        of: find.byType(Dialog),
        matching: find.byType(Image),
      );
      expect(tester.getSize(preview).width, greaterThan(250));
      expect(tester.getSize(preview).height, greaterThan(250));
      await tester.tap(find.byType(CloseButton));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('discard-chat-photo')));
      await tester.pumpAndSettle();
      expect(context.cubit.state.photos, isEmpty);
      await tester.tap(find.byKey(const ValueKey('add-chat-photo')));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<IconButton>(find.byKey(const ValueKey('send-message')))
            .onPressed,
        isNotNull,
      );
      await tester.tap(find.byKey(const ValueKey('send-message')));
      await tester.pumpAndSettle();
      expect(context.repository.applied, [ConversationAction.send]);
      expect(context.cubit.state.conversation!.messages.single.photoIds, [
        'pending-photo',
      ]);
      expect(context.cubit.state.conversation!.draftPhotoIds, isEmpty);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );

  for (final role in UserRole.values) {
    for (final locale in wire.Language.values) {
      testWidgets('UI-09/UI-10 close support ${role.name}/${locale.name}', (
        tester,
      ) async {
        final context = await host(tester, role: role);
        await context.language.select(locale);
        await tester.pumpAndSettle();
        final resources = tester
            .widget<ConversationPage>(find.byType(ConversationPage))
            .catalog;
        final label = resources.ui(locale, wire.UiKey.closeSupport);
        final expected = switch (locale) {
          wire.Language.th => 'แชทปิดแล้ว',
          wire.Language.ru => 'Чат закрыт',
          wire.Language.en => 'Chat closed',
        };
        expect(resources.ui(locale, wire.UiKey.closedChat), expected);
        await tester.tap(find.byKey(const ValueKey('dialog-support')));
        await tester.pumpAndSettle();
        final close = find.byKey(const ValueKey('close-support'));
        expect(tester.widget<IconButton>(close).tooltip, label);

        expect(
          find.descendant(
            of: close,
            matching: find.byIcon(Icons.chat_bubble_outline),
          ),
          findsNothing,
        );
        expect(
          find.descendant(of: close, matching: find.byIcon(Icons.close)),
          findsOneWidget,
        );
        expect(
          find.descendant(of: close, matching: find.byIcon(Icons.task_alt)),
          findsNothing,
        );
        await tester.tap(close);
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsOneWidget);
        final expectedClose = switch (locale) {
          wire.Language.th => 'ปิดแชท',
          wire.Language.ru => 'Закрыть чат',
          wire.Language.en => 'Close chat',
        };
        final expectedWarning = switch (locale) {
          wire.Language.th => 'หลังจากปิดแชทแล้ว ยังสามารถดูประวัติการสนทนาได้',
          wire.Language.ru => 'После закрытия чата история остаётся доступной',
          wire.Language.en =>
            'Chat history remains available after closing the chat',
        };
        expect(label, expectedClose);
        expect(
          resources.ui(locale, wire.UiKey.confirmCloseSupport),
          expectedWarning,
        );
        final dialog = find.byType(AlertDialog);
        expect(
          (tester.widget<AlertDialog>(dialog).title! as Text).textAlign,
          TextAlign.center,
        );
        expect(
          (tester.widget<AlertDialog>(dialog).title! as Text).data,
          expectedClose,
        );
        expect(
          find.descendant(of: dialog, matching: find.text(expectedClose)),
          findsNWidgets(2),
        );
        expect(
          find.descendant(of: dialog, matching: find.text(expectedWarning)),
          findsOneWidget,
        );
        final actions = find.byKey(const ValueKey('close-support-actions'));
        final cancelButton = find.descendant(
          of: actions,
          matching: find.byType(TextButton),
        );
        final confirmButton = find.descendant(
          of: actions,
          matching: find.byType(FilledButton),
        );
        for (final width in [390.0, 320.0]) {
          await tester.binding.setSurfaceSize(Size(width, 844));
          await tester.pumpAndSettle();
          expect(cancelButton.hitTestable(), findsOneWidget);
          expect(confirmButton.hitTestable(), findsOneWidget);
          final cancelRect = tester.getRect(cancelButton);
          final confirmRect = tester.getRect(confirmButton);
          expect(cancelRect.center.dy, closeTo(confirmRect.center.dy, 0.01));
          expect(cancelRect.right, lessThanOrEqualTo(confirmRect.left));
          expect(tester.takeException(), isNull);
        }
        await tester.binding.setSurfaceSize(const Size(390, 844));
        await tester.pumpAndSettle();

        await tester.tap(
          find.widgetWithText(
            TextButton,
            resources.ui(locale, wire.UiKey.cancel),
          ),
        );
        await tester.pumpAndSettle();
        expect(context.repository.applied, isEmpty);
        expect(close, findsOneWidget);
        await tester.tap(close);
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, label));
        await tester.pumpAndSettle();
        expect(context.repository.applied, [ConversationAction.closeSupport]);
        expect(find.text(expected), findsOneWidget);
        expect(find.byKey(const ValueKey('message-message')), findsOneWidget);
        expect(
          context.cubit.state.conversation!.messages.single.original,
          'Original message',
        );
        expect(close, findsNothing);
        expect(find.byKey(const ValueKey('send-message')), findsNothing);
        context.cubit.leave();
        await context.cubit.refresh();
        await tester.pumpAndSettle();
        final row = find.byKey(const ValueKey('dialog-support'));
        expect(
          find.descendant(of: row, matching: find.textContaining(expected)),
          findsOneWidget,
        );
        await tester.tap(row);
        await tester.pumpAndSettle();
        expect(find.text(expected), findsOneWidget);
        expect(find.byKey(const ValueKey('message-message')), findsOneWidget);
        expect(
          context.cubit.state.conversation!.messages.single.original,
          'Original message',
        );
        expect(close, findsNothing);
        expect(find.byKey(const ValueKey('send-message')), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await context.language.close();
        await context.sessions.controller.close();
      });
    }
  }

  for (final role in UserRole.values) {
    testWidgets(
      'UI-09 R2 expanded support reason shows two photo rows for $role',
      (tester) async {
        final context = await host(tester, role: role);
        await tester.binding.setSurfaceSize(null);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        tester.view.physicalSize = const Size(375, 833);
        await context.language.select(wire.Language.en);
        await tester.pumpAndSettle();
        final ids = List.generate(5, (index) => 'ui09-reason-photo-$index');
        context.repository.image = Right(syntheticImage());
        context.repository.snapshot = Conversation(
          dialog: _dialog('support', support: true),
          messages: const [_message],
          draft: '',
          contactRequest: ContactRequest(
            id: 'ui09-request',
            reason: 'Test',
            photoIds: ids,
            status: SupportRequestStatus.opened,
            chatId: 'support',
          ),
        );
        await tester.tap(find.byKey(const ValueKey('dialog-support')));
        await tester.pumpAndSettle();
        final resources = tester
            .widget<ConversationPage>(find.byType(ConversationPage))
            .catalog;
        final reason = find.ancestor(
          of: find.textContaining(
            resources.ui(wire.Language.en, wire.UiKey.supportReason),
          ),
          matching: find.byType(TextButton),
        );
        expect(reason, findsOneWidget);
        expect(find.text('Test'), findsNothing);
        expect(
          find.descendant(of: reason, matching: find.byIcon(Icons.expand_more)),
          findsOneWidget,
        );
        await tester.tap(reason);
        await tester.pumpAndSettle();
        final viewport = find.byKey(const ValueKey('support-reason-viewport'));
        expect(viewport, findsOneWidget);
        expect(
          find.descendant(of: reason, matching: find.byIcon(Icons.expand_less)),
          findsOneWidget,
        );
        expect(find.text('Test'), findsOneWidget);
        await captureVisual(tester, 'r70-chat-reason-${role.name}');
        final rect = tester.getRect(viewport);
        final tiles = ids
            .map((id) => find.byKey(ValueKey('view-photo-$id')))
            .toList();
        final boxes = tiles.map(tester.getRect).toList();
        expect(boxes[0].top, boxes[2].top);
        expect(boxes[3].top, boxes[4].top);
        expect(boxes[3].top, greaterThan(boxes[0].top));
        for (final box in boxes) {
          expect(box.top, greaterThanOrEqualTo(rect.top));
          expect(box.bottom, lessThanOrEqualTo(rect.bottom + 0.01));
        }
        for (final tile in tiles) {
          expect(tile.hitTestable(), findsOneWidget);
        }
        expect(
          find.byKey(const ValueKey('conversation-draft')).hitTestable(),
          findsOneWidget,
        );
        for (final size in [const Size(320, 480), const Size(833, 375)]) {
          tester.view.physicalSize = size;
          await tester.pumpAndSettle();
          expect(
            tester.widget<ConstrainedBox>(viewport).constraints.maxHeight,
            lessThanOrEqualTo(180),
          );
          expect(
            find.byKey(const ValueKey('conversation-draft')).hitTestable(),
            findsOneWidget,
          );
          expect(tester.takeException(), isNull);
        }
        tester.view.physicalSize = const Size(375, 833);
        tester.view.viewInsets = const FakeViewPadding(bottom: 320);
        addTearDown(tester.view.resetViewInsets);
        await tester.pumpAndSettle();
        expect(
          tester.widget<ConstrainedBox>(viewport).constraints.maxHeight,
          lessThanOrEqualTo(180),
        );
        expect(
          find.byKey(const ValueKey('conversation-draft')).hitTestable(),
          findsOneWidget,
        );
        tester.view.resetViewInsets();
        await tester.pumpAndSettle();
        await tester.tap(reason);
        await tester.pumpAndSettle();
        expect(viewport, findsNothing);
        expect(find.text('Test'), findsNothing);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await context.language.close();
        await context.sessions.controller.close();
      },
    );
  }

  for (final (locale, source, hasPhoto) in [
    for (final locale in wire.Language.values)
      for (final source in <wire.Language?>[
        ...wire.Language.values.where((value) => value != locale),
        null,
      ])
        for (final hasPhoto in [false, true]) (locale, source, hasPhoto),
  ]) {
    testWidgets(
      'UI-11 R7 original spacing (${locale.name}/${source?.name ?? 'unknown'}/photo=$hasPhoto)',
      (tester) async {
        final context = await host(tester, role: UserRole.master);
        await context.language.select(locale);
        await tester.pumpAndSettle();
        final original = switch (source) {
          wire.Language.th => 'สวัสดีครับ',
          wire.Language.ru => 'Проверка\nрозетки',
          wire.Language.en => 'Please check the socket.',
          null => 'Please check the socket. Проверьте розетку.',
        };
        final translatedValue = '${locale.name}:$original';
        context.repository.messages = [
          ConversationMessage(
            id: 'spacing-message',
            original: original,
            originalLanguage: source?.name,
            photoIds: hasPhoto ? const ['spacing-photo'] : const [],
            at: 100,
            fromHelpy: true,
            mine: false,
          ),
        ];
        context.repository.image = Right(syntheticImage());
        await tester.tap(find.byKey(const ValueKey('dialog-support')));
        await tester.pumpAndSettle();
        final card = find.byKey(const ValueKey('message-spacing-message'));
        final toggle = find.byKey(const ValueKey('original-spacing-message'));
        final photo = find.byKey(const ValueKey('view-photo-spacing-photo'));
        final originalText = find.descendant(
          of: card,
          matching: find.text(original),
        );
        final translated = find.descendant(
          of: card,
          matching: find.text(translatedValue),
        );
        final label = find.descendant(of: toggle, matching: find.byType(Text));
        const headings = {
          wire.Language.th: 'ข้อความต้นฉบับ',
          wire.Language.ru: 'Исходный текст',
          wire.Language.en: 'Original text',
        };
        const sourceNames = {
          wire.Language.th: {
            wire.Language.th: 'ภาษาไทย',
            wire.Language.ru: 'ภาษารัสเซีย',
            wire.Language.en: 'ภาษาอังกฤษ',
          },
          wire.Language.ru: {
            wire.Language.th: 'Тайский',
            wire.Language.ru: 'Русский',
            wire.Language.en: 'Английский',
          },
          wire.Language.en: {
            wire.Language.th: 'Thai',
            wire.Language.ru: 'Russian',
            wire.Language.en: 'English',
          },
        };
        final heading = headings[locale]!;
        final expectedLabel = source == null
            ? heading
            : '$heading · ${sourceNames[locale]![source]!}';
        expect(toggle, findsOneWidget);
        expect(photo, hasPhoto ? findsOneWidget : findsNothing);
        expect(translated, findsOneWidget);
        expect(originalText, findsNothing);
        expect(label, findsOneWidget);
        expect(tester.widget<Text>(label).data, expectedLabel);

        // The layout box alone cannot detect an unintended empty line at its
        // end. Check the actual laid-out selectable text boxes as well.
        Rect textBounds(String value) {
          final editable = find.descendant(
            of: card,
            matching: find.byWidgetPredicate(
              (widget) =>
                  widget is EditableText && widget.controller.text == value,
            ),
          );
          expect(editable, findsOneWidget);
          final render = tester
              .state<EditableTextState>(editable)
              .renderEditable;
          final boxes = render.getBoxesForSelection(
            TextSelection(baseOffset: 0, extentOffset: value.length),
          );
          expect(boxes, isNotEmpty);
          return boxes
              .map(
                (box) => Rect.fromPoints(
                  render.localToGlobal(Offset(box.left, box.top)),
                  render.localToGlobal(Offset(box.right, box.bottom)),
                ),
              )
              .reduce((a, b) => a.expandToInclude(b));
        }

        final initialCard = tester.getRect(card);
        final initialToggle = tester.getRect(toggle);
        final initialLabel = tester.getRect(label);
        final initialPhoto = hasPhoto ? tester.getRect(photo) : null;
        final translatedRect = tester.getRect(translated);
        final collapsedBottom = hasPhoto ? 8.5 : 3.0;
        expect(
          initialToggle.height,
          closeTo(initialLabel.height + 1.5 + collapsedBottom, 0.1),
        );
        expect(initialLabel.left, closeTo(translatedRect.left, 0.1));
        expect(initialLabel.top - translatedRect.bottom, closeTo(1.5, 0.1));
        expect(
          initialLabel.top - textBounds(translatedValue).bottom,
          inInclusiveRange(-1.0, 18.0),
          reason: 'Rendered text must not contain a large empty trailing area',
        );
        if (initialPhoto != null) {
          expect(initialLabel.left, closeTo(initialPhoto.left, 0.1));
          expect(initialPhoto.top - initialLabel.bottom, closeTo(8.5, 0.1));
        }

        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(originalText, findsOneWidget);
        final expandedCard = tester.getRect(card);
        final expandedToggle = tester.getRect(toggle);
        final expandedLabel = tester.getRect(label);
        final expandedText = tester.getRect(originalText);
        expect(expandedToggle.height, closeTo(expandedLabel.height + 4.5, 0.1));
        expect(expandedLabel.left, closeTo(expandedText.left, 0.1));
        expect(
          expandedLabel.top - tester.getRect(translated).bottom,
          closeTo(1.5, 0.1),
        );
        expect(expandedText.top - expandedLabel.bottom, closeTo(3, 0.1));
        expect(
          expandedLabel.top - textBounds(translatedValue).bottom,
          inInclusiveRange(-1.0, 18.0),
        );
        expect(
          textBounds(original).top - expandedLabel.bottom,
          inInclusiveRange(-1.0, 18.0),
        );
        if (initialPhoto != null) {
          final expandedPhoto = tester.getRect(photo);
          expect(expandedLabel.left, closeTo(expandedPhoto.left, 0.1));
          expect(expandedPhoto.top - expandedText.bottom, closeTo(7, 0.1));
          expect(
            expandedPhoto.top - textBounds(original).bottom,
            inInclusiveRange(0.0, 22.0),
          );
          expect(
            expandedPhoto.top - expandedCard.top,
            closeTo(
              initialPhoto.top - initialCard.top + expandedText.height + 1.5,
              0.1,
            ),
          );
          expect(expandedPhoto.size, initialPhoto.size);
        } else {
          expect(
            expandedCard.height,
            closeTo(initialCard.height + expandedText.height, 0.1),
          );
        }

        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(originalText, findsNothing);
        expect(
          tester.getRect(toggle).height,
          closeTo(initialToggle.height, 0.1),
        );
        expect(
          tester.getRect(label).top - tester.getRect(translated).bottom,
          closeTo(1.5, 0.1),
        );
        if (initialPhoto != null) {
          expect(
            tester.getRect(label).left,
            closeTo(tester.getRect(photo).left, 0.1),
          );
          expect(
            tester.getRect(photo).top - tester.getRect(label).bottom,
            closeTo(8.5, 0.1),
          );
          expect(
            tester.getRect(photo).top - tester.getRect(card).top,
            closeTo(initialPhoto.top - initialCard.top, 0.1),
          );
        }
        expect(tester.getRect(card).height, closeTo(initialCard.height, 0.1));
        expect(context.repository.applied, isEmpty);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
        await context.language.close();
        await context.sessions.controller.close();
      },
    );
  }

  test('D02 language label catalogue has all nine combinations', () {
    final catalog = wire.FoundationCatalog.fromJson(
      jsonDecode(
        File('../../packages/contracts/lib/src/catalog.json')
            .readAsStringSync(),
      ),
    );
    const expected = <wire.Language, List<String>>{
      wire.Language.th: ['ภาษาไทย', 'ภาษารัสเซีย', 'ภาษาอังกฤษ'],
      wire.Language.ru: ['Тайский', 'Русский', 'Английский'],
      wire.Language.en: ['Thai', 'Russian', 'English'],
    };
    for (final locale in wire.Language.values) {
      expect(
        wire.Language.values.map(
          (source) => catalog.code(locale, 'language_${source.name}'),
        ),
        expected[locale],
      );
    }
    expect(wire.Language.values.map(catalog.languageName), [
      'ไทย',
      'Русский',
      'English',
    ]);
  });

  testWidgets(
    'F5 CHAT-13 explicit support closure requires confirmation, retains history and disables sending; sign-out clears the view',
    (tester) async {
      final context = await host(tester);
      await tester.tap(find.byKey(const ValueKey('dialog-support')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('close-support')));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Close chat'));
      await tester.pumpAndSettle();
      expect(context.repository.applied, [ConversationAction.closeSupport]);
      expect(find.text('Original message'), findsOneWidget);
      expect(find.byKey(const ValueKey('send-message')), findsNothing);
      await context.sessions.signOut();
      await tester.pumpAndSettle();
      expect(find.text('Original message'), findsNothing);
      final viewCatalog = tester
          .widget<ConversationPage>(find.byType(ConversationPage))
          .catalog;
      for (final locale in wire.Language.values) {
        await context.language.select(locale);
        await tester.pumpAndSettle();
        expect(
          find.text(viewCatalog.ui(locale, wire.UiKey.accessDenied)),
          findsOneWidget,
        );
        expect(
          find.text(viewCatalog.ui(locale, wire.UiKey.loadFailed)),
          findsNothing,
        );
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );

  testWidgets(
    'F5 CHAT/API authorized photo viewer clears on sign-out and a failed re-read drops earlier cached bytes',
    (tester) async {
      final context = await host(tester);
      context.repository.messages = [
        const ConversationMessage(
          id: 'photo-message',
          original: '',
          originalLanguage: null,
          photoIds: ['photo'],
          at: 100,
          fromHelpy: false,
          mine: false,
        ),
      ];
      context.repository.image = Right(syntheticImage());
      await tester.tap(find.byKey(const ValueKey('dialog-job-chat')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('view-photo-photo')));
      await tester.pumpAndSettle();
      expect(
        find.descendant(of: find.byType(Dialog), matching: find.byType(Image)),
        findsOneWidget,
      );
      context.repository.image = const Left(ConversationFailure.unavailable);
      await context.cubit.loadPhoto('photo');
      await tester.pumpAndSettle();
      expect(context.cubit.state.photos, isEmpty);
      expect(find.byType(Image), findsNothing);
      context.cubit.edit('Unrelated text draft');
      context.repository.image = const Left(ConversationFailure.denied);
      await context.cubit.loadPhoto('photo');
      await tester.pumpAndSettle();
      expect(context.cubit.state.conversation, isNotNull);
      expect(context.cubit.state.draft, 'Unrelated text draft');
      expect(context.sessions.current, isNotNull);
      await context.sessions.signOut();
      await tester.pumpAndSettle();
      expect(context.cubit.state.conversation, isNull);
      expect(find.byType(Image), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );
}
