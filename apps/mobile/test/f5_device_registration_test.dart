import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/api_transport.dart';
import 'package:helpy_mobile/core/session/data/api_session_repository.dart';
import 'package:helpy_mobile/core/session/presentation/session_cubit.dart';
import 'package:helpy_mobile/core/user_feature_routes.dart';
import 'package:helpy_mobile/core/workspace/data/protected_workspace_repository.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_cubit.dart';
import 'package:helpy_mobile/core/workspace/presentation/workspace_navigation.dart';
import 'package:helpy_mobile/features/notifications/data/android_device_notifications.dart';
import 'package:helpy_mobile/features/activity/data/api_activity_repository.dart';
import 'package:material_ui/material_ui.dart';

import 'f5_storage_fixture.dart';

class _RealHttp extends HttpOverrides {}

class _PollTimer implements Timer {
  _PollTimer(this.callback);
  final void Function(Timer) callback;
  @override
  bool isActive = true;
  @override
  int tick = 0;
  @override
  void cancel() {
    isActive = false;
  }

  void fire() {
    if (isActive) {
      tick++;
      callback(this);
    }
  }
}

void main() {
  testWidgets(
    'R70 FCM registration settles without polling or writes until a real change',
    (tester) async {
      int settings = 0,
          registrations = 0,
          unbinds = 0,
          permissions = 0,
          bindingUpdates = 0;
      var token = 'synthetic-token-original';
      String? nativeBinding;
      final server = (await tester.runAsync(
        () => HttpServer.bind(InternetAddress.loopbackIPv4, 0),
      ))!;
      await tester.runAsync(() async {
        server.listen((request) async {
          final body = jsonDecode(
            await utf8.decoder.bind(request).join(),
          ) as Map<String, Object?>;
          Object value;
          if (request.uri.path == '/api/v1/notifications/device') {
            if (body['token'] == null) {
              unbinds++;
              value = {'bindingId': null};
            } else {
              registrations++;
              value = {
                'bindingId': registrations.toRadixString(16).padLeft(64, '0'),
              };
            }
          } else if (request.uri.path == '/api/v1/commands') {
            value = {'kind': 'preferences', 'id': null};
          } else {
            final type = (body['query'] as Map<String, Object?>)['type'];
            if (type == 'notification_settings') {
              settings++;
              value = wire.NotificationSettingsQueryView(
                preference: const wire.NotificationPreference(
                  userId: 'synthetic-user',
                  role: 'client',
                  channels: ['fcm'],
                  eventTypes: ['chat_message'],
                  soundRequested: true,
                ),
                channels: const ['fcm'],
                eventTypes: const ['chat_message'],
              ).toJson();
            } else {
              if (type != 'session') {
                throw StateError('Unexpected query: $type');
              }
              value = const wire.SessionQueryView(
                userId: 'synthetic-user',
                role: 'client',
                displayName: 'Synthetic',
                capabilities: wire.SessionCapabilities(
                  catalog: false,
                  support: false,
                  policy: false,
                  settingsAdmitted: false,
                  audit: false,
                ),
              ).toJson();
            }
          }
          request.response.headers.contentType = ContentType.json;
          request.response.write(jsonEncode({'ok': true, 'value': value}));
          await request.response.close();
        });
      });
      final api = (await tester.runAsync(
        () async => ApiTransport(
          baseUrl: 'http://127.0.0.1:${server.port}',
          localTest: true,
          client: _RealHttp().createHttpClient(null),
        ),
      ))!;
      final storage = TestProtectedStorage(),
          repo = ApiSessionRepository(api, TestProtectedStorage());
      final session = SessionCubit(repo),
          workspace = WorkspaceCubit(
            ProtectedWorkspaceRepository(storage),
            repo,
            origin: api.baseUrl,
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
        sessions: session,
        conversationCubit: () => throw StateError('No chat'),
        supportCubit: () => throw StateError('No support'),
        activityCubit: () => throw StateError('No route'),
      );
      late _PollTimer poll;
      final notifications = AndroidDeviceNotifications(
        api,
        repo,
        navigation,
        routes,
        schedulePoll: (interval, callback) {
          expect(interval, const Duration(minutes: 1));
          return poll = _PollTimer(callback);
        },
      );
      final activity = ApiActivityRepository(api, repo, storage);
      activity.notificationPreferencesChanged =
          notifications.preferencesChanged;
      const channel = MethodChannel('org.helpy/notifications');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(channel, (call) async {
        switch (call.method) {
          case 'device':
            return 'a' * 64;
          case 'token':
            return token;
          case 'binding':
            nativeBinding = (call.arguments as Map)['id'] as String?;
            bindingUpdates++;
            return null;
          case 'permission':
            permissions++;
            return null;
          default:
            return null;
        }
      });
      Future<void> waitUntil(bool Function() predicate) async {
        for (var n = 0; n < 100; n++) {
          if (predicate()) return;
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
        fail('Expected asynchronous device state was not reached');
      }

      try {
        await tester.runAsync(() async {
          notifications.start();
          notifications.didChangeAppLifecycleState(AppLifecycleState.resumed);
          expect((await repo.attach('synthetic-session')).isRight(), isTrue);
          await waitUntil(
            () =>
                registrations == 1 && permissions == 1 && nativeBinding != null,
          );
        });
        final first = nativeBinding;
        await tester.runAsync(() async {
          for (var i = 0; i < 3; i++) {
            poll.fire();
          }
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        expect(settings, 1);
        expect(registrations, 1);
        await tester.runAsync(() async {
          expect(
            (await activity.preferences(
              ['chat_message'],
              ['fcm'],
              true,
            )).isRight(),
            isTrue,
          );
          await waitUntil(() => settings == 2 && permissions == 2);
        });
        expect(registrations, 1);
        expect(nativeBinding, first);
        token = 'synthetic-token-rotated';
        await tester.runAsync(() async {
          await messenger.handlePlatformMessage(
            channel.name,
            const StandardMethodCodec().encodeMethodCall(
              const MethodCall('tokenChanged'),
            ),
            (_) {},
          );
          await waitUntil(
            () =>
                registrations == 2 &&
                permissions == 3 &&
                nativeBinding != first,
          );
        });
        await tester.runAsync(() async {
          poll.fire();
          poll.fire();
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        expect(registrations, 2);
        expect(settings, 3);
        await tester.runAsync(() async {
          notifications.didChangeAppLifecycleState(AppLifecycleState.resumed);
          await waitUntil(() => registrations == 3 && permissions == 4);
          await HttpOverrides.runZoned(
            () => repo.signOut(),
            createHttpClient: (context) =>
                _RealHttp().createHttpClient(context),
          );
          await waitUntil(() => unbinds == 1 && nativeBinding == null);
        });
        expect(bindingUpdates, greaterThanOrEqualTo(4));
      } finally {
        await tester.runAsync(() async {
          await notifications.dispose();
          await session.close();
          await workspace.close();
          await repo.dispose();
          api.close();
          await server.close(force: true);
        });
        messenger.setMockMethodCallHandler(channel, null);
      }
    },
  );
}
