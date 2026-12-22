import 'package:flutter/services.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../domain/activity_repository.dart';
import 'payment_qr.dart';

class RepaymentInstructionCard extends StatefulWidget {
  const RepaymentInstructionCard({
    required this.value,
    required this.catalog,
    required this.language,
    this.active = true,
    super.key,
  });
  final RepaymentInstructionDetails value;
  final FoundationCatalog catalog;
  final Language language;
  final bool active;
  @override
  State<RepaymentInstructionCard> createState() =>
      _RepaymentInstructionCardState();
}

class _RepaymentInstructionCardState extends State<RepaymentInstructionCard> {
  late Future<Uint8List?> _qr = paymentQr(widget.value.configuration.qrPng);
  @override
  void didUpdateWidget(RepaymentInstructionCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.value.configuration.qrPng !=
        widget.value.configuration.qrPng) {
      _qr = paymentQr(widget.value.configuration.qrPng);
    }
  }

  @override
  Widget build(BuildContext context) {
    final value = widget.value,
        catalog = widget.catalog,
        language = widget.language,
        active = widget.active;
    String t(UiKey key) => catalog.ui(language, key);
    final method = value.configuration;
    Future<void> act(Future<void> Function() action) async {
      try {
        await action();
        if (context.mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text(t(UiKey.saved))));
        }
      } catch (_) {
        if (context.mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text(t(UiKey.loadFailed))));
        }
      }
    }

    final details = [
      if (method.recipient != null)
        '${t(UiKey.paymentRecipient)}: ${method.recipient}',
      if (method.bank != null) '${t(UiKey.paymentBank)}: ${method.bank}',
      if (method.account != null)
        '${t(UiKey.paymentAccount)}: ${method.account}',
      if (method.promptPayId != null)
        '${t(UiKey.paymentPromptPayId)}: ${method.promptPayId}',
      method.instruction,
    ].join('\n');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(t(active ? UiKey.paymentInstruction : UiKey.instructionHistory)),
        Text('${value.amount} ${value.currency}'),
        SelectableText(details),
        if (active && (method.account != null || method.promptPayId != null))
          TextButton(
            onPressed: () =>
                act(() => Clipboard.setData(ClipboardData(text: details))),
            child: Text(t(UiKey.copyIdentifier)),
          ),
        if (method.qrPng != null)
          FutureBuilder<Uint8List?>(
            key: ValueKey(method.qrPng),
            future: _qr,
            builder: (_, snapshot) {
              final bytes = snapshot.data;
              if (bytes == null) {
                return Text(
                  t(
                    snapshot.connectionState == ConnectionState.done
                        ? UiKey.loadFailed
                        : UiKey.loading,
                  ),
                );
              }
              return Column(
                children: [
                  Image.memory(
                    bytes,
                    width: 180,
                    height: 180,
                    errorBuilder: (_, _, _) => Text(t(UiKey.loadFailed)),
                  ),
                  if (active)
                    TextButton(
                      onPressed: () => act(() async {
                        final result = await const MethodChannel(
                          'org.helpy/payment-qr',
                        ).invokeMethod<bool>('save', bytes);
                        if (result != true) throw StateError('Not saved');
                      }),
                      child: Text(t(UiKey.saveQr)),
                    ),
                ],
              );
            },
          ),
        if (active && method.actionUrl != null)
          TextButton(
            onPressed: () => act(() async {
              final url = Uri.parse(method.actionUrl!);
              if (url.scheme != 'https' ||
                  !await launchUrl(url, mode: LaunchMode.externalApplication)) {
                throw StateError('Unavailable');
              }
            }),
            child: Text(t(UiKey.paymentAction)),
          ),
      ],
    );
  }
}
