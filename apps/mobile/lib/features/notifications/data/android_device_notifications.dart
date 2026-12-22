import 'dart:async';

import 'package:flutter/services.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:material_ui/material_ui.dart';

import '../../../core/api_transport.dart';
import '../../../core/session/data/api_session_repository.dart';
import '../../../core/user_feature_routes.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';

final class AndroidDeviceNotifications with WidgetsBindingObserver {
  AndroidDeviceNotifications(
    this.api,
    this.sessions,
    this.navigation,
    this.routes, {
    Timer Function(Duration, void Function(Timer))? schedulePoll,
  }) : _schedulePoll = schedulePoll ?? Timer.periodic;

  final ApiTransport api;
  final ApiSessionRepository sessions;
  final WorkspaceNavigation navigation;
  final UserFeatureRoutes routes;
  final Timer Function(Duration, void Function(Timer)) _schedulePoll;
  static const _platform = MethodChannel('org.helpy/notifications');
  bool _active = false,
      _started = false,
      _attached = false,
      _running = false,
      _checkingTap = false;
  String? _lastChat;
  ({int epoch, String device, String token})? _registered;
  int? _settledEpoch;
  bool _queued = false, _verifyQueued = false;
  late final StreamSubscription<Object?> _workspace;
  late final StreamSubscription<Object?> _identity;
  late final Timer _poll;

  void start() {
    if (_started) return;
    _started = true;
    _active =
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
    _platform.setMethodCallHandler((call) async {
      if (call.method == 'tokenChanged') {
        _settledEpoch = null;
        unawaited(_register());
      }
      if (call.method == 'tap') unawaited(_tap());
    });
    _workspace = navigation.cubit.stream.listen((_) {
      unawaited(_openChat());
      unawaited(_tap());
    });
    _identity = sessions.changes.listen((value) {
      if (value != null) {
        _attached = true;
        unawaited(_tap());
        if (_registered?.epoch != sessions.epoch) _registered = null;
        if (_settledEpoch != sessions.epoch) unawaited(_register());
      } else if (_attached) {
        _attached = false;
        _registered = null;
        _settledEpoch = null;
        unawaited(_native<Object>('binding', {'id': null}));
      }
    });
    sessions.retireDeviceNotifications = _unbind;
    _poll = _schedulePoll(const Duration(minutes: 1), (_) {
      if (_settledEpoch != sessions.epoch) unawaited(_register());
    });
  }

