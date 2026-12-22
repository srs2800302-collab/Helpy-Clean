import 'f5_visual_evidence.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_map/flutter_map.dart' as map;
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart' show SystemChannels;
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:fpdart/fpdart.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/language_preference.dart';
import 'package:helpy_mobile/core/session/domain/session_repository.dart';
import 'package:helpy_mobile/features/address/domain/address_repository.dart';
import 'package:helpy_mobile/features/address/data/address_tile_provider.dart';
import 'package:helpy_mobile/features/address/presentation/address_cubit.dart';
import 'package:helpy_mobile/features/address/presentation/address_page.dart';
import 'package:helpy_mobile/features/address/presentation/point_map.dart';
import 'package:material_ui/material_ui.dart';
import 'package:latlong2/latlong.dart';

class _Preference implements LanguagePreference {
  @override
  Either<PreferenceFailure, wire.Language?> read() =>
      const Right(wire.Language.en);
  @override
  Future<Either<PreferenceFailure, Unit>> write(wire.Language language) async =>
      const Right(unit);
}

class _Sessions implements SessionRepository {
  final controller = StreamController<CurrentIdentity?>.broadcast(sync: true);
  @override
  CurrentIdentity? current = const CurrentIdentity(
    'client',
    UserRole.client,
    'Synthetic client',
  );
  @override
  int epoch = 0;
  @override
  Stream<CurrentIdentity?> get changes => controller.stream;
  @override
  Future<Either<SessionFailure, CurrentIdentity>> attach(String token) async =>
      Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity>> refresh() async =>
      current == null ? const Left(SessionFailure.denied) : Right(current!);
  @override
  Future<Either<SessionFailure, CurrentIdentity?>> restore() async =>
      Right(current);
  @override
  Future<Either<SessionFailure, Unit>> signOut() async {
    epoch++;
    current = null;
    controller.add(null);
    return const Right(unit);
  }
}

const _tiles = MapTiles(
  urlTemplate: 'https://tiles.test/{z}/{x}/{y}.png',
  attribution: 'Synthetic tiles',
  attributionUrl: 'https://tiles.test/copyright',
  userAgent: 'helpy-test',
  initialCenter: GeographicPoint(13.7, 100.5),
  initialZoom: 12,
);

class _Addresses
    implements
        AddressRepository,
        AddressDraftRepository,
        PlaceSearchRepository {
  AddressRecovery? recovery;
  @override
  Future<Either<AddressFailure, AddressRecovery?>> recover(
    String jobId,
  ) async => Right(recovery);
  @override
  Future<Either<AddressFailure, Unit>> checkpoint(
    String jobId,
    AddressInput input, {
    AddressBaseline? baseline,
  }) async {
    recovery = AddressRecovery(input, null, baseline: baseline);
    return const Right(unit);
  }

  @override
  Future<Either<AddressFailure, Unit>> discardDraft(String jobId) async {
    recovery = null;
    return const Right(unit);
  }

  JobAddress record = const JobAddress(
    jobId: 'job',
    canEdit: true,
    input: AddressInput(
      publicAddress: 'Synthetic district, Street',
      building: 'Synthetic building',
      point: GeographicPoint(13.7, 100.5),
    ),
    fullAddress: 'Synthetic district, Street',
    tiles: _tiles,
  );
  Completer<Either<AddressFailure, PlaceResult>>? reverseResult;
  int reverses = 0, ids = 0;
  final saves = <({String id, AddressInput input})>[];
  final outcomes = <Either<AddressFailure, JobAddress>>[];
  final searches = <String>[];
  Completer<Either<AddressFailure, PlaceResult>>? searchResult;
  static const central = PlaceResult(
    GeographicPoint(12.934694, 100.8834771),
    'Pattaya Sai Song Road, Pattaya City',
    building: 'Central Pattaya',
  );
  @override
  Future<Either<AddressFailure, PlaceResult>> search(
    String jobId,
    String text,
    String locale,
  ) async {
    searches.add(text);
    return searchResult?.future ?? const Right(central);
  }

  @override
  Future<Either<AddressFailure, JobAddress>> read(String jobId) async =>
      Right(record);
  @override
  Future<Either<AddressFailure, PlaceResult>> reverse(
    String jobId,
    GeographicPoint point,
    String locale,
  ) {
    reverses++;
    return reverseResult?.future ??
        Future.value(Right(PlaceResult(point, 'Synthetic reversed street')));
  }

  @override
  Future<Either<AddressFailure, JobAddress>> save(
    String jobId,
    AddressInput input,
    String operationId, {
    AddressBaseline? baseline,
    bool replay = false,
  }) async {
    saves.add((id: operationId, input: input));
    return outcomes.isNotEmpty
        ? outcomes.removeAt(0)
        : Right(
            JobAddress(
              jobId: jobId,
              canEdit: true,
              input: input,
              fullAddress: input.publicAddress,
              tiles: _tiles,
            ),
          );
  }

  @override
  String newOperationId() => 'test-operation-${++ids}';
}

