import 'package:material_ui/material_ui.dart';

/// The standard pull-to-refresh gesture at the leading edge of live data screens.
class DataRefresh extends StatefulWidget {
  const DataRefresh({
    required this.onRefresh,
    required this.child,
    this.enabled = true,
    super.key,
  });

  final Future<void> Function() onRefresh;
  final Widget child;
  final bool enabled;

  @override
  State<DataRefresh> createState() => _DataRefreshState();
}

class _DataRefreshState extends State<DataRefresh> {
  bool _refreshing = false;

  Future<void> _refresh() async {
    setState(() => _refreshing = true);
    try {
      await widget.onRefresh();
    } finally {
      if (mounted) setState(() => _refreshing = false);
    }
  }

  @override
  Widget build(BuildContext context) => !widget.enabled
      ? widget.child
      : RefreshIndicator(
          notificationPredicate: (notification) =>
              notification.depth == 0 &&
              notification.context
                      ?.findAncestorWidgetOfExactType<EditableText>() ==
                  null,
          onRefresh: _refresh,
          child: _PullRefresh(active: _refreshing, child: widget.child),
        );
}

class _PullRefresh extends InheritedWidget {
  const _PullRefresh({required this.active, required super.child});
  final bool active;

  @override
  bool updateShouldNotify(_PullRefresh oldWidget) => active != oldWidget.active;
}

/// Preserve progress for work that is not already indicated by the pull gesture.
class DataProgress extends StatelessWidget {
  const DataProgress({required this.loading, this.busy = false, super.key});
  final bool loading, busy;

  @override
  Widget build(BuildContext context) {
    final pull = context.dependOnInheritedWidgetOfExactType<_PullRefresh>();
    if (pull?.active == true || (!busy && !loading)) {
      return const SizedBox.shrink();
    }
    return const Center(
      child: SizedBox.square(
        dimension: 20,
        child: CircularProgressIndicator(strokeWidth: 2),
      ),
    );
  }
}
