import 'package:flutter/widgets.dart';

import 'app.dart';
import 'core/dependencies.dart';
import 'core/user_feature_routes.dart';
import 'local_test_workbench.dart';
import 'features/notifications/data/android_device_notifications.dart';

Future<void> main() async {
  if (!const bool.fromEnvironment('HELPY_LOCAL_TEST')) {
    throw StateError('Isolated localTest configuration required');
  }
  WidgetsFlutterBinding.ensureInitialized();
  final dependencies = await configureDependencies();
  final routes = UserFeatureRoutes(
    catalog: dependencies.catalog,
    sessions: dependencies.sessionCubit,
    conversationCubit: dependencies.conversationCubit,
    supportCubit: dependencies.supportCubit,
    activityCubit: dependencies.activityCubit,
    addressCubit: dependencies.addressCubit,
  );
  final deviceNotifications = AndroidDeviceNotifications(
    dependencies.transport,
    dependencies.sessionRepository,
    dependencies.workspaceNavigation,
    routes,
  );
  dependencies.activityRepository.notificationPreferencesChanged =
      deviceNotifications.preferencesChanged;
  deviceNotifications.start();
  runApp(
    HelpyApp(
      sessions: dependencies.sessionCubit,
      workspaceNavigation: dependencies.workspaceNavigation,
      restoreSessionOnStart: true,
      notificationReads: dependencies.notificationReads,
      refreshCycle: dependencies.refreshCycle,
      featureRoutes: routes,
      catalog: dependencies.catalog,
      languageCubit: dependencies.languageCubit,
      catalogCubit: dependencies.catalogCubit,
      workspaceBuilder: (_) => LocalTestWorkbench(
        catalog: dependencies.catalog,
        sessions: dependencies.sessionCubit,
        addressCubit: dependencies.addressCubit,
        conversationCubit: dependencies.conversationCubit,
        supportCubit: dependencies.supportCubit,
        activityCubit: dependencies.activityCubit,
      ),
    ),
  );
}
