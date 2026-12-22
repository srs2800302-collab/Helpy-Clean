import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart' show Either, Left;
import 'package:flutter_map/flutter_map.dart' as map;
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_app_bar.dart';
import '../../../core/design/helpy_theme.dart';
import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../domain/address_repository.dart';

const addressPointZoom = 18.0;

String _mapCredit(MapTiles tiles) =>
    '© ${tiles.attributionUrl == 'https://www.openstreetmap.org/copyright' ? 'OpenStreetMap' : tiles.attribution}';

final class PointSelectionCubit extends Cubit<PlaceResult?> {
  PointSelectionCubit(GeographicPoint? initialPoint, {PlaceResult? restored})
    : super(
        restored ??
            (initialPoint == null ? null : PlaceResult(initialPoint, '')),
      );
  void select(LatLng point) =>
      emit(PlaceResult(GeographicPoint(point.latitude, point.longitude), ''));
  void selectPlace(PlaceResult result) => emit(result);
  void clear() => emit(null);
}

class PointMap extends StatefulWidget {
  const PointMap({
    required this.tiles,
    this.point,
    this.onTap,
    this.interactive = true,
    this.tileProvider,
    this.createTileProvider,
    this.controller,
    this.viewport,
    this.onViewport,
    this.onReady,
    super.key,
  });
  final MapTiles tiles;
  final GeographicPoint? point;
  final void Function(LatLng)? onTap;
  final bool interactive;
  final map.TileProvider? tileProvider;
  final map.TileProvider Function()? createTileProvider;
  final map.MapController? controller;
  final WorkMap? viewport;
  final void Function(map.MapCamera, bool)? onViewport;
  final VoidCallback? onReady;

  @override
  State<PointMap> createState() => _PointMapState();
}

class _PointMapState extends State<PointMap> {
  late final _tileProvider =
      widget.tileProvider ?? widget.createTileProvider?.call();

