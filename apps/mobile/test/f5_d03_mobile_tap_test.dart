import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/core/user_feature_routes.dart';
import 'package:helpy_mobile/core/workspace/data/protected_workspace_repository.dart';
import 'package:helpy_mobile/core/workspace/domain/workspace_state.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_cubit.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_navigation.dart';
import 'package:helpy_mobile/features/activity/data/api_activity_repository.dart';
import 'package:helpy_mobile/features/activity/presentation/activity_cubit.dart';
import 'package:helpy_mobile/features/activity/presentation/activity_page.dart';
import 'package:helpy_mobile/features/messaging/data/api_conversation_repository.dart';
import 'package:helpy_mobile/features/messaging/presentation/conversation_cubit.dart';
import 'package:helpy_mobile/features/messaging/presentation/conversation_page.dart';
import 'package:helpy_mobile/features/notifications/data/android_device_notifications.dart';
import 'package:material_ui/material_ui.dart';

import 'f5_stand_fixture.dart';
import 'f5_storage_fixture.dart';

final class _Language implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.en);

  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

void main() {
  testWidgets(
    'D03 Mobile resolves a cold tap after session/workspace readiness and uses Inbox for an unavailable target',
    (tester) async {
      final stand = (await tester.runAsync(ControlledStand.open))!;
      final (api, fixture, storage) = (await tester.runAsync(
        () async =>
            (stand.transport(), stand.transport(), TestProtectedStorage()),
      ))!;
      final language = LanguageCubit(_Language());
      final repo = ApiSessionRepository(api, storage);
      final sessions = SessionCubit(repo);
      final workspace = WorkspaceCubit(
        ProtectedWorkspaceRepository(storage),
        repo,
        origin: stand.origin,
        localTest: true,
      );
      final navigation = WorkspaceNavigation(workspace);
      final routes = UserFeatureRoutes(
        catalog: wire.FoundationCatalog.fromJson(
          jsonDecode(
            File('../../packages/contracts/lib/src/catalog.json')
                .readAsStringSync(),
          ),
        ),
        sessions: sessions,
        conversationCubit: () => ConversationCubit(
          ApiConversationRepository(api, repo, storage),
          repo,
        ),
        supportCubit: () =>
            throw StateError('Expected exact chat, not a support list'),
        activityCubit: () =>
            ActivityCubit(ApiActivityRepository(api, repo, storage), repo),
      );
      final notifications = AndroidDeviceNotifications(
        api,
        repo,
        navigation,
        routes,
      );
      const channel = MethodChannel('org.helpy/notifications');
      final messenger = tester.binding.defaultBinaryMessenger;
      String? pendingTap;
      var consumed = 0;
      final chatScopes = <String?>[];
      messenger.setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'takeTap' && pendingTap != null) {
          consumed++;
          final id = pendingTap;
          pendingTap = null;
          return id;
        }
        if (call.method == 'chat') {
          chatScopes.add(call.arguments['id'] as String?);
        }
        return null;
      });
      Future<wire.PlatformInboxQueryView> inbox() async =>
          (await fixture.query(
                const wire.PlatformInboxQuery(cursor: null, limit: 50),
              )).getRight().toNullable()!
              as wire.PlatformInboxQueryView;
      Future<bool> messageRead() async {
        final state =
            (await fixture.query(
                  const wire.ReadStateQuery(
                    chatId: 'fixture-support',
                    eventIds: [],
                    inboxIds: [],
                  ),
                )).getRight().toNullable()!
                as wire.ReadStateQueryView;
        return state.chatMessages
            .singleWhere((value) => value.id == 'support-welcome')
            .read;
      }

      Future<void> waitFor(bool Function() condition, String reason) async {
        for (var i = 0; i < 120 && !condition(); i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 25)),
          );
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(condition(), true, reason: reason);
      }

      try {
        debugPrint('D03 tap: controlled stand ready');
        final token = (await tester.runAsync(
          () => stand.token(fixture, 'master'),
        ))!;
        fixture.openSession(token);
        final event = (await tester.runAsync(inbox))!.events.firstWhere(
          (event) =>
              event.type == 'chat_message' &&
              event.resource?.id == 'fixture-support',
        );
        expect(await tester.runAsync(messageRead), false);
        debugPrint('D03 tap: initial message unread');
        pendingTap = event.id;
        notifications.start();
        await tester.pumpWidget(
          BlocProvider.value(
            value: language,
            child: MaterialApp(
              navigatorKey: navigation.key,
              navigatorObservers: [navigation],
              home: const Scaffold(body: Text('Qualification home')),
            ),
          ),
        );
        notifications.didChangeAppLifecycleState(AppLifecycleState.resumed);
        expect(consumed, 0);
        final attached = await tester.runAsync(() => repo.attach(token));
        expect(attached?.isRight(), true);
        debugPrint('D03 tap: session attached');
        // The serialized fixture storage was created with the HTTP clients
        // in the real zone; do not await its queue directly in FakeAsync.
        expect(await tester.runAsync(workspace.begin), true);
        expect(consumed, 0);
        workspace.finish([], const WorkCatalogue());
        await waitFor(
          () => find.text('Synthetic support welcome').evaluate().isNotEmpty,
          'Authorized support history did not render',
        );
        expect(
          tester
              .widget<ConversationPage>(find.byType(ConversationPage))
              .initialChatId,
          'fixture-support',
        );
        expect(navigation.handles.single.route.screen, WorkScreen.chat);
        expect(chatScopes.last, 'fixture-support');
        expect(await tester.runAsync(messageRead), false);
        debugPrint('D03 tap: exact chat opened, no read on route resolution');

        notifications.didChangeAppLifecycleState(AppLifecycleState.paused);
        pendingTap = 'unavailable-notification';
        await tester.pump();
        expect(consumed, 1);
        notifications.didChangeAppLifecycleState(AppLifecycleState.resumed);
        await waitFor(
          () => find.byType(ActivityPage).evaluate().isNotEmpty,
          'Unavailable target did not open Inbox',
        );
        expect(navigation.handles.last.route.screen, WorkScreen.inbox);
        expect(chatScopes.last, isNull);
        expect(consumed, 2);
        debugPrint('D03 tap: unavailable target opened Inbox on resume');
        expect(tester.takeException(), isNull);
      } finally {
        try {
          await tester.pumpWidget(const SizedBox.shrink());
          // Keep the widget clock draining while stream cancellation crosses
          // back from the real HTTP zone. An unpumped await can deadlock here.
          var closed = false;
          final closing = () async {
            await notifications.dispose();
            await sessions.close();
            debugPrint('D03 tap: SessionCubit closed');
            await workspace.close();
            debugPrint('D03 tap: WorkspaceCubit closed');
            await language.close();
            await repo.dispose();
            closed = true;
          }();
          unawaited(closing);
          await waitFor(() => closed, 'Mobile test state did not close');
          await closing;
        } finally {
          fixture.close();
          api.close();
          messenger.setMockMethodCallHandler(channel, null);
          await tester.runAsync(stand.close);
          debugPrint('D03 tap: stand closed');
        }
      }
      expect(stand.errors.toString(), isEmpty);
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
