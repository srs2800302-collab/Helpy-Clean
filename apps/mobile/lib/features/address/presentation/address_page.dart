import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_map/flutter_map.dart' as map;
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/anchored_scroll_controller.dart';
import '../../../core/data_refresh.dart';
import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../domain/address_repository.dart';
import 'address_cubit.dart';
import 'point_map.dart';

class AddressPage extends StatefulWidget {
  const AddressPage({
    required this.catalog,
    required this.cubit,
    required this.jobId,
    this.tileProvider,
    super.key,
  });
  final FoundationCatalog catalog;
  final AddressCubit cubit;
  final String jobId;
  final map.TileProvider? tileProvider;
  @override
  State<AddressPage> createState() => _AddressPageState();
}

class _AddressPageState extends State<AddressPage> {
  final _scroll = AnchoredScrollController();
  late final _workspaceScroll = WorkspaceScroll(_scroll);
  bool _mapOpen = false, _workspaceMapChecked = false;
  final _public = TextEditingController(),
      _building = TextEditingController(),
      _floor = TextEditingController(),
      _unit = TextEditingController();
  final _streetFocus = FocusNode(), _buildingFocus = FocusNode();
  bool _leaving = false, _allowExit = false;
  @override
  void initState() {
    super.initState();
    for (final focus in [_streetFocus, _buildingFocus]) {
      focus.addListener(() {
        if (mounted &&
            !focus.hasFocus &&
            !_mapOpen &&
            !_leaving &&
            ModalRoute.of(context)?.isCurrent == true) {
          unawaited(
            widget.cubit.previewManualPlace(
              context.read<LanguageCubit>().state.language.name,
            ),
          );
        }
      });
    }
    unawaited(
      widget.cubit.load(
        widget.jobId,
        locale: context.read<LanguageCubit>().state.language.name,
      ),
    );
  }

  @override
  void dispose() {
    _workspaceScroll.dispose();
    _scroll.dispose();
    _streetFocus.dispose();
    _buildingFocus.dispose();
    for (final controller in [_public, _building, _floor, _unit]) {
      controller.dispose();
    }
    unawaited(widget.cubit.close());
    super.dispose();
  }

