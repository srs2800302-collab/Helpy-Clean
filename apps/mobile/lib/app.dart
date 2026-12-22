import 'dart:async';

import 'package:flutter/foundation.dart' as foundation;
import 'package:material_ui/material_ui.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';

import 'core/design/helpy_theme.dart';
import 'core/localization/language_cubit.dart';
import 'core/session/presentation/session_cubit.dart';
import 'core/session/presentation/session_lifecycle.dart';
import 'core/user_feature_routes.dart';
import 'core/route_polling.dart';
import 'core/sync/presentation/addressed_refresh_cubit.dart';
import 'core/workspace/presentation/workspace_host.dart';
import 'core/workspace/presentation/workspace_cubit.dart';
import 'core/workspace/presentation/workspace_navigation.dart';
import 'features/activity/domain/activity_repository.dart';
import 'features/notifications/domain/notification_read_repository.dart';
import 'features/notifications/presentation/notification_read_scope.dart';
import 'core/session/domain/authentication_gateway.dart';
import 'features/foundation/presentation/foundation_page.dart';
import 'features/catalog/presentation/catalog_cubit.dart';
import 'features/catalog/presentation/catalog_page.dart';

class HelpyApp extends StatelessWidget {
  const HelpyApp({
    required this.catalog,
    required this.languageCubit,
    this.catalogCubit,
    this.navigatorKey,
    this.workspaceNavigation,
    this.workspaceBuilder,
    this.sessions,
    this.restoreSessionOnStart = false,
    this.featureRoutes,
    this.notificationReads,
    this.refreshCycle,
    this.authenticationGateway,
    super.key,
  }) : assert(!restoreSessionOnStart || sessions != null);

  final FoundationCatalog catalog;
  final LanguageCubit languageCubit;
  final CatalogCubit? catalogCubit;
  final GlobalKey<NavigatorState>? navigatorKey;
  final WorkspaceNavigation? workspaceNavigation;
  final WidgetBuilder? workspaceBuilder;
  final SessionCubit? sessions;
  final bool restoreSessionOnStart;
  final UserFeatureRoutes? featureRoutes;
  final NotificationReadRepository? notificationReads;
  final AddressedRefreshCubit? refreshCycle;
  final AuthenticationGateway? authenticationGateway;

  CatalogCubit _startCatalog() {
    final cubit = catalogCubit!;
    if (!foundation.kDebugMode || !restoreSessionOnStart) {
      unawaited(cubit.refresh());
      return cubit;
    }
    final watch = Stopwatch()..start();
    unawaited(
      cubit.refresh().then((_) {
        if (!cubit.isClosed) {
          foundation.debugPrint(
            'HELPY_STARTUP catalog_refresh_finished '
            'elapsed_ms=${watch.elapsedMilliseconds} '
            'catalog_ready=${cubit.state.catalogue != null} '
            'failed=${cubit.state.failure != null}',
          );
        }
      }),
    );
    return cubit;
  }

  @override
  Widget build(BuildContext context) => MultiBlocProvider(
    providers: [
      BlocProvider<LanguageCubit>(create: (_) => languageCubit),
      if (workspaceNavigation != null)
        BlocProvider<WorkspaceCubit>(
          create: (_) => workspaceNavigation!.cubit,
          lazy: false,
        ),
      if (catalogCubit != null)
        BlocProvider<CatalogCubit>(create: (_) => _startCatalog()),
    ],
    child: BlocBuilder<LanguageCubit, LanguageState>(
      builder: (context, state) => MaterialApp(
        debugShowCheckedModeBanner: false,
        navigatorKey: workspaceNavigation?.key ?? navigatorKey,
        navigatorObservers: [featureRouteObserver, ?workspaceNavigation],
        title: catalog.text(state.language, TextKey.title),
        locale: Locale(state.language.name),
        supportedLocales: Language.values
            .map((language) => Locale(language.name))
            .toList(growable: false),
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        builder: (context, child) {
          final session = sessions,
              reads = notificationReads,
              routes = featureRoutes;
          if (session == null) return child!;
          final content = reads == null || routes == null
              ? child!
              : NotificationReadScope(
                  repository: reads,
                  refreshCycle: refreshCycle,
                  sessions: session,
                  openInbox: (routeContext) {
                    if (session.repository.current != null) {
                      unawaited(
                        routes.push(
                          routeContext,
                          routes.activity(routeContext, ActivitySection.inbox),
                          route: UserFeatureRoutes.activityRoute(
                            ActivitySection.inbox,
                          ),
                        ),
                      );
                    }
                  },
                  child: child!,
                );
          final navigation = workspaceNavigation;
          return SessionLifecycle(
            sessions: session,
            restoreOnStart: restoreSessionOnStart,
            catalog: catalog,
            child: navigation == null || routes == null || catalogCubit == null
                ? content
                : WorkspaceHost(
                    navigation: navigation,
                    sessions: session,
                    root: _catalogHome(),
                    routes: routes,
                    child: content,
                  ),
          );
        },
        theme: HelpyDesign.theme(),
        home: catalogCubit == null
            ? FoundationPage(catalog: catalog)
            : _catalogHome(),
      ),
    ),
  );

  CatalogPage _catalogHome() => CatalogPage(
    catalog: catalog,
    workspaceBuilder: workspaceBuilder,
    supportBuilder: featureRoutes?.support,
    notificationBuilder: featureRoutes == null
        ? null
        : (context) =>
              featureRoutes!.activity(context, ActivitySection.preferences),
    sessionAvailable: () => sessions?.repository.current != null,
    authenticationGateway: authenticationGateway,
    openAddress: featureRoutes?.address,
  );
}
