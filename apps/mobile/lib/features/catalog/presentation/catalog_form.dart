import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_theme.dart';
import '../../../core/data_refresh.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../../../core/localization/language_cubit.dart';
import '../domain/catalog_repository.dart';
import 'catalog_copy.dart';
import 'catalog_cubit.dart';

class CatalogForm extends StatelessWidget {
  const CatalogForm({
    required this.catalog,
    required this.onSelect,
    this.controller,
    super.key,
  });
  final ScrollController? controller;
  final FoundationCatalog catalog;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    final locale = language.name, resources = catalog;
    String t(UiKey key) => resources.ui(language, key);
    final cubit = context.read<CatalogCubit>();
    return BlocBuilder<CatalogCubit, CatalogState>(
      builder: (context, state) => DataRefresh(
        onRefresh: cubit.refresh,
        child: ListView(
          key: const ValueKey('catalog-form-scroll'),
          controller: controller,
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(HelpyDesign.screenPadding),
          children: [
            DataProgress(loading: state.loading),
            if (state.professional || state.scenario == null)
              Text(t(UiKey.noConfiguration))
            else ...[
              if (state.scenario case final scenario?) ...[
                Text(
                  scenario.service.inLanguage(locale) ==
                          scenario.label.inLanguage(locale)
                      ? scenario.service.inLanguage(locale)
                      : '${scenario.service.inLanguage(locale)} / ${scenario.label.inLanguage(locale)}',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                Text(scenario.description.inLanguage(locale)),
                const Divider(),
                for (final question in scenario.questions.where(
                  (question) => state.visible(question.when),
                ))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child:
                        question.id == builtInQuestionId &&
                            state.builtInRoute != null
                        ? SwitchListTile(
                            key: const ValueKey('built-in-equipment-switch'),
                            contentPadding: EdgeInsets.zero,
                            title: Text(t(UiKey.builtInEquipment)),
                            value: state.answers[question.id] == true,
                            onChanged: (enabled) {
                              // Navigate without changing the source draft to
                              // true: conditional answers must survive Back.
                              if (cubit.state.scenarioId != scenario.id) return;
                              if (enabled) {
                                final route = cubit.state.builtInRoute;
                                if (route != null) onSelect(route.scenarioId);
                              } else {
                                cubit.answer(question.id, false);
                              }
                            },
                          )
                        : _PreviewField(
                            key: ValueKey(
                              '${state.catalogue!.key}:${state.catalogue!.sequence}:${scenario.id}:${question.id}',
                            ),
                            question: question,
                            draftKey: jsonEncode([
                              state.catalogue!.id,
                              state.catalogue!.sequence,
                              scenario.id,
                              scenario.formId,
                              question.id,
                              question.kind,
                            ]),
                            value: state.answers[question.id],
                            locale: locale,
                            t: t,
                            onChanged: (value) =>
                                cubit.answer(question.id, value),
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
                                  draftKey: jsonEncode([
                                    state.catalogue!.id,
                                    state.catalogue!.sequence,
                                    scenario.id,
                                    scenario.formId,
                                    table.id,
                                    row,
                                    column.id,
                                    column.kind,
                                  ]),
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
                              ? () {
                                  final row =
                                      state.tables[table.id]!.length - 1;
                                  WorkspaceAccess.of(context)?.update((view) {
                                    final next = Map<String, String>.of(
                                      view.formInputs,
                                    );
                                    for (final column in table.columns) {
                                      final key = jsonEncode([
                                        state.catalogue!.id,
                                        state.catalogue!.sequence,
                                        scenario.id,
                                        scenario.formId,
                                        table.id,
                                        row,
                                        column.id,
                                        column.kind,
                                      ]);
                                      next.remove(key);
                                      for (var axis = 0; axis < 3; axis++) {
                                        next.remove('$key:$axis');
                                      }
                                    }
                                    return view.copy(formInputs: next);
                                  });
                                  cubit.changeRows(table.id, row);
                                }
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
    final required = photos.where((photo) => photo.minimum > 0);
    final optional = photos
        .where((photo) => photo.minimum == 0)
        .toList(growable: false);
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
          for (final photo in required) _row(photo),
          if (optional.isNotEmpty)
            ExpansionTile(
              key: const PageStorageKey('additional-photo-requirements'),
              title: Text(copy.morePhotos(optional.length)),
              children: [for (final photo in optional) _row(photo)],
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
    this.draftKey,
    super.key,
  });
  final PreviewQuestion question;
  final Object? value;
  final String locale;
  final String Function(UiKey) t;
  final ValueChanged<Object?> onChanged;
  final String suffix;
  final String? draftKey;

  @override
  Widget build(BuildContext context) {
    final binding = WorkspaceAccess.of(context);
    final key = draftKey;
    String? raw(String field) => binding?.view.formInputs[field];
    void checkpoint(String field, String text) {
      binding?.update(
        (v) => v.copy(formInputs: {...v.formInputs, field: text}),
      );
    }

    final label =
        '${question.label.inLanguage(locale)}$suffix${question.required ? ' *' : ''}';
    final decoration = InputDecoration(
      labelText: label,
      border: HelpyDesign.fieldBorder,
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
                          showCheckmark: true,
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
        raw: key == null
            ? null
            : [
                for (var index = 0; index < 3; index++)
                  raw('$key:$index') ?? '',
              ],
        checkpoint: key == null
            ? null
            : (index, text) => checkpoint('$key:$index', text),
        t: t,
        onChanged: onChanged,
      ),
      _ => TextFormField(
        initialValue: value?.toString() ?? (key == null ? null : raw(key)),
        decoration: decoration,
        keyboardType: question.kind == 'integer'
            ? TextInputType.number
            : TextInputType.text,
        onChanged: (text) {
          if (key != null) checkpoint(key, text);
          onChanged(question.kind == 'integer' ? int.tryParse(text) : text);
        },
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
    this.raw,
    this.checkpoint,
  });
  final List<String>? raw;
  final void Function(int, String)? checkpoint;
  final String label;
  final List<num>? value;
  final String Function(UiKey) t;
  final ValueChanged<Object?> onChanged;
  @override
  State<_Dimensions> createState() => _DimensionsState();
}

class _DimensionsState extends State<_Dimensions> {
  static const _axes = [UiKey.width, UiKey.height, UiKey.depth];
  static final _inputPattern = RegExp(r'^[0-9]*(?:[.,][0-9]?)?$');
  late final List<TextEditingController> _controllers;
  late final List<FocusNode> _focusNodes;

  static num? _parse(String text) {
    final normalized = text.replaceAll(',', '.');
    final whole = RegExp(r'^([0-9]+)\.0?$').firstMatch(normalized);
    return num.tryParse(whole?.group(1) ?? normalized);
  }

  // Do not round a legacy value that was entered with more precision.
  static String _display(num value) {
    if (value is int) return '$value,0';
    final fixed = value.toStringAsFixed(1);
    final exact = num.tryParse(fixed) == value ? fixed : value.toString();
    return exact.replaceAll('.', ',');
  }

  @override
  void initState() {
    super.initState();
    _controllers = List.generate(_axes.length, (index) {
      final value = widget.value?[index];
      final raw = widget.raw?[index];
      return TextEditingController(
        text: value == null ? (raw ?? '') : _display(value),
      );
    });
    _focusNodes = List.generate(_axes.length, (index) {
      final node = FocusNode();
      node.addListener(() {
        if (!node.hasFocus) _normalize(index);
      });
      return node;
    });
  }

  List<num>? _answer() {
    final values = _controllers.map((field) => _parse(field.text)).toList();
    return values.every((value) => value != null && value.isFinite && value > 0)
        ? values.cast<num>().toList(growable: false)
        : null;
  }

  void _normalize(int index) {
    final controller = _controllers[index];
    final value = _parse(controller.text);
    if (value == null || !value.isFinite) return;
    final text = _display(value);
    if (text == controller.text) return;
    controller.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    widget.checkpoint?.call(index, text);
  }

  @override
  void didUpdateWidget(covariant _Dimensions oldWidget) {
    super.didUpdateWidget(oldWidget);
    final incoming = widget.value;
    // A partial edit is represented by null in the domain. Do not clear the
    // other fields on that ordinary Cubit update or on a locale change.
    if (incoming == null) {
      if (oldWidget.value == null || _answer() == null) return;
      for (final controller in _controllers) {
        controller.clear();
      }
      return;
    }
    for (var index = 0; index < _axes.length; index++) {
      if (_parse(_controllers[index].text) != incoming[index]) {
        _controllers[index].text = _display(incoming[index]);
      }
    }
  }

  @override
  void dispose() {
    for (final node in _focusNodes) {
      node.dispose();
    }
    for (final controller in _controllers) {
      controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: MediaQuery.textScalerOf(context).scale(12),
    children: [
      Text(widget.label),
      for (var index = 0; index < _axes.length; index++)
        TextFormField(
          controller: _controllers[index],
          focusNode: _focusNodes[index],
          decoration: InputDecoration(
            border: HelpyDesign.fieldBorder,
            labelText: widget.t(_axes[index]),
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hintText: '00,0',
            suffixText: widget.t(UiKey.centimetre),
          ),
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          textInputAction: index == _axes.length - 1
              ? TextInputAction.done
              : TextInputAction.next,
          inputFormatters: [
            TextInputFormatter.withFunction((oldValue, newValue) {
              if (_inputPattern.hasMatch(newValue.text)) return newValue;
              return oldValue;
            }),
          ],
          onChanged: (text) {
            widget.checkpoint?.call(index, text);
            widget.onChanged(_answer());
          },
        ),
    ],
  );
}