  void sync(TextEditingController controller, String text) {
    if (controller.text != text) {
      controller.value = TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: text.length),
      );
    }
  }

  void edit() {
    final value = widget.cubit.state.input;
    if (value != null) {
      widget.cubit.edit(
        value.copyWith(
          publicAddress: _public.text,
          building: _building.text,
          floor: _floor.text,
          unit: _unit.text,
        ),
      );
    }
  }

  Future<void> leave() async {
    if (_leaving) return;
    _leaving = true;
    try {
      if (await widget.cubit.finishEditing() && mounted) {
        setState(() => _allowExit = true);
        Navigator.of(context).pop();
      }
    } finally {
      _leaving = false;
    }
  }

  Future<void> openMap(AddressState state, {WorkMap? restored}) async {
    final tiles = state.record?.tiles;
    if (tiles == null || _mapOpen) return;
    _mapOpen = true;
    final binding = WorkspaceAccess.of(context);
    final editable = state.record?.canEdit == true;
    // A formerly editable map may now be read-only. Never restore its private
    // search or preliminary point without a new positive authorization.
    final manual = widget.cubit.manualPlace;
    final preview = state.preview;
    final point = preview?.point ?? state.input?.point;
    final initial = restored != null && (editable || !restored.editable)
        ? restored
        : WorkMap(
            latitude: point?.latitude ?? tiles.initialCenter.latitude,
            longitude: point?.longitude ?? tiles.initialCenter.longitude,
            zoom: point == null ? tiles.initialZoom : addressPointZoom,
            query: editable && point == null && manual != null
                ? manualPlaceQuery(manual)
                : '',
            editable: editable,
            selectedLatitude: point?.latitude,
            selectedLongitude: point?.longitude,
            publicAddress: preview?.publicAddress ?? '',
            building:
                preview?.building ??
                (state.input?.buildingAutomatic == true
                    ? state.input?.building
                    : null),
            locale: preview?.locale,
          );
    binding?.update((v) => v.copy(map: initial));
    FocusScope.of(context).unfocus();
    final result = await Navigator.of(context).push<PlaceResult>(
      MaterialPageRoute<PlaceResult>(
        builder: (_) => BlocBuilder<AddressCubit, AddressState>(
          bloc: widget.cubit,
          builder: (context, current) =>
              current.record == null ||
                  current.record!.jobId != widget.jobId ||
                  current.record!.tiles == null
              ? HelpyScaffold(
                  appBar: const HelpyAppBar(),
                  body: Center(
                    child: Text(
                      widget.catalog.ui(
                        context.read<LanguageCubit>().state.language,
                        UiKey.accessDenied,
                      ),
                    ),
                  ),
                )
              : PointMapPage(
                  key: ValueKey(
                    '${current.record!.jobId}:${current.record!.canEdit}',
                  ),
                  catalog: widget.catalog,
                  tiles: current.record!.tiles!,
                  initialPoint: current.input?.point,
                  restored: current.record!.canEdit == editable
                      ? initial
                      : null,
                  checkpoint: (value) =>
                      binding?.update((v) => v.copy(map: value)),
                  editable: current.record!.canEdit,
                  manualPlace: manual,
                  location: widget.cubit.location,
                  lookup: widget.cubit.mapLookup,
                  reverse: (point, locale) => widget.cubit.repository.reverse(
                    widget.jobId,
                    point,
                    locale,
                  ),
                  search: widget.cubit.repository is PlaceSearchRepository
                      ? (text, locale) =>
                            (widget.cubit.repository as PlaceSearchRepository)
                                .search(widget.jobId, text, locale)
                      : null,
                  tileProvider: widget.tileProvider,
                  createTileProvider: widget.cubit.createTileProvider,
                ),
        ),
      ),
    );
    if (result != null &&
        mounted &&
        !widget.cubit.isClosed &&
        widget.cubit.state.record?.canEdit == true &&
        result.publicAddress.isNotEmpty) {
      final locale = context.read<LanguageCubit>().state.language.name;
      await widget.cubit.selectPoint(result.point, locale, place: result);
    }
    _mapOpen = false;
    binding?.update((v) => v.copy(clearMap: true));
    if (result == null && mounted) {
      unawaited(
        widget.cubit.relocalize(
          context.read<LanguageCubit>().state.language.name,
        ),
      );
    }
  }

  void _restoreMap(BuildContext context, AddressState state) {
    final binding = WorkspaceAccess.of(context);
    if (_workspaceMapChecked ||
        binding == null ||
        !binding.cubit.ready ||
        state.record == null ||
        state.loading ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    // Retain a checkpoint through a temporary failure; the authorized retry
    // can restore it later. The pending map itself never writes the address.
    _workspaceMapChecked = true;
    final saved = binding.view.map;
    if (saved == null || state.record!.tiles == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted &&
          ModalRoute.of(context)?.isCurrent == true &&
          widget.cubit.state.record != null) {
        unawaited(openMap(widget.cubit.state, restored: saved));
      }
    });
  }

  @override
  Widget build(BuildContext context) => BlocProvider.value(
    value: widget.cubit,
    child: BlocListener<LanguageCubit, LanguageState>(
      listenWhen: (previous, next) =>
          addressLanguage(previous.language.name) !=
          addressLanguage(next.language.name),
      listener: (_, language) {
        final state = widget.cubit.state;
        if (!_mapOpen &&
            state.record?.canEdit == true &&
            state.pendingOperation == null) {
          unawaited(widget.cubit.relocalize(language.language.name));
        }
      },
      child: BlocConsumer<AddressCubit, AddressState>(
        listener: (context, state) {
          if (state.failure == AddressFailure.denied) {
            WorkspaceAccess.of(context)?.revoke();
          }
          sync(_public, state.input?.publicAddress ?? '');
          sync(_building, state.input?.building ?? '');
          sync(_floor, state.input?.floor ?? '');
          sync(_unit, state.input?.unit ?? '');
        },
        builder: (context, state) {
          _restoreMap(context, state);
          _workspaceScroll.bind(
            context,
            ready:
                state.record != null && !state.loading && state.failure == null,
          );
          final language = context.watch<LanguageCubit>().state.language;
          String t(UiKey key) => widget.catalog.ui(language, key);
          final record = state.record,
              input = state.input,
              preview = state.preview,
              point = state.preview?.point ?? state.input?.point,
              editable =
                  record?.canEdit == true &&
                  !state.saving &&
                  state.pendingOperation == null;
          Widget field(
            UiKey label,
            TextEditingController controller,
            String key, {
            bool required = false,
            FocusNode? focus,
          }) => Padding(
            padding: const EdgeInsets.only(bottom: 32),
            child: TextField(
              key: ValueKey(key),
              controller: controller,
              focusNode: focus,
              readOnly: !editable,
              maxLength: 240,
              decoration: InputDecoration(
                labelText: '${t(label)}${required ? ' *' : ''}',
                floatingLabelAlignment: FloatingLabelAlignment.center,
                floatingLabelBehavior: FloatingLabelBehavior.always,
                counterText: '',
              ),
              onTapOutside: (_) =>
                  FocusManager.instance.primaryFocus?.unfocus(),
              onChanged: (_) => edit(),
            ),
          );
          return PopScope<void>(
            canPop: _allowExit,
            onPopInvokedWithResult: (popped, _) {
              if (!popped) unawaited(leave());
            },
            child: HelpyScaffold(
              appBar: HelpyAppBar(
                inboxCatalog: widget.catalog,
                leading: BackButton(onPressed: leave),
                title: t(UiKey.addressMap),
                actions: [LanguageMenu(catalog: widget.catalog)],
              ),
              body: SafeArea(
                child: DataRefresh(
                  onRefresh: () => widget.cubit.refresh(widget.jobId),
                  child: ListView(
                    controller: _scroll,
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(HelpyDesign.screenPadding),
                    children: [
                      DataProgress(
                        loading: state.loading,
                        busy: state.saving || state.geocoding,
                      ),
                      if (state.failure != null)
                        Text(
                          t(
                            state.failure == AddressFailure.denied
                                ? UiKey.accessDenied
                                : state.pendingOperation != null
                                ? UiKey.mutationUncertain
                                : state.failure == AddressFailure.invalid
                                ? UiKey.invalidInput
                                : state.failure == AddressFailure.conflict
                                ? UiKey.conflict
                                : UiKey.loadFailed,
                          ),
                          key: const ValueKey('address-error'),
                        ),
                      if (state.failure == AddressFailure.conflict &&
                          record?.canEdit == true &&
                          state.pendingOperation == null)
                        TextButton(
                          key: const ValueKey('reload-address-conflict'),
                          onPressed: state.saving
                              ? null
                              : () async {
                                  final confirmed = await showDialog<bool>(
                                    context: context,
                                    builder: (context) => AlertDialog(
                                      title: Text(t(UiKey.reloadServer)),
                                      content: Text(t(UiKey.confirmReload)),
                                      actions: [
                                        TextButton(
                                          onPressed: () =>
                                              Navigator.pop(context, false),
                                          child: Text(t(UiKey.cancel)),
                                        ),
                                        TextButton(
                                          onPressed: () =>
                                              Navigator.pop(context, true),
                                          child: Text(t(UiKey.confirm)),
                                        ),
                                      ],
                                    ),
                                  );
                                  if (confirmed == true && mounted) {
                                    await widget.cubit.reloadConflict();
                                  }
                                },
                          child: Text(t(UiKey.reloadServer)),
                        ),
                      if (record != null && input != null) ...[
                        if (state.saved)
                          Padding(
                            padding: const EdgeInsets.only(
                              bottom: HelpyDesign.gap,
                            ),
                            child: Center(
                              child: Text(
                                t(UiKey.saved),
                                key: const ValueKey('address-saved'),
                              ),
                            ),
                          ),
                        field(
                          UiKey.address,
                          _public,
                          'public-address',
                          required: true,
                          focus: _streetFocus,
                        ),
                        field(
                          UiKey.addressBuilding,
                          _building,
                          'address-building',
                          focus: _buildingFocus,
                        ),
                        field(UiKey.addressFloor, _floor, 'address-floor'),
                        field(UiKey.addressUnit, _unit, 'address-unit'),
                        if (state.geocodingFailed)
                          Text(
                            t(UiKey.geocodingFailed),
                            key: const ValueKey('geocoding-error'),
                          ),
                        if (editable &&
                            state.geocodingFailed &&
                            input.point != null &&
                            input.publicAutomatic)
                          TextButton(
                            onPressed: () =>
                                widget.cubit.relocalize(language.name),
                            child: Text(t(UiKey.retry)),
                          ),
                        if (record.tiles == null)
                          Text(t(UiKey.mapUnavailable))
                        else
                          SizedBox(
                            height: 180,
                            child: PointMap(
                              key: ValueKey(
                                '${point?.latitude}:${point?.longitude}:${record.tiles!.urlTemplate}',
                              ),
                              tiles: record.tiles!,
                              point: point,
                              interactive: false,
                              onTap:
                                  state.saving || state.pendingOperation != null
                                  ? null
                                  : (_) => openMap(state),
                              tileProvider: widget.tileProvider,
                              createTileProvider:
                                  widget.cubit.createTileProvider,
                            ),
                          ),
                        const SizedBox(height: 12),
                        if (preview != null) _AddressPreviewCaption(preview),
                        if (preview == null)
                          SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            child: SelectableText(
                              point == null
                                  ? t(UiKey.noPoint)
                                  : '${point.latitude}, ${point.longitude}',
                              maxLines: 1,
                              key: const ValueKey('address-point'),
                            ),
                          ),
                        if (record.canEdit) ...[
                          const SizedBox(height: 12),
                          FilledButton(
                            key: const ValueKey('save-address'),
                            onPressed: state.canConfirm
                                ? () {
                                    FocusScope.of(context).unfocus();
                                    unawaited(widget.cubit.save());
                                  }
                                : null,
                            child: Text(
                              t(
                                state.pendingOperation == null
                                    ? UiKey.confirm
                                    : UiKey.retry,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    ),
  );
}

class _AddressPreviewCaption extends StatelessWidget {
  const _AddressPreviewCaption(this.place);

  final PlaceResult place;

  @override
  Widget build(BuildContext context) {
    final building = place.building?.trim() ?? '';
    final components = place.publicAddress.split(',');
    if (components.length >= 3) {
      components.last = components.last.replaceFirst(
        RegExp(r'\s+Province$', caseSensitive: false),
        '',
      );
    }
    return Text.rich(
      TextSpan(
        children: [
          if (building.isNotEmpty)
            TextSpan(
              text: '$building · ',
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          TextSpan(text: '${components.join(',')} '),
          WidgetSpan(
            alignment: PlaceholderAlignment.baseline,
            baseline: TextBaseline.alphabetic,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              children: [
                const Text('· '),
                Flexible(
                  child: SelectableText(
                    '${place.point.latitude}, ${place.point.longitude}',
                    key: const ValueKey('address-point'),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
      key: const ValueKey('address-preview-caption'),
    );
  }
}