  @override
  Widget build(BuildContext context) {
    final PointMap(
      :tiles,
      :point,
      :onTap,
      :interactive,
      :controller,
      :viewport,
      :onViewport,
      :onReady,
    ) = widget;
    return Stack(
      fit: StackFit.expand,
      children: [
        map.FlutterMap(
          mapController: controller,
          options: map.MapOptions(
            initialCenter: LatLng(
              viewport?.latitude ??
                  point?.latitude ??
                  tiles.initialCenter.latitude,
              viewport?.longitude ??
                  point?.longitude ??
                  tiles.initialCenter.longitude,
            ),
            initialZoom:
                viewport?.zoom ??
                (point == null ? tiles.initialZoom : addressPointZoom),
            onPositionChanged: onViewport,
            onMapReady: onReady,
            interactionOptions: map.InteractionOptions(
              flags: interactive
                  ? map.InteractiveFlag.all
                  : map.InteractiveFlag.none,
            ),
            onTap: onTap == null ? null : (_, point) => onTap(point),
          ),
          children: [
            map.TileLayer(
              urlTemplate: tiles.urlTemplate,
              userAgentPackageName: tiles.userAgent,
              tileProvider: _tileProvider,
            ),
            if (point != null)
              map.MarkerLayer(
                markers: [
                  map.Marker(
                    point: LatLng(point.latitude, point.longitude),
                    width: 48,
                    height: 48,
                    child: const Icon(
                      Icons.location_pin,
                      size: 42,
                      color: Color(0xFF9A512E),
                    ),
                  ),
                ],
              ),
          ],
        ),
        Positioned(
          top: 0,
          left: 0,
          child: AbsorbPointer(
            child: ColoredBox(
              color: HelpyDesign.panel,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                child: Text(
                  _mapCredit(tiles),
                  style: HelpyDesign.caption.copyWith(fontSize: 8),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

typedef PlaceSearch = Future<Either<AddressFailure, PlaceResult>> Function(
  String text,
  String locale,
);
typedef PointLookup = Future<Either<AddressFailure, PlaceResult>> Function(
  Future<Either<AddressFailure, PlaceResult>> Function() request,
  bool Function() wanted,
);
typedef PointReverse = Future<Either<AddressFailure, PlaceResult>> Function(
  GeographicPoint point,
  String locale,
);
typedef PointSearchState = ({
  bool busy,
  PlaceResult? result,
  AddressFailure? failure,
  bool locating,
  bool reposition,
});

final class PointSearchCubit extends Cubit<PointSearchState> {
  PointSearchCubit(this.searchPort, this.location, {this.lookup, this.reverse})
    : super((
        busy: false,
        result: null,
        failure: null,
        locating: false,
        reposition: false,
      ));
  final PlaceSearch? searchPort;
  final LocationPort? location;
  final PointLookup? lookup;
  final PointReverse? reverse;
  int _generation = 0;
  String? _query, _locale;
  Future<void> language(String locale) async {
    if (_query != null && locale != _locale && !state.locating) {
      _generation++;
      _locale = locale;
      emit((
        busy: false,
        result: state.result,
        failure: null,
        locating: false,
        reposition: false,
      ));
    }
  }

  Future<void> search(
    String text,
    String locale, {
    bool preserveViewport = false,
  }) async {
    if (searchPort == null || text.trim().isEmpty) return;
    cancelPending();
    _query = text.trim();
    _locale = locale;
    return _resolve(
      () => searchPort!(text.trim(), locale),
      locale,
      reposition: !preserveViewport,
    );
  }

  Future<void> resolve(
    GeographicPoint point,
    String locale, {
    PlaceResult? original,
  }) async {
    if (reverse == null) return;
    _query = null;
    return _resolve(
      () async {
        final response = await reverse!(point, locale);
        return response.flatMap((address) {
          if (!point.matches(address.point)) {
            return const Left(AddressFailure.invalid);
          }
          return Either.right(
            PlaceResult(
              address.point,
              address.publicAddress,
              building:
                  original != null &&
                      original.point.matches(point) &&
                      original.publicAddress.isNotEmpty
                  ? original.building
                  : address.building,
            ),
          );
        });
      },
      locale,
      reposition: false,
    );
  }

  Future<void> _resolve(
    Future<Either<AddressFailure, PlaceResult>> Function() request,
    String locale, {
    required bool reposition,
  }) async {
    final generation = ++_generation;
    emit((
      busy: true,
      result: state.result,
      failure: null,
      locating: false,
      reposition: false,
    ));
    final result =
        await (lookup?.call(
              request,
              () => !isClosed && generation == _generation,
            ) ??
            request());
    if (isClosed || generation != _generation) return;
    result.fold(
      (failure) => emit((
        busy: false,
        result: state.result,
        failure: failure,
        locating: false,
        reposition: false,
      )),
      (value) => emit((
        busy: false,
        result: PlaceResult(
          value.point,
          value.publicAddress,
          building: value.building,
          locale: addressLanguage(locale),
        ),
        failure: null,
        locating: false,
        reposition: reposition,
      )),
    );
  }

  void cancelPending() {
    _generation++;
    _query = null;
    emit((
      busy: false,
      result: null,
      failure: null,
      locating: false,
      reposition: false,
    ));
  }

  Future<void> locate() async {
    _query = null;
    final generation = ++_generation;
    emit((
      busy: true,
      result: state.result,
      failure: null,
      locating: true,
      reposition: false,
    ));
    final result =
        await location?.current() ??
        const Left<AddressFailure, GeographicPoint>(AddressFailure.unavailable);
    if (isClosed || generation != _generation) return;
    result.fold(
      (failure) => emit((
        busy: false,
        result: state.result,
        failure: failure,
        locating: true,
        reposition: false,
      )),
      (point) => emit((
        busy: false,
        result: PlaceResult(point, ''),
        failure: null,
        locating: true,
        reposition: true,
      )),
    );
  }

  @override
  Future<void> close() {
    _generation++;
    return super.close();
  }
}

class PointMapPage extends StatefulWidget {
  const PointMapPage({
    required this.catalog,
    required this.tiles,
    required this.editable,
    this.initialPoint,
    this.tileProvider,
    this.createTileProvider,
    this.search,
    this.manualPlace,
    this.reverse,
    this.lookup,
    this.location,
    this.restored,
    this.checkpoint,
    super.key,
  });
  final FoundationCatalog catalog;
  final MapTiles tiles;
  final bool editable;
  final GeographicPoint? initialPoint;
  final map.TileProvider? tileProvider;
  final map.TileProvider Function()? createTileProvider;
  final PlaceSearch? search;
  final ManualPlace? manualPlace;
  final PointReverse? reverse;
  final PointLookup? lookup;
  final LocationPort? location;
  final WorkMap? restored;
  final ValueChanged<WorkMap>? checkpoint;
  @override
  State<PointMapPage> createState() => _PointMapPageState();
}

class _PointMapPageState extends State<PointMapPage> {
  late final _text = TextEditingController(
    text: widget.editable ? widget.restored?.query : null,
  );
  final _controller = map.MapController();
  bool _mapReady = false;
  PlaceResult? get _restoredSelection {
    final restored = widget.editable ? widget.restored : null;
    if (restored == null ||
        restored.selectedLatitude == null ||
        restored.selectedLongitude == null) {
      return null;
    }
    return PlaceResult(
      GeographicPoint(restored.selectedLatitude!, restored.selectedLongitude!),
      restored.publicAddress,
      building: restored.building,
      locale: restored.locale,
    );
  }

  late final PointSelectionCubit _selection = PointSelectionCubit(
    widget.initialPoint,
    restored: _restoredSelection,
  );
  void _checkpoint() {
    if (!_mapReady || widget.checkpoint == null) return;
    final camera = _controller.camera, selected = _selection.state;
    widget.checkpoint!(
      WorkMap(
        latitude: camera.center.latitude.clamp(-90, 90).toDouble(),
        longitude: ((camera.center.longitude + 180) % 360) - 180,
        zoom: camera.zoom.clamp(0, 24).toDouble(),
        editable: widget.editable,
        query: widget.editable ? _text.text : '',
        selectedLatitude: selected?.point.latitude,
        selectedLongitude: selected?.point.longitude,
        publicAddress: widget.editable ? selected?.publicAddress ?? '' : '',
        building: widget.editable ? selected?.building : null,
        locale: widget.editable ? selected?.locale : null,
      ),
    );
  }

  late final PointSearchCubit _search = PointSearchCubit(
    widget.search == null
        ? null
        : (text, locale) async {
            final response = await widget.search!(text, locale);
            final manual = widget.manualPlace;
            if (manual == null ||
                comparableAddress(text) !=
                    comparableAddress(manualPlaceQuery(manual))) {
              return response;
            }
            return response.flatMap(
              (place) => matchesManualPlace(manual, place)
                  ? Either.right(place)
                  : const Left(AddressFailure.invalid),
            );
          },
    widget.location,
    reverse: widget.reverse,
    lookup: widget.lookup,
  );
  void search(String locale) {
    if (_text.text.trim().isEmpty ||
        _search.state.busy ||
        widget.search == null) {
      return;
    }
    FocusScope.of(context).unfocus();
    _selection.clear();
    unawaited(_search.search(_text.text, locale));
  }

  @override
  void dispose() {
    _text.dispose();
    _controller.dispose();
    _selection.close();
    _search.close();
    super.dispose();
  }

  @override
  Widget build(
    BuildContext context,
  ) => BlocListener<LanguageCubit, LanguageState>(
    listenWhen: (previous, next) =>
        addressLanguage(previous.language.name) !=
        addressLanguage(next.language.name),
    listener: (_, state) {
      final selected = _selection.state;
      if (widget.editable &&
          selected != null &&
          selected.publicAddress.isNotEmpty) {
        unawaited(
          _search.resolve(
            selected.point,
            state.language.name,
            original: selected,
          ),
        );
      } else {
        unawaited(_search.language(state.language.name));
      }
    },
    child: BlocProvider.value(
      value: _selection,
      child: BlocBuilder<PointSelectionCubit, PlaceResult?>(
        builder: (context, selected) {
          final locale = context.watch<LanguageCubit>().state.language;
          String t(UiKey key) => widget.catalog.ui(locale, key);
          return BlocListener<PointSearchCubit, PointSearchState>(
            bloc: _search,
            listener: (_, state) {
              if (state.failure != null) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      t(
                        state.locating
                            ? UiKey.locationDenied
                            : UiKey.geocodingFailed,
                      ),
                    ),
                  ),
                );
              } else if (!state.busy &&
                  state.result != null &&
                  (state.reposition ||
                      !state.locating &&
                          state.result!.publicAddress.isNotEmpty)) {
                if (widget.editable) {
                  _selection.selectPlace(state.result!);
                }
                if (state.reposition) {
                  _controller.move(
                    LatLng(
                      state.result!.point.latitude,
                      state.result!.point.longitude,
                    ),
                    state.locating ? _controller.camera.zoom : addressPointZoom,
                  );
                }
                _checkpoint();
                if (state.locating && widget.editable) {
                  unawaited(_search.resolve(state.result!.point, locale.name));
                } else if (addressLanguage(
                      state.result!.locale ?? locale.name,
                    ) !=
                    addressLanguage(locale.name)) {
                  unawaited(
                    _search.resolve(
                      state.result!.point,
                      locale.name,
                      original: state.result,
                    ),
                  );
                }
              }
            },
            child: HelpyScaffold(
              appBar: HelpyAppBar(
                inboxCatalog: widget.catalog,
                title: t(widget.editable ? UiKey.choosePoint : UiKey.viewPoint),
                actions: [LanguageMenu(catalog: widget.catalog)],
              ),
              body: SafeArea(
                child: Column(
                  children: [
                    Expanded(
                      child: Stack(
                        children: [
                          Positioned.fill(
                            child: PointMap(
                              controller: _controller,
                              viewport: widget.restored,
                              onReady: () {
                                _mapReady = true;
                                _checkpoint();
                              },
                              onViewport: (_, _) => _checkpoint(),
                              tiles: widget.tiles,
                              point: selected?.point,
                              tileProvider: widget.tileProvider,
                              createTileProvider: widget.createTileProvider,
                              onTap: widget.editable
                                  ? (point) {
                                      _selection.select(point);
                                      _checkpoint();
                                      unawaited(
                                        _search.resolve(
                                          _selection.state!.point,
                                          locale.name,
                                        ),
                                      );
                                    }
                                  : null,
                            ),
                          ),
                          if (widget.editable)
                            Positioned(
                              bottom: 12,
                              left: 16,
                              right: 16,
                              child: Center(
                                child:
                                    BlocBuilder<
                                      PointSearchCubit,
                                      PointSearchState
                                    >(
                                      bloc: _search,
                                      builder: (context, searchState) =>
                                          FilledButton(
                                            key: const ValueKey(
                                              'confirm-map-point',
                                            ),
                                            onPressed:
                                                selected == null ||
                                                    searchState.busy ||
                                                    searchState.failure !=
                                                        null ||
                                                    selected
                                                        .publicAddress
                                                        .isEmpty ||
                                                    addressLanguage(
                                                          selected.locale ??
                                                              locale.name,
                                                        ) !=
                                                        addressLanguage(
                                                          locale.name,
                                                        )
                                                ? null
                                                : () =>
                                                      Navigator.of(context)
                                                          .pop(selected),
                                            child: Text(t(UiKey.confirmPoint)),
                                          ),
                                    ),
                              ),
                            ),
                        ],
                      ),
                    ),
                    if (widget.editable)
                      BlocBuilder<PointSearchCubit, PointSearchState>(
                        bloc: _search,
                        builder: (context, state) => Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          child: Column(
                            children: [
                              Row(
                                children: [
                                  IconButton(
                                    key: const ValueKey('locate-me'),
                                    tooltip: t(UiKey.locateMe),
                                    onPressed: state.busy
                                        ? null
                                        : _search.locate,
                                    icon: const Icon(Icons.my_location),
                                  ),
                                  Expanded(
                                    child: TextField(
                                      key: const ValueKey('map-search'),
                                      controller: _text,
                                      decoration: InputDecoration(
                                        hintText: t(UiKey.searchPlace),
                                      ),
                                      textInputAction: TextInputAction.search,
                                      onChanged: (_) {
                                        _selection.clear();
                                        _search.cancelPending();
                                        _checkpoint();
                                      },
                                      onSubmitted: (_) => search(locale.name),
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: t(UiKey.searchPlace),
                                    onPressed:
                                        state.busy || widget.search == null
                                        ? null
                                        : () => search(locale.name),
                                    icon: state.busy
                                        ? const SizedBox.square(
                                            dimension: 20,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 2,
                                            ),
                                          )
                                        : const Icon(Icons.search),
                                  ),
                                ],
                              ),
                              if (selected != null &&
                                  !state.busy &&
                                  selected.publicAddress.isNotEmpty &&
                                  addressLanguage(
                                        selected.locale ?? locale.name,
                                      ) ==
                                      addressLanguage(locale.name))
                                Text(
                                  [
                                    selected.publicAddress,
                                    if (selected.building
                                        case final String building)
                                      building,
                                  ].join('\n'),
                                  textAlign: TextAlign.center,
                                  key: const ValueKey('verified-map-address'),
                                ),
                              if (state.failure != null &&
                                  !state.locating &&
                                  selected != null)
                                TextButton(
                                  onPressed: () => _search.resolve(
                                    selected.point,
                                    locale.name,
                                    original: selected,
                                  ),
                                  child: Text(t(UiKey.retry)),
                                ),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    ),
  );
}
