import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

class RecordPagination extends StatelessWidget {
  const RecordPagination({
    required this.catalog,
    required this.language,
    required this.count,
    this.more,
    super.key,
  });
  final FoundationCatalog catalog;
  final Language language;
  final int count;
  final VoidCallback? more;
  @override
  Widget build(BuildContext context) {
    final key = count % 10 == 1 && count % 100 != 11
        ? UiKey.shownRecord
        : count % 10 >= 2 &&
              count % 10 <= 4 &&
              !(count % 100 >= 12 && count % 100 <= 14)
        ? UiKey.shownFewRecords
        : UiKey.shownRecords;
    return Row(
      children: [
        Expanded(
          child: Text(
            catalog.ui(language, key).replaceAll('{count}', '$count'),
          ),
        ),
        if (more != null)
          TextButton(
            onPressed: more,
            child: Text(catalog.ui(language, UiKey.loadMore)),
          ),
      ],
    );
  }
}