class _Tiles extends map.TileProvider {
  @override
  ImageProvider getImage(
    map.TileCoordinates coordinates,
    map.TileLayer options,
  ) => MemoryImage(map.TileProvider.transparentImage);
}

void main() {
  testWidgets('R70 a transient tile failure retries only that tile', (
    tester,
  ) async {
    final count = <String, int>{};
    final provider = AddressTileProvider(
      caching: const map.DisabledMapCachingProvider(),
      client: MockClient((request) async {
        final name = request.url.path;
        final attempts = count.update(
          name,
          (value) => value + 1,
          ifAbsent: () => 1,
        );
        if (name == '/18/1/1.png' && attempts == 1) {
          return http.Response('temporary upstream failure', 502);
        }
        return http.Response.bytes(map.TileProvider.transparentImage, 200);
      }),
    );
    final tile = map.TileLayer(
      urlTemplate: _tiles.urlTemplate,
      tileProvider: provider,
    );
    addTearDown(provider.dispose);
    await tester.runAsync(() async {
      Future<void> decode(int x) async {
        final image = provider.getImageWithCancelLoadingSupport(
          map.TileCoordinates(x, 1, 18),
          tile,
          Completer<void>().future,
        );
        final stream = image.resolve(ImageConfiguration.empty),
            ready = Completer<void>();
        final listener = ImageStreamListener((image, _) {
          image.dispose();
          ready.complete();
        }, onError: (error, stack) => ready.completeError(error, stack));
        stream.addListener(listener);
        try {
          await ready.future.timeout(const Duration(seconds: 5));
        } finally {
          stream.removeListener(listener);
        }
      }

      await Future.wait([decode(1), decode(2)]);
    });
    expect(count, {'/18/1/1.png': 2, '/18/2/1.png': 1});
  });

  test('R60 UX18/D13 locale supersedes a late place search and voluntary location remains a separate intent', () async {
    final responses =
        <String, Completer<Either<AddressFailure, PlaceResult>>>{};
    final search = PointSearchCubit(
      (text, locale) => (responses[locale] = Completer()).future,
      null,
    );
    final first = search.search('Pattaya', 'en');
    final second = search.language('ru');
    await second;
    expect(responses.containsKey('ru'), false);
    responses['en']!.complete(
      const Right(PlaceResult(GeographicPoint(13, 101), 'Old result')),
    );
    await first;
    expect(search.state.result, isNull);
    expect(search.state.reposition, false);
    final explicit = search.search('Pattaya', 'ru');
    responses['ru']!.complete(
      const Right(PlaceResult(GeographicPoint(12.9, 100.8), 'Район Паттайи')),
    );
    await explicit;
    await search.locate();
    expect(search.state.failure, AddressFailure.unavailable);
    expect(search.state.result!.point.latitude, 12.9);
    await search.close();
  });

  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('R50 D07 Back discards the local draft without a server save', (
    tester,
  ) async {
    final language = LanguageCubit(_Preference()),
        addresses = _Addresses(),
        sessions = _Sessions();
    final cubit = AddressCubit(addresses, sessions);
    final catalog = wire.FoundationCatalog.fromJson(
      jsonDecode(
        File('../../packages/contracts/lib/src/catalog.json')
            .readAsStringSync(),
      ),
    );
    await tester.pumpWidget(
      BlocProvider.value(
        value: language,
        child: EvidenceApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => AddressPage(
                      catalog: catalog,
                      cubit: cubit,
                      jobId: 'job',
                      tileProvider: _Tiles(),
                    ),
                  ),
                ),
                child: const Text('Open address'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open address'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('public-address')),
      'New district, New street',
    );
    await tester.pump();
    expect(addresses.saves, isEmpty);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(addresses.saves, isEmpty);
    expect(find.text('Open address'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
    await language.close();
    await sessions.controller.close();
  });
  testWidgets(
    'R60 D13 map search translation retains the selected point, camera and draft in all locales',
    (tester) async {
      final language = LanguageCubit(_Preference());
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: EvidenceApp(
            home: PointMapPage(
              catalog: catalog,
              tiles: _tiles,
              editable: true,
              initialPoint: const GeographicPoint(13.7, 100.5),
              tileProvider: _Tiles(),
              search: (text, locale) async => Right(
                PlaceResult(
                  GeographicPoint(locale == 'en' ? 12.9 : 13.0, 100.8),
                  'Place $locale',
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('map-search')),
        'Pattaya',
      );
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      final controller = tester
          .widget<PointMap>(find.byType(PointMap))
          .controller!;
      expect(controller.camera.center.latitude, closeTo(12.9, 0.00001));
      expect(controller.camera.zoom, 18);
      controller.move(const LatLng(12.95, 100.95), 15);
      await tester.pumpAndSettle();
      for (final locale in wire.Language.values) {
        await language.select(locale);
        await tester.pumpAndSettle();
        expect(controller.camera.center.latitude, closeTo(12.95, 0.00001));
        expect(controller.camera.center.longitude, closeTo(100.95, 0.00001));
        expect(controller.camera.zoom, 15);
        expect(
          tester.widget<PointMap>(find.byType(PointMap)).point!.latitude,
          12.9,
        );
        expect(
          tester
              .widget<TextField>(find.byKey(const ValueKey('map-search')))
              .controller!
              .text,
          'Pattaya',
        );
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
    },
  );
  test('R66 ADR-03 manual edits clear point and late or failed reverse keeps the draft', () async {
    final addresses = _Addresses(), sessions = _Sessions();
    final actual = AddressCubit(addresses, sessions);
    await actual.load('job');
    addresses.reverseResult = Completer();
    final pending = actual.selectPoint(const GeographicPoint(14, 101), 'en');
    await Future<void>.delayed(Duration.zero);
    expect(addresses.reverses, 1);
    actual.edit(
      actual.state.input!.copyWith(
        publicAddress: 'Manual district, Street',
        unit: '17',
      ),
    );
    addresses.reverseResult!.complete(
      const Right(
        PlaceResult(GeographicPoint(14, 101), 'Stale geocoder result'),
      ),
    );
    await pending;
    expect(actual.state.input!.publicAddress, 'Manual district, Street');
    expect(actual.state.input!.point, isNull);
    expect(actual.state.input!.unit, '17');
    addresses.reverseResult = Completer();
    final failure = actual.selectPoint(const GeographicPoint(15, 102), 'ru');
    addresses.reverseResult!.complete(const Left(AddressFailure.unavailable));
    await failure;
    expect(actual.state.geocodingFailed, true);
    expect(actual.state.input!.point, isNull);
    expect(actual.state.input!.publicAddress, 'Manual district, Street');
    expect(actual.state.input!.validForConfirmation, false);
    expect(actual.state.input!.unit, '17');
    await actual.close();
    await sessions.controller.close();
  });
  test('F5 API-03/05 address mutation retains its original intent/key and clears on session loss', () async {
    final addresses = _Addresses(), sessions = _Sessions();
    final cubit = AddressCubit(addresses, sessions);
    await cubit.load('job');
    cubit.edit(
      cubit.state.input!.copyWith(publicAddress: 'Confirmed new street'),
    );
    const point = GeographicPoint(13.8, 100.5);
    await cubit.selectPoint(
      point,
      'en',
      place: const PlaceResult(point, 'Confirmed new street'),
    );
    addresses.outcomes.add(const Left(AddressFailure.unknownOutcome));
    await cubit.save();
    final operation = cubit.state.pendingOperation;
    expect(operation, isNotNull);
    cubit.edit(
      cubit.state.input!.copyWith(publicAddress: 'Must not alter retry'),
    );
    await cubit.save();
    expect(addresses.saves.map((value) => value.id).toList(), [
      operation,
      operation,
    ]);
    expect(
      addresses.saves.every(
        (value) => value.input.publicAddress == 'Confirmed new street',
      ),
      true,
    );
    await sessions.signOut();
    expect(cubit.state.record, isNull);
    expect(cubit.state.input, isNull);
    await cubit.close();
    await sessions.controller.close();
  });

  test('D07 reverted edits replace the checkpoint and new place provenance survives reopening', () async {
    final addresses = _Addresses(), sessions = _Sessions();
    final first = AddressCubit(addresses, sessions);
    await first.load('job');
    final initial = first.state.input!;
    first.edit(initial.copyWith(publicAddress: 'Temporary street'));
    await first.selectPoint(
      initial.point!,
      'en',
      place: PlaceResult(
        initial.point!,
        initial.publicAddress,
        building: initial.building,
      ),
    );
    await first.close();
    expect(addresses.recovery!.input.sameAs(initial), true);
    final reopened = AddressCubit(addresses, sessions);
    await reopened.load('job');
    expect(reopened.state.dirty, false);
    expect(reopened.state.input!.sameAs(initial), true);
    const point = GeographicPoint(12.9, 100.8);
    await reopened.selectPoint(
      point,
      'en',
      place: const PlaceResult(
        point,
        'New Road, Pattaya',
        building: 'New hotel 12',
        locale: 'en',
      ),
    );
    expect(reopened.state.input!.building, 'New hotel 12');
    expect(reopened.state.input!.publicAutomatic, true);
    await reopened.close();
    final restored = AddressCubit(addresses, sessions);
    await restored.load('job');
    expect(restored.state.input!.buildingAutomatic, true);
    restored.edit(
      restored.state.input!.copyWith(building: 'Manual building', unit: '17'),
    );
    expect(restored.state.input!.point, isNull);
    await restored.selectPoint(
      point,
      'en',
      place: const PlaceResult(point, 'New Road, Pattaya'),
    );
    addresses.reverseResult = Completer();
    final localized = restored.relocalize('th');
    addresses.reverseResult!.complete(
      const Right(PlaceResult(point, 'ถนนทดสอบ', building: 'Other building')),
    );
    await localized;
    expect(restored.state.input!.publicAddress, 'ถนนทดสอบ');
    expect(restored.state.input!.building, 'Manual building');
    expect(restored.state.input!.unit, '17');
    expect(restored.state.input!.point!.latitude, point.latitude);
    expect(addresses.saves, isEmpty);
    await restored.close();
    await sessions.controller.close();
  });

  test('D07 recovered stale address stays conflicted until an explicit server reload', () async {
    final addresses = _Addresses(), sessions = _Sessions();
    final first = AddressCubit(addresses, sessions);
    await first.load('job');
    first.edit(first.state.input!.copyWith(publicAddress: 'Local street'));
    await first.close();
    addresses.record = JobAddress(
      jobId: 'job',
      canEdit: true,
      input: addresses.record.input.copyWith(publicAddress: 'Server street'),
      fullAddress: 'Server street',
      tiles: _tiles,
    );
    final restored = AddressCubit(addresses, sessions);
    await restored.load('job');
    expect(restored.state.failure, AddressFailure.conflict);
    expect(restored.state.input!.publicAddress, 'Local street');
    await restored.reloadConflict();
    expect(restored.state.input!.publicAddress, 'Server street');
    expect(restored.state.dirty, false);
    expect(addresses.saves, isEmpty);
    await restored.close();
    await sessions.controller.close();
  });

  Future<
    ({
      LanguageCubit language,
      AddressCubit address,
      _Addresses repository,
      _Sessions sessions,
    })
  >
  host(WidgetTester tester, {bool master = false, bool blank = false}) async {
    await prepareVisuals(tester);
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final repository = _Addresses(),
        sessions = _Sessions(),
        language = LanguageCubit(_Preference());
    if (blank) {
      repository.record = const JobAddress(
        jobId: 'job',
        canEdit: true,
        input: AddressInput(publicAddress: '', floor: '6', unit: '17'),
        fullAddress: null,
        tiles: _tiles,
      );
    }
    if (master) {
      sessions.current = const CurrentIdentity(
        'master',
        UserRole.master,
        'Synthetic master',
      );
      repository.record = JobAddress(
        jobId: 'job',
        canEdit: false,
        input: repository.record.input,
        fullAddress: 'Permitted assigned address',
        tiles: _tiles,
      );
    }
    final address = AddressCubit(repository, sessions);
    final resources = wire.FoundationCatalog.fromJson(
      jsonDecode(
        File('../../packages/contracts/lib/src/catalog.json')
            .readAsStringSync(),
      ),
    );
    await tester.pumpWidget(
      BlocProvider.value(
        value: language,
        child: EvidenceApp(
          home: AddressPage(
            catalog: resources,
            cubit: address,
            jobId: 'job',
            tileProvider: _Tiles(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return (
      language: language,
      address: address,
      repository: repository,
      sessions: sessions,
    );
  }

  testWidgets(
    'R70 focus loss resolves Central Pattaya once; preview is not stored before confirmation',
    (tester) async {
      final context = await host(tester, blank: true);
      final repo = context.repository, cubit = context.address;
      final street = find.byKey(const ValueKey('public-address'));
      final floor = find.byKey(const ValueKey('address-floor'));
      expect(
        find.byKey(const ValueKey('address-saved'), skipOffstage: false),
        findsNothing,
      );
      const place = PlaceResult(
        GeographicPoint(12.934694, 100.8834771),
        'Soi Pattaya 9, Pattaya City, Chon Buri Province',
        building: 'Central Pattaya',
      );
      repo.searchResult = Completer<Either<AddressFailure, PlaceResult>>()
        ..complete(const Right(place));
      await tester.enterText(street, 'central');
      await tester.enterText(street, 'central Pattaya');
      expect(repo.searches, isEmpty);
      await tester.tap(find.byType(AppBar));
      await tester.pumpAndSettle();
      expect(tester.testTextInput.isVisible, isFalse);
      expect(repo.searches, ['central Pattaya']);
      expect(cubit.state.preview?.building, 'Central Pattaya');
      await tester.enterText(floor, '7');
      await tester.pumpAndSettle();
      expect(cubit.state.input!.point, isNull);
      expect(repo.recovery?.input.point, isNull);
      expect(repo.saves, isEmpty);
      final mini = tester.widget<map.FlutterMap>(find.byType(map.FlutterMap));
      expect(mini.options.initialZoom, addressPointZoom);
      expect(find.byType(map.MarkerLayer), findsOneWidget);
      await captureVisual(tester, 'r70-address-preview-en');
      await tester.tap(street);
      await tester.tap(floor);
      await tester.pumpAndSettle();
      expect(repo.searches, ['central Pattaya']);
      final save = find.byKey(const ValueKey('save-address'));
      await tester.scrollUntilVisible(
        save,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      final caption = find.byKey(const ValueKey('address-preview-caption'));
      expect(
        tester
            .widget<Text>(caption)
            .textSpan!
            .toPlainText(includePlaceholders: false)
            .trimRight(),
        'Central Pattaya · Soi Pattaya 9, Pattaya City, Chon Buri',
      );
      const coords = '12.934694, 100.8834771';
      final point = find.byKey(const ValueKey('address-point'));
      expect(find.descendant(of: caption, matching: point), findsOneWidget);
      expect(tester.widget<SelectableText>(point).data, coords);
      final editor = tester.state<EditableTextState>(
        find.descendant(of: point, matching: find.byType(EditableText)),
      );
      final messenger = tester.binding.defaultBinaryMessenger;
      String? copied;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text'] as String;
        }
        if (call.method == 'Clipboard.hasStrings') {
          return {'value': copied != null};
        }
        return null;
      });
      try {
        editor.userUpdateTextEditingValue(
          TextEditingValue(
            text: coords,
            selection: TextSelection(
              baseOffset: 0,
              extentOffset: coords.length,
            ),
          ),
          SelectionChangedCause.keyboard,
        );
        editor.copySelection(SelectionChangedCause.keyboard);
        await tester.pump();
        expect(copied, coords);
      } finally {
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      }
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(tester.testTextInput.isVisible, isFalse);
      final input = repo.saves.single.input;
      expect(input.point!.matches(place.point), isTrue);
      expect(input.publicAddress, place.publicAddress);
      expect(input.building, 'Central Pattaya');
      expect((input.floor, input.unit), ('7', '17'));
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );

  test('R70 manual lookup rejects unrelated candidates and ignores a late response after an edit', () async {
    final repository = _Addresses(), sessions = _Sessions();
    final cubit = AddressCubit(repository, sessions);
    await cubit.load('job');
    cubit.edit(const AddressInput(publicAddress: 'Central', building: ''));
    await cubit.previewManualPlace('en');
    expect(cubit.state.geocodingFailed, isTrue);
    expect(cubit.state.preview, isNull);
    expect(cubit.state.input!.validForConfirmation, isFalse);
    final pending = repository.searchResult = Completer();
    cubit.edit(const AddressInput(publicAddress: 'Central Pattaya'));
    final lookup = cubit.previewManualPlace('en');
    await Future<void>.delayed(const Duration(milliseconds: 1010));
    expect(repository.searches, ['Central', 'Central Pattaya']);
    cubit.edit(const AddressInput(publicAddress: 'Different street'));
    pending.complete(const Right(_Addresses.central));
    await lookup;
    await cubit.save();
    expect(cubit.state.input!.publicAddress, 'Different street');
    expect(cubit.state.preview, isNull);
    expect(repository.saves, isEmpty);
    await cubit.close();
    await sessions.controller.close();
  });

  testWidgets(
    'F5 ADR-02/03/10 real Flutter map selects/confirms a point, cancellation does nothing and languages retain manual edits',
    (tester) async {
      final context = await host(tester);
      await tester.scrollUntilVisible(
        find.byType(map.FlutterMap),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tapAt(tester.getCenter(find.byType(map.FlutterMap)));
      await tester.pumpAndSettle();
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(context.repository.reverses, 0);
      expect(context.address.state.input!.point!.latitude, 13.7);
      await tester.scrollUntilVisible(
        find.byType(map.FlutterMap),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tapAt(tester.getCenter(find.byType(map.FlutterMap)));
      await tester.pumpAndSettle();
      await captureVisual(tester, 'map-client-en');
      await tester.drag(find.byType(map.FlutterMap).last, const Offset(40, 20));
      await tester.pumpAndSettle();
      final rect = tester.getRect(find.byType(map.FlutterMap).last);
      await tester.tapAt(rect.center + const Offset(-100, 60));
      // FlutterMap resolves single taps after the double-tap time window.
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(
        tester.widget<PointMap>(find.byType(PointMap).last).point!.longitude,
        isNot(100.5),
      );
      await tester.tap(find.byKey(const ValueKey('confirm-map-point')));
      await tester.pumpAndSettle();
      expect(context.repository.reverses, 1);
      expect(
        context.address.state.input!.publicAddress,
        'Synthetic reversed street',
      );
      expect(context.address.state.input!.point, isNotNull);
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('public-address')),
        -200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.enterText(
        find.byKey(const ValueKey('public-address')),
        'Manual district, Manual Road',
      );
      FocusManager.instance.primaryFocus?.unfocus();
      await tester.pumpAndSettle();
      for (final source in wire.Language.values) {
        for (final target in wire.Language.values.where(
          (value) => value != source,
        )) {
          await context.language.select(source);
          await tester.pumpAndSettle();
          await context.language.select(target);
          await tester.pumpAndSettle();
          await captureVisual(tester, 'address-client-${target.name}');
          expect(
            context.address.state.input!.publicAddress,
            'Manual district, Manual Road',
          );
          expect(context.address.state.input!.point, isNull);
          expect(context.address.state.input!.validForConfirmation, false);
        }
      }
      await tester.scrollUntilVisible(
        find.textContaining('Synthetic tiles'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.textContaining('Synthetic tiles'), findsOneWidget);
      await tester.tapAt(
        tester.getCenter(find.textContaining('Synthetic tiles')),
      );
      await tester.pump(const Duration(milliseconds: 350));
      await tester.pumpAndSettle();
      expect(find.byType(map.FlutterMap), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await context.language.close();
      await context.sessions.controller.close();
    },
  );
  testWidgets('F5 ADR-10 master uses the same real map in view-only mode', (
    tester,
  ) async {
    final context = await host(tester, master: true);
    final input = tester.widget<TextField>(
      find.byKey(const ValueKey('public-address')),
    );
    expect(input.readOnly, true);
    await tester.ensureVisible(find.byType(map.FlutterMap));
    await tester.tapAt(tester.getCenter(find.byType(map.FlutterMap)));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('confirm-map-point')), findsNothing);
    await tester.tapAt(tester.getCenter(find.byType(map.FlutterMap).last));
    await tester.pumpAndSettle();
    expect(context.repository.reverses, 0);
    expect(context.address.state.input!.point!.latitude, 13.7);
    for (final locale in wire.Language.values) {
      await context.language.select(locale);
      await tester.pumpAndSettle();
      await captureVisual(tester, 'map-master-${locale.name}');
    }
    await context.sessions.signOut();
    await tester.pumpAndSettle();
    expect(find.byType(map.FlutterMap), findsNothing);
    expect(find.text('Permitted assigned address'), findsNothing);
    expect(context.address.state.input, isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
    await context.language.close();
    await context.sessions.controller.close();
  });
  test(
    'R70 independent search cancellation never retains a confirmable result',
    () async {
      final cubit = PointSearchCubit(
        (text, locale) async => const Right(_Addresses.central),
        null,
      );
      await cubit.search('Central Pattaya', 'en');
      expect(cubit.state.result, isNotNull);
      cubit.cancelPending();
      expect(cubit.state.result, isNull);
      expect(cubit.state.busy, isFalse);
      await cubit.close();
    },
  );

  test('R70 original building belongs only to its confirmed point', () async {
    const first = GeographicPoint(12.9, 100.8),
        second = GeographicPoint(13.0, 100.9);
    const original = PlaceResult(
      first,
      'Original street',
      building: 'Original building',
    );
    final cubit = PointSearchCubit(
      null,
      null,
      reverse: (point, locale) async =>
          Right(PlaceResult(point, 'New street', building: 'New building')),
    );
    await cubit.resolve(first, 'th', original: original);
    expect(cubit.state.result!.building, 'Original building');
    await cubit.resolve(second, 'en', original: original);
    expect(cubit.state.result!.building, 'New building');
    await cubit.resolve(second, 'en', original: const PlaceResult(second, ''));
    expect(cubit.state.result!.building, 'New building');
    await cubit.close();
    final empty = PointSearchCubit(
      null,
      null,
      reverse: (point, locale) async =>
          Right(PlaceResult(point, 'Other street')),
    );
    await empty.resolve(second, 'en', original: original);
    expect(empty.state.result!.building, isNull);
    await empty.close();
  });

  test('R70 source verification admits exact alias and initial street without accepting unrelated text', () async {
    const point = GeographicPoint(12.934694, 100.8834771);
    const combined = PlaceResult(
      point,
      'Soi Pattaya 9, Pattaya City',
      building: 'Central Pattaya',
      verifiedInput: SearchInputMatch.streetAndBuilding,
    );
    expect(
      matchesManualPlace((
        street: 'Pattaya Sai Song Road',
        building: 'Central Pattaya',
      ), combined),
      isTrue,
    );
    const alias = PlaceResult(
      point,
      'Soi Pattaya 9, Pattaya City',
      building: 'ศูนย์การค้าทดสอบ 12',
      verifiedInput: SearchInputMatch.building,
    );
    expect(
      matchesManualPlace((street: 'Sample Mall', building: ''), alias),
      isTrue,
    );
    expect(
      matchesManualPlace((
        street: 'Unrelated road',
        building: 'Sample Mall',
      ), alias),
      isFalse,
    );
    const noProof = PlaceResult(
      point,
      'Soi Pattaya 9, Pattaya City',
      building: 'Central Pattaya',
    );
    expect(
      matchesManualPlace((
        street: 'Unrelated road',
        building: 'Central Pattaya',
      ), noProof),
      isFalse,
    );
    final addresses = _Addresses(),
        sessions = _Sessions(),
        cubit = AddressCubit(addresses, sessions);
    await cubit.load('job');
    cubit.edit(
      const AddressInput(
        publicAddress: 'Pattaya Sai Song Road',
        building: 'Central Pattaya',
      ),
    );
    addresses.searchResult = Completer()..complete(const Right(combined));
    await cubit.previewManualPlace('en');
    expect(cubit.state.preview?.publicAddress, 'Soi Pattaya 9, Pattaya City');
    expect(addresses.saves, isEmpty);
    await cubit.save();
    expect(
      addresses.saves.single.input.publicAddress,
      'Soi Pattaya 9, Pattaya City',
    );
    expect(addresses.saves.single.input.building, 'Central Pattaya');
    await cubit.close();
    await sessions.controller.close();
  });

  test('R70 locale failure blocks new dirty confirmation including refresh and recovery', () async {
    final addresses = _Addresses(), sessions = _Sessions();
    addresses.record = const JobAddress(
      jobId: 'job',
      canEdit: true,
      input: AddressInput(
        publicAddress: 'Street',
        point: GeographicPoint(13, 100),
        publicAutomatic: true,
        geocodingLanguage: 'en',
      ),
      fullAddress: 'Street',
      tiles: _tiles,
    );
    final cubit = AddressCubit(addresses, sessions);
    await cubit.load('job', locale: 'en');
    cubit.edit(cubit.state.input!.copyWith(floor: '6'));
    addresses.reverseResult = Completer()
      ..complete(const Left(AddressFailure.unavailable));
    await cubit.relocalize('th');
    expect(cubit.state.geocodingFailed, isTrue);
    expect(cubit.state.canConfirm, isFalse);
    await cubit.save();
    await cubit.refresh('job');
    expect(cubit.state.canConfirm, isFalse);
    await cubit.save();
    expect(addresses.saves, isEmpty);
    expect(cubit.state.input!.floor, '6');
    await cubit.close();
    final recovered = AddressCubit(addresses, sessions);
    await recovered.load('job', locale: 'th');
    expect(recovered.state.geocodingFailed, isTrue);
    expect(recovered.state.canConfirm, isFalse);
    await recovered.save();
    expect(addresses.saves, isEmpty);
    await recovered.close();
    await sessions.controller.close();
  });

  testWidgets(
    'R70 map edited search cannot restore old marker or enable confirmation',
    (tester) async {
      await prepareVisuals(tester);
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final language = LanguageCubit(_Preference());
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: EvidenceApp(
            home: PointMapPage(
              catalog: catalog,
              tiles: _tiles,
              editable: true,
              tileProvider: _Tiles(),
              search: (text, locale) async => const Right(_Addresses.central),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final field = find.byKey(const ValueKey('map-search')),
          confirm = find.byKey(const ValueKey('confirm-map-point'));
      await tester.enterText(field, 'Central Pattaya');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(tester.widget<PointMap>(find.byType(PointMap)).point, isNotNull);
      expect(tester.widget<FilledButton>(confirm).onPressed, isNotNull);
      await tester.enterText(field, 'Different place');
      await tester.pumpAndSettle();
      expect(tester.widget<PointMap>(find.byType(PointMap)).point, isNull);
      expect(tester.widget<FilledButton>(confirm).onPressed, isNull);
      await captureVisual(tester, 'r70-fix-map-search-edited');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
    },
  );

  testWidgets(
    'R70 late reverse after locale change preserves original building',
    (tester) async {
      await prepareVisuals(tester);
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final language = LanguageCubit(_Preference());
      final catalog = wire.FoundationCatalog.fromJson(
        jsonDecode(
          File('../../packages/contracts/lib/src/catalog.json')
              .readAsStringSync(),
        ),
      );
      final first = Completer<Either<AddressFailure, PlaceResult>>();
      GeographicPoint? selected;
      await tester.pumpWidget(
        BlocProvider.value(
          value: language,
          child: EvidenceApp(
            home: PointMapPage(
              catalog: catalog,
              tiles: _tiles,
              editable: true,
              tileProvider: _Tiles(),
              reverse: (point, locale) {
                if (selected == null) {
                  selected = point;
                  return first.future;
                }
                return Future.value(
                  Right(
                    PlaceResult(
                      point,
                      'ซอยพัทยา 9',
                      building: 'Different building',
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tapAt(tester.getCenter(find.byType(map.FlutterMap)));
      await tester.pump(const Duration(milliseconds: 350));
      expect(selected, isNotNull);
      await language.select(wire.Language.th);
      await tester.pump();
      first.complete(
        Right(
          PlaceResult(
            selected!,
            'Original street',
            building: 'Original building',
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('Original building'), findsOneWidget);
      expect(find.textContaining('Different building'), findsNothing);
      expect(
        tester
            .widget<FilledButton>(
              find.byKey(const ValueKey('confirm-map-point')),
            )
            .onPressed,
        isNotNull,
      );
      await captureVisual(tester, 'r70-fix-map-late-th');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
      await language.close();
    },
  );
}
