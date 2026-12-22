import 'dart:async';

import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/compact_time.dart';
import '../domain/conversation_repository.dart';

/// The server owns lifecycle and permission facts. The clock only formats the
/// countdown; an expired publication is not proof of a closed negotiation.
class NegotiationStatus extends StatefulWidget {
  const NegotiationStatus({
    required this.dialog,
    required this.catalog,
    required this.language,
    this.now,
    super.key,
  });

  final DialogSummary dialog;
  final FoundationCatalog catalog;
  final Language language;
  final int Function()? now;

  @override
  State<NegotiationStatus> createState() => _NegotiationStatusState();
}

class _NegotiationStatusState extends State<NegotiationStatus> {
  Timer? _timer;

  int get _now =>
      widget.now?.call() ?? DateTime.now().millisecondsSinceEpoch ~/ 1000;

  @override
  void initState() {
    super.initState();
    _configureTimer();
  }

  @override
  void didUpdateWidget(covariant NegotiationStatus oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.dialog.mode != widget.dialog.mode ||
        oldWidget.dialog.deadline != widget.dialog.deadline) {
      _configureTimer();
    }
  }

  void _configureTimer() {
    _timer?.cancel();
    _timer = null;
    final deadline = widget.dialog.deadline;
    if (widget.dialog.mode != ConversationMode.temporary ||
        deadline == null ||
        deadline <= _now) {
      return;
    }
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      setState(() {});
      if (deadline <= _now) {
        timer.cancel();
        _timer = null;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final dialog = widget.dialog;
    String t(UiKey key) => widget.catalog.ui(widget.language, key);
    if (dialog.mode == ConversationMode.closed) {
      return Center(
        child: Text(
          t(
            dialog.closedByExpiry ? UiKey.chatClosedByExpiry : UiKey.closedChat,
          ),
          textAlign: TextAlign.center,
        ),
      );
    }
    if (dialog.mode != ConversationMode.temporary) {
      return const SizedBox.shrink();
    }
    final deadline = dialog.deadline;
    final published = dialog.publishedAt;
    final remaining = deadline == null ? null : deadline - _now;
    final reservation =
        dialog.deadlineKind == ConversationDeadlineKind.reservation;
    final expired = remaining != null && remaining <= 0;
    final countdown = remaining != null && remaining > 0
        ? '${remaining ~/ 3600}:${(remaining % 3600 ~/ 60).toString().padLeft(2, '0')}:${(remaining % 60).toString().padLeft(2, '0')}'
        : null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (published != null)
              Text('${t(UiKey.published)} ${compactTime(published)}'),
            if (countdown != null)
              Text(
                reservation
                    ? '${t(UiKey.reservationDeadline)}: $countdown'
                    : published == null
                    ? '${t(UiKey.deadlineRemaining)}: $countdown'
                    : countdown,
                key: const ValueKey('publication-countdown'),
              ),
          ],
        ),
        if (expired)
          Text(
            t(
              !reservation && dialog.publicationProtected && dialog.canSend
                  ? UiKey.negotiationsContinue
                  : UiKey.negotiationTimeExpired,
            ),
          ),
      ],
    );
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}
