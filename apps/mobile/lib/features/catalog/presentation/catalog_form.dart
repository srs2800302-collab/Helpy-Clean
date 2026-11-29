import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/localization/language_cubit.dart';
import '../domain/catalog_repository.dart';
import 'catalog_copy.dart';
import 'catalog_cubit.dart';

class CatalogForm extends StatelessWidget {
  const CatalogForm({required this.catalog, required this.onSelect, super.key});
  final FoundationCatalog catalog;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    final locale = language.name, resources = catalog;
    String t(UiKey key) => resources.ui(language, key);
    final cubit = context.read<CatalogCubit>();
    return BlocBuilder<CatalogCubit, CatalogState>(
      builder: (context, state) => RefreshIndicator(
        onRefresh: cubit.refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(20),
          children: [
            if (state.professional || state.scenario == null)
              Text(t(UiKey.noConfiguration))
            else ...[
              if (state.scenario case final scenario?) ...[
                Text(
                  scenario.service.inLanguage(locale) ==
                          scenario.label.inLanguage(locale)
                      ? scenario.service.inLanguage(locale)
                      : '${scenario.service.inLanguage(locale)} / ${scenario.label.inLanguage(locale)}',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: 8),
                Text(scenario.description.inLanguage(locale)),
                const Divider(),
                for (final question in scenario.questions.where(
                  (question) => state.visible(question.when),
                ))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: _PreviewField(
                      key: ValueKey(
                        '${state.catalogue!.key}:${state.catalogue!.sequence}:${scenario.id}:${question.id}',
                      ),
                      question: question,
                      value: state.answers[question.id],
                      locale: locale,
                      t: t,
                      onChanged: (value) => cubit.answer(question.id, value),
                    ),
                  ),
                _PhotoRequirements(
                  photos: scenario.photos
                      .where((photo) => state.visible(photo.when))
                      .toList(growable: false),
                  locale: locale,
                  copy: CatalogCopy(t),
                  onTap: cubit.protectedAction,
                ),
                for (final table in scenario.tables)
                  ExpansionTile(
                    key: ValueKey(
                      '${state.catalogue!.key}:${scenario.id}:${table.id}',
                    ),
                    title: Text(table.label.inLanguage(locale)),
                    subtitle: Text(
                      table.fixedRows == null
                          ? '${t(UiKey.minimumRows)}: ${table.minimumRows}'
                          : '${t(UiKey.fixedRows)}: ${table.fixedRows}',
                    ),
                    children: [
                      for (
                        var row = 0;
                        row < (state.tables[table.id]?.length ?? 0);
                        row++
                      )
                        Padding(
                          padding: const EdgeInsets.all(8),
                          child: Column(
                            children: [
                              for (final column in table.columns.where(
                                (column) => state.visible(
                                  column.when,
                                  state.tables[table.id]![row],
                                ),
                              ))
                                _PreviewField(
                                  key: ValueKey(
                                    '${state.catalogue!.key}:${state.catalogue!.sequence}:${scenario.id}:${table.id}:$row:${column.id}',
                                  ),
                                  question: column,
                                  value:
                                      state.tables[table.id]![row][column.id],
                                  locale: locale,
                                  t: t,
                                  suffix: ' / ${row + 1}',
                                  onChanged: (value) => cubit.cell(
                                    table.id,
                                    row,
                                    column.id,
                                    value,
                                  ),
                                ),
                            ],
                          ),
                        ),
                      if (table.fixedRows == null) ...[
                        TextButton(
                          onPressed: () => cubit.changeRows(
                            table.id,
                            state.tables[table.id]!.length + 1,
                          ),
                          child: Text(t(UiKey.addRow)),
                        ),
                        TextButton(
                          onPressed:
                              state.tables[table.id]!.length > table.minimumRows
                              ? () => cubit.changeRows(
                                  table.id,
                                  state.tables[table.id]!.length - 1,
                                )
                              : null,
                          child: Text(t(UiKey.removeRow)),
                        ),
                      ],
                    ],
                  ),
                for (final stop in scenario.stops.where(
                  (stop) => state.visible(stop.when),
                ))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      stop.label.inLanguage(locale),
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                for (final route in scenario.routes.where(
                  (route) => state.visible(route.when),
                ))
                  OutlinedButton(
                    onPressed: () => onSelect(route.scenarioId),
                    child: Column(
                      children: [
                        Text(t(UiKey.selectService)),
                        for (final target in state.catalogue!.scenarios.where(
                          (target) => target.id == route.scenarioId,
                        ))
                          Text(
                            '${target.category.inLanguage(locale)} · ${target.service.inLanguage(locale)} / ${target.label.inLanguage(locale)}',
                            textAlign: TextAlign.center,
                          ),
                      ],
                    ),
                  ),
                if (scenario.linkedCategories.isNotEmpty)
                  Text(t(UiKey.linkedServices)),
                for (final category in state.catalogue!.categories.where(
                  (category) => scenario.linkedCategories.contains(category.id),
                )) ...[
                  Text(category.label.inLanguage(locale)),
                  for (final related in state.catalogue!.scenarios.where(
                    (target) => target.categoryId == category.id,
                  ))
                    ListTile(
                      title: Text(
                        '${related.service.inLanguage(locale)} / ${related.label.inLanguage(locale)}',
                      ),
                      onTap: () => onSelect(related.id),
                    ),
                ],
                FilledButton(
                  key: const ValueKey('submit-order'),
                  onPressed: state.canStartOrder ? cubit.startOrder : null,
                  child: Text(CatalogCopy(t).submitOrder),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _PhotoRequirements extends StatelessWidget {
  const _PhotoRequirements({
    required this.photos,
    required this.locale,
    required this.copy,
    required this.onTap,
  });

  final List<PreviewPhoto> photos;
  final CatalogCopy copy;
  final String locale;
  final VoidCallback onTap;

  String _quantity(PreviewPhoto photo) =>
      copy.photoQuantity(photo.minimum, photo.maximum);

  Widget _row(PreviewPhoto photo) => ListTile(
    key: ValueKey('photo-${photo.id}'),
    title: Text(photo.label.inLanguage(locale)),
    subtitle: Text(
      '${_quantity(photo)}${photo.minimum > 0 ? ' · ${copy.requiredField}' : ''}',
    ),
    trailing: const Icon(Icons.add_a_photo_outlined),
    onTap: onTap,
  );

  @override
  Widget build(BuildContext context) {
    if (photos.isEmpty) return const SizedBox.shrink();
    return Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child: Text(
              '${copy.photos} · ${copy.requiredPhotos(photos.fold<int>(0, (sum, photo) => sum + photo.minimum))}',
              style: Theme.of(context).textTheme.titleMedium,
            ),
          ),
          for (final photo in photos.take(2)) _row(photo),
          if (photos.length > 2)
            ExpansionTile(
              key: const PageStorageKey('additional-photo-requirements'),
              title: Text(copy.morePhotos(photos.length - 2)),
              subtitle: Text(
                copy.requiredPhotos(
                  photos
                      .skip(2)
                      .fold<int>(0, (sum, photo) => sum + photo.minimum),
                ),
              ),
              children: [for (final photo in photos.skip(2)) _row(photo)],
            ),
        ],
      ),
    );
  }
}

class _PreviewField extends StatelessWidget {
  const _PreviewField({
    required this.question,
    required this.value,
    required this.locale,
    required this.t,
    required this.onChanged,
    this.suffix = '',
    super.key,
  });
  final PreviewQuestion question;
  final Object? value;
  final String locale;
  final String Function(UiKey) t;
  final ValueChanged<Object?> onChanged;
  final String suffix;

  @override
  Widget build(BuildContext context) {
    final label =
        '${question.label.inLanguage(locale)}$suffix${question.required ? ' *' : ''}';
    final decoration = InputDecoration(
      labelText: label,
      border: const OutlineInputBorder(),
      helperText: question.required ? t(UiKey.requiredField) : null,
    );
    return switch (question.kind) {
      'boolean' => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label),
          const SizedBox(height: 8),
          Row(
            children: [
              for (final answer in [true, false])
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Semantics(
                      label: '$label: ${t(answer ? UiKey.yes : UiKey.no)}',
                      button: true,
                      selected: value == answer,
                      onTap: () => onChanged(answer),
                      child: ExcludeSemantics(
                        child: ChoiceChip(
                          key: ValueKey(answer ? 'boolean-yes' : 'boolean-no'),
                          showCheckmark: false,
                          label: Center(
                            child: Text(t(answer ? UiKey.yes : UiKey.no)),
                          ),
                          selected: value == answer,
                          onSelected: (_) => onChanged(answer),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
      'choice' => DropdownButtonFormField<String>(
        key: ValueKey(value),
        initialValue: value as String?,
        isExpanded: true,
        decoration: decoration,
        items: question.choices
            .map(
              (choice) => DropdownMenuItem(
                value: choice.id,
                child: Text(choice.label.inLanguage(locale)),
              ),
            )
            .toList(growable: false),
        onChanged: onChanged,
      ),
      'dimensions' => _Dimensions(
        label: label,
        value: value as List<num>?,
        t: t,
        onChanged: onChanged,
      ),
      _ => TextFormField(
        initialValue: value?.toString(),
        decoration: decoration,
        keyboardType: question.kind == 'integer'
            ? TextInputType.number
            : TextInputType.text,
        onChanged: (text) =>
            onChanged(question.kind == 'integer' ? int.tryParse(text) : text),
      ),
    };
  }
}

class _Dimensions extends StatefulWidget {
  const _Dimensions({
    required this.label,
    required this.value,
    required this.t,
    required this.onChanged,
  });
  final String label;
  final List<num>? value;
  final String Function(UiKey) t;
  final ValueChanged<Object?> onChanged;
  @override
  State<_Dimensions> createState() => _DimensionsState();
}

class _DimensionsState extends State<_Dimensions> {
  late final List<num?> values = List.generate(
    3,
    (index) => widget.value?[index],
  );
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(widget.label),
      for (var index = 0; index < 3; index++)
        TextFormField(
          initialValue: values[index]?.toString(),
          decoration: InputDecoration(
            border: const OutlineInputBorder(),
            labelText: widget.t(
              [UiKey.width, UiKey.height, UiKey.depth][index],
            ),
          ),
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          onChanged: (text) {
            values[index] = num.tryParse(text);
            widget.onChanged(
              values.every(
                    (value) => value != null && value.isFinite && value > 0,
                  )
                  ? values.cast<num>().toList()
                  : null,
            );
          },
        ),
    ],
  );
}
