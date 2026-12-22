import 'package:material_ui/material_ui.dart';

import '../domain/workspace_state.dart';
import 'workspace_cubit.dart';

MaterialPageRoute<T> workingRoute<T>(
  WorkRoute route,
  WidgetBuilder builder, {
  WorkHandle? handle,
}) => MaterialPageRoute<T>(
  settings: RouteSettings(arguments: handle ?? WorkHandle(route)),
  builder: builder,
);

final class WorkspaceNavigation extends NavigatorObserver {
  WorkspaceNavigation(this.cubit);
  final WorkspaceCubit cubit;
  final key = GlobalKey<NavigatorState>();
  final _stack = <Route<Object?>>[];
  List<WorkHandle> get handles => [
    for (final route in _stack)
      if (route.settings.arguments case final WorkHandle handle) handle,
  ];
  void removePrivateRoutes({bool removeForms = true}) {
    final first = _stack.indexWhere((route) {
      final args = route.settings.arguments;
      return args is WorkHandle &&
          (args.route.requiresSession ||
              args.route.screen == WorkScreen.address ||
              (removeForms && args.route.screen == WorkScreen.form));
    });
    if (first < 1) return;
    final target = _stack[first - 1];
    key.currentState?.popUntil((route) => identical(route, target));
  }

  void _changed() => cubit.routes(handles);
  @override
  void didPush(Route<Object?> route, Route<Object?>? previousRoute) {
    _stack.add(route);
    _changed();
  }

  @override
  void didPop(Route<Object?> route, Route<Object?>? previousRoute) {
    _stack.remove(route);
    _changed();
  }

  @override
  void didRemove(Route<Object?> route, Route<Object?>? previousRoute) {
    _stack.remove(route);
    _changed();
  }

  @override
  void didReplace({Route<Object?>? newRoute, Route<Object?>? oldRoute}) {
    final index = oldRoute == null ? -1 : _stack.indexOf(oldRoute);
    if (index >= 0) {
      if (newRoute == null) {
        _stack.removeAt(index);
      } else {
        _stack[index] = newRoute;
      }
    } else if (newRoute != null) {
      _stack.add(newRoute);
    }
    _changed();
  }
}

/// Optional dependency for previews/tests; the application supplies it once.
class WorkspaceAccess extends InheritedWidget {
  const WorkspaceAccess({
    required this.cubit,
    required this.home,
    required this.phase,
    required super.child,
    super.key,
  });
  final WorkHandle home;
  final WorkspacePhase phase;
  final WorkspaceCubit cubit;
  static WorkspaceBinding? of(BuildContext context) {
    final access = context
        .dependOnInheritedWidgetOfExactType<WorkspaceAccess>();
    final route = ModalRoute.of(context);
    if (access == null || route == null) return null;
    final args = route.settings.arguments;
    final handle = args is WorkHandle
        ? args
        : route.isFirst
        ? access.cubit.home
        : null;
    return handle == null ? null : WorkspaceBinding(access.cubit, handle);
  }

  @override
  bool updateShouldNotify(WorkspaceAccess oldWidget) =>
      oldWidget.cubit != cubit ||
      oldWidget.home != home ||
      oldWidget.phase != phase;
}

final class WorkspaceBinding {
  const WorkspaceBinding(this.cubit, this.handle);
  final WorkspaceCubit cubit;
  final WorkHandle handle;
  WorkView get view => cubit.state.view(handle);
  void update(WorkView Function(WorkView) change) =>
      cubit.update(handle, change);
  void revoke() => cubit.revoke(handle);
}

/// Ordinary scroll positions are restored only after authorized/current data
/// has laid out. Conversation history uses its existing identity-based seek.
typedef WorkScrollTarget = ({double offset, bool exact});

final class WorkspaceScroll {
  WorkspaceScroll(this.controller);
  final ScrollController controller;
  WorkspaceBinding? _binding;
  WorkAnchor? Function()? _anchor;
  bool _restored = false,
      _scheduled = false,
      _listening = false,
      _disposed = false;
  bool get restored => _restored;
  void bind(
    BuildContext context, {
    required bool ready,
    WorkAnchor? Function()? anchor,
    WorkScrollTarget? Function(WorkView)? resolve,
  }) {
    final next = WorkspaceAccess.of(context);
    if (next == null) return;
    if (!identical(next.handle, _binding?.handle)) {
      _binding = next;
      _restored = false;
      _scheduled = false;
    }
    _anchor = anchor;
    if (!_listening) {
      controller.addListener(_capture);
      _listening = true;
    }
    if (!ready || !next.cubit.ready || _restored || _scheduled) return;
    _scheduled = true;
    final saved = next.view;
    void position(int attempt) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_disposed || !identical(next.handle, _binding?.handle)) return;
        if (_restored ||
            !controller.hasClients ||
            !controller.position.hasContentDimensions ||
            !next.cubit.ready) {
          _scheduled = false;
          return;
        }
        final metrics = controller.position;
        final target = resolve?.call(saved);
        final offset = (target?.offset ?? saved.scroll)
            .clamp(metrics.minScrollExtent, metrics.maxScrollExtent)
            .toDouble();
        final changed = (metrics.pixels - offset).abs() > 0.5;
        if (changed) controller.jumpTo(offset);
        if (target != null && !target.exact && attempt < 12 && changed) {
          position(attempt + 1);
          return;
        }
        _scheduled = false;
        _restored = true;
      });
      WidgetsBinding.instance.ensureVisualUpdate();
    }

    position(0);
  }

  void _capture() {
    if (!_restored ||
        !controller.hasClients ||
        !controller.position.hasContentDimensions) {
      return;
    }
    final offset = controller.offset;
    if (offset.isFinite && offset >= 0) {
      final anchor = _anchor?.call();
      _binding?.update((v) => v.copy(scroll: offset, anchor: anchor));
    }
  }

  void dispose() {
    _disposed = true;
    if (_listening) controller.removeListener(_capture);
    _binding = null;
    _restored = true;
  }
}
