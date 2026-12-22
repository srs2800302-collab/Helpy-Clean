import 'dart:async';

import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import 'compact_time.dart';

class DeadlineLabel extends StatefulWidget {
  const DeadlineLabel({
    required this.deadline,
    required this.catalog,
    required this.language,
    this.label = UiKey.deadlineRemaining,
    super.key,
  });
  final int deadline;
  final FoundationCatalog catalog;
  final Language language;
  final UiKey label;
  @override
  State<DeadlineLabel> createState() => _DeadlineLabelState();
}

class _DeadlineLabelState extends State<DeadlineLabel> {
  Timer? _timer;
  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final remaining =
            widget.deadline - DateTime.now().millisecondsSinceEpoch ~/ 1000,
        date = compactTime(widget.deadline);
    String t(UiKey key) => widget.catalog.ui(widget.language, key);
    return Text(
      '${t(widget.label)}: $date · ${remaining <= 0 ? t(UiKey.deadlineExpired) : '${remaining ~/ 3600}:${(remaining % 3600 ~/ 60).toString().padLeft(2, '0')}:${(remaining % 60).toString().padLeft(2, '0')}'}',
    );
  }
}
