import 'package:flutter/widgets.dart';

final featureRouteObserver = RouteObserver<ModalRoute<dynamic>>();

mixin RoutePolling<T extends StatefulWidget> on State<T> implements RouteAware {
  ModalRoute<dynamic>? _observed;
  void startRoutePolling();
  void stopRoutePolling();

  // Match the global read scope: only a resumed app may poll. Null is
  // permitted before the platform has delivered its initial lifecycle state.
  bool get routePollingForeground {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    return lifecycle == null || lifecycle == AppLifecycleState.resumed;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final route = ModalRoute.of(context);
    if (route != _observed) {
      featureRouteObserver.unsubscribe(this);
      _observed = route;
      if (route != null) featureRouteObserver.subscribe(this, route);
    }
  }

  @override
  void didPush() {
    if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.paused) {
      startRoutePolling();
    }
  }

  @override
  void didPopNext() {
    if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.paused) {
      startRoutePolling();
    }
  }

  @override
  void didPushNext() => stopRoutePolling();
  @override
  void didPop() => stopRoutePolling();
  @override
  void dispose() {
    featureRouteObserver.unsubscribe(this);
    stopRoutePolling();
    super.dispose();
  }
}
