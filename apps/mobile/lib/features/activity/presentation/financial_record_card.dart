import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../domain/activity_repository.dart';
import '../../../core/compact_time.dart';
import '../../../core/design/helpy_theme.dart';
import 'repayment_instruction_card.dart';

class FinancialRecordCard extends StatelessWidget {
  const FinancialRecordCard({
    required this.record,
    required this.catalog,
    required this.language,
    this.openChat,
    super.key,
  });
  final FinancialEntry record;
  final FoundationCatalog catalog;
  final Language language;
  final void Function(String)? openChat;

  @override
  Widget build(BuildContext context) {
    String t(UiKey key) => catalog.ui(language, key);
    String date(int at) => compactTime(at);

    return Card(
      key: ValueKey('financial-${record.id}'),
      child: Padding(
        padding: const EdgeInsets.all(HelpyDesign.cardPadding),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (record.at > 0)
              Text(
                date(record.at),
                style: Theme.of(context).textTheme.labelSmall,
              ),
            Text(
              [
                catalog.code(language, record.kind),
                if (record.jobId != null)
                  '${t(UiKey.jobContext)} ${record.jobId}',
              ].join(' · '),
            ),
            Text(
              '${t(record.kind == 'repayment' ? UiKey.requestedAmount : UiKey.amount)}: ${record.amount} THB',
            ),
            Text(
              record.state == 'agreed'
                  ? t(UiKey.awaitingReceipt)
                  : catalog.code(language, record.state),
            ),
            if (record.agreedAmount != null)
              Text('${t(UiKey.agreedAmount)}: ${record.agreedAmount} THB'),
            if (record.method != null)
              Text(catalog.code(language, record.method!)),
            if (record.instruction case final instruction?)
              RepaymentInstructionCard(
                value: instruction,
                catalog: catalog,
                language: language,
              ),
            if (record.instructionHistory.any(
              (value) => value.agreementId != record.instruction?.agreementId,
            ))
              ExpansionTile(
                title: Text(t(UiKey.instructionHistory)),
                children: [
                  for (final instruction in record.instructionHistory.where(
                    (value) =>
                        value.agreementId != record.instruction?.agreementId,
                  ))
                    RepaymentInstructionCard(
                      value: instruction,
                      catalog: catalog,
                      language: language,
                      active: false,
                    ),
                ],
              ),
            if (record.receipt case final receipt?) ...[
              Text('${t(UiKey.receivedAmount)}: ${receipt.amount} THB'),
              Text(
                '${t(UiKey.receipt)}: ${record.publicReceiptNumber ?? t(UiKey.receiptNumberPending)}',
              ),
              if (record.receivedAt != null)
                Text('${t(UiKey.receivedAt)}: ${date(record.receivedAt!)}'),
            ],
            if (record.supportChatId != null && openChat != null)
              Center(
                child: TextButton(
                  onPressed: () => openChat!(record.supportChatId!),
                  child: Text(
                    t(UiKey.openSupportChat),
                    textAlign: TextAlign.center,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