  Future<T?> _native<T>(String method, [Map<String, Object?>? args]) async {
    try {
      return await _platform.invokeMethod<T>(method, args);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _active = state == AppLifecycleState.resumed;
    if (_active) {
      unawaited(_openChat());
      unawaited(_tap());
      unawaited(_register(verify: true));
    }
  }

  void preferencesChanged() {
    _settledEpoch = null;
    unawaited(_register());
  }

  Future<void> _openChat() async {
    final current = navigation.handles.lastOrNull;
    final chat = !navigation.cubit.ready || current == null
        ? null
        : switch (current.route.screen) {
            WorkScreen.chat => current.route.id,
            WorkScreen.dialogs => navigation.cubit.state.view(current).dialog,
            _ => null,
          };
    if (_lastChat == chat) return;
    _lastChat = chat;
    await _native<Object>('chat', {'id': chat});
  }

  String? _binding(Object? value) {
    if (value is! Map<String, Object?> ||
        value.length != 1 ||
        !value.containsKey('bindingId')) {
      throw const FormatException('Invalid push binding');
    }
    final id = value['bindingId'];
    if (id == null) return null;
    if (id is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(id)) {
      throw const FormatException('Invalid push binding identifier');
    }
    return id;
  }

  Future<void> _register({bool verify = false}) async {
    if (!_active || sessions.current == null || !_started) return;
    if (_running) {
      _queued = true;
      _verifyQueued = _verifyQueued || verify;
      return;
    }
    _running = true;
    final generation = sessions.epoch;
    bool current() =>
        _started && sessions.epoch == generation && sessions.current != null;
    try {
      final settings = (await api.query(const wire.NotificationSettingsQuery()))
          .getRight()
          .toNullable();
      if (!current() || settings is! wire.NotificationSettingsQueryView) return;
      if (!settings.channels.contains('fcm')) {
        if (_registered != null) {
          await _native<Object>('binding', {'id': null});
          _registered = null;
        }
        if (current()) _settledEpoch = generation;
        return;
      }
      final device = await _native<String>('device');
      final token = await _native<String>('token');
      if (device == null || token == null || !current()) return;
      final registration = (epoch: generation, device: device, token: token);
      if (verify || _registered != registration) {
        final result = await api.post(
          wire.methodRoutes['notificationDevice']!,
          wire.NotificationDeviceEnvelope(
            device: device,
            token: token,
          ).toJson(),
          _binding,
          mutation: true,
        );
        final id = result.getRight().toNullable();
        if (!current() || id == null) {
          if (current()) _settledEpoch = null;
          return;
        }
        await _native<Object>('binding', {'id': id});
        if (!current()) return;
        _registered = registration;
      }
      _settledEpoch = generation;
      if (settings.preference?.channels.contains('fcm') == true) {
        await _native<Object>('permission');
      }
    } finally {
      _running = false;
      if (_queued) {
        final nextVerify = _verifyQueued;
        _queued = false;
        _verifyQueued = false;
        unawaited(_register(verify: nextVerify));
      }
    }
  }

  Future<void> _unbind(String session) async {
    _registered = null;
    _settledEpoch = null;
    await _native<Object>('binding', {'id': null});
    final device = await _native<String>('device');
    if (device == null) return;
    // The main transport has already cancelled this session's in-flight work.
    final detach = ApiTransport(
      baseUrl: api.baseUrl,
      localTest: api.localTest,
      timeout: const Duration(seconds: 2),
    );
    try {
      await detach.post(
        wire.methodRoutes['notificationDevice']!,
        wire.NotificationDeviceEnvelope(device: device, token: null).toJson(),
        _binding,
        session: session,
        mutation: true,
      );
    } finally {
      detach.close();
    }
  }

  Future<void> _tap() async {
    if (!_active ||
        _checkingTap ||
        !navigation.cubit.ready ||
        sessions.current == null) {
      return;
    }
    final generation = sessions.epoch;
    _checkingTap = true;
    try {
      final id = await _native<String>('takeTap');
      if (id == null || generation != sessions.epoch) return;
      final result = (await api.query(
        wire.NotificationTargetQuery(eventId: id),
      )).getRight().toNullable();
      if (!navigation.cubit.ready || generation != sessions.epoch || !_active) {
        return;
      }
      final target = result is wire.NotificationTargetQueryView
          ? result.target
          : null;
      final destination = switch (target?.kind) {
        'chat' || 'support' => WorkRoute(WorkScreen.chat, target!.id),
        'job' => WorkRoute(WorkScreen.jobResource, target!.id),
        'repayment' => WorkRoute(WorkScreen.repaymentResource, target!.id),
        _ => const WorkRoute(WorkScreen.inbox),
      };
      final current = navigation.handles.lastOrNull?.route;
      if (current?.screen == destination.screen &&
          current?.id == destination.id) {
        return;
      }
      final page = routes.restorePage(destination);
      if (page != null) {
        unawaited(
          navigation.key.currentState?.push<void>(
            workingRoute(destination, (_) => page),
          ),
        );
      }
    } finally {
      _checkingTap = false;
    }
  }

  Future<void> dispose() async {
    if (!_started) return;
    _started = false;
    _active = false;
    WidgetsBinding.instance.removeObserver(this);
    _platform.setMethodCallHandler(null);
    sessions.retireDeviceNotifications = null;
    _poll.cancel();
    await _workspace.cancel();
    await _identity.cancel();
  }
}
