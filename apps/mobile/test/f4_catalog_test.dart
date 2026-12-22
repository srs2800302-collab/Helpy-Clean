import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fpdart/fpdart.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:helpy_contracts/helpy_contracts.dart' as wire;
import 'package:helpy_mobile/app.dart';
import 'package:helpy_mobile/core/compact_time.dart';
import 'package:helpy_mobile/core/dependencies.dart';
import 'package:helpy_mobile/core/localization/language_cubit.dart';
import 'package:helpy_mobile/core/localization/shared_preferences_language.dart';
import 'package:helpy_mobile/features/catalog/data/catalog_api.dart';
import 'package:helpy_mobile/features/catalog/domain/catalog_repository.dart';
import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';
import 'package:helpy_mobile/core/design/helpy_theme.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'catalog_navigation.dart';

class MemoryCatalogue implements CatalogRepository {
  PublicCatalogue? value = const PublicCatalogue(
    'catalog:1',
    'catalog',
    1,
    1,
    [
      PreviewScenario(
        id: 'scenario',
        entityId: 'entity',
        categoryId: 'category',
        category: LocalizedLabel('TH category', 'RU category', 'EN category'),
        service: LocalizedLabel('TH service', 'RU service', 'EN service'),
        label: LocalizedLabel('TH action', 'RU action', 'EN action'),
        description: LocalizedLabel(
          'TH description',
          'RU description',
          'EN description',
        ),
        formId: 'form',
        linkedCategories: [],
        questions: [],
        photos: [],
        tables: [],
        stops: [],
        routes: [],
      ),
    ],
    [],
    [
      PublicCategory(
        'category',
        LocalizedLabel('TH category', 'RU category', 'EN category'),
        LocalizedLabel('TH description', 'RU description', 'EN description'),
      ),
    ],
  );
  CatalogFailure? failure;
  final List<Completer<Either<CatalogFailure, PublicCatalogue?>>> queue = [];
  @override
  Future<Either<CatalogFailure, PublicCatalogue?>> catalogue() async =>
      queue.isNotEmpty
      ? queue.removeAt(0).future
      : failure == null
      ? Right(value)
      : Left(failure!);
  @override
  Future<Either<CatalogFailure, List<PublicJob>>> jobs() async =>
      failure == null
      ? const Right([
          PublicJob(
            'job',
            100,
            'catalog:1',
            '9007199254740993123456789',
            'District, Street',
            [LocalizedLabel('TH job', 'RU job', 'EN job')],
          ),
        ])
      : Left(failure!);
}

class RealHttp extends HttpOverrides {}

class DelayedConnection implements HttpClient {
  final opened = Completer<HttpClientRequest>();
  @override
  Future<HttpClientRequest> postUrl(Uri url) => opened.future;
  @override
  void close({bool force = false}) {}
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class CancelledRequest implements HttpClientRequest {
  bool aborted = false;
  @override
  void abort([Object? exception, StackTrace? stackTrace]) {
    aborted = true;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('F4 stale responses, refresh outage and newer-version guard retain the last success', () async {
    final repository = MemoryCatalogue(),
        cubit = CatalogCubit(MemoryCatalogue());
    await cubit.close();
    final actual = CatalogCubit(repository);
    await actual.refresh();
    final old = actual.state.catalogue;
    repository.failure = CatalogFailure.network;
    await actual.refresh();
    expect(actual.state.catalogue, same(old));
    expect(actual.state.jobs, isNotEmpty);
    expect(actual.state.failure, CatalogFailure.network);
    repository.failure = null;
    final first = Completer<Either<CatalogFailure, PublicCatalogue?>>(),
        second = Completer<Either<CatalogFailure, PublicCatalogue?>>();
    repository.queue.addAll([first, second]);
    final a = actual.refresh(), b = actual.refresh();
    second.complete(
      const Right(PublicCatalogue('catalog:2', 'catalog', 2, 1, [], [], [])),
    );
    await b;
    first.complete(Right(old));
    await a;
    expect(actual.state.catalogue!.version, 2);
    repository.value = old;
    await actual.refresh();
    expect(actual.state.catalogue!.version, 2);
    await actual.close();
  });

  for (final source in wire.Language.values) {
    for (final target in wire.Language.values.where(
      (value) => value != source,
    )) {
      testWidgets(
        'F4 Mobile globe ${source.name} to ${target.name} rerenders public catalogue and job without translating',
        (tester) async {
          SharedPreferences.setMockInitialValues({
            SharedPreferencesLanguage.key: source.name,
          });
          final resources = wire.FoundationCatalog.fromJson(
            jsonDecode(
              (await tester.runAsync(
                () => rootBundle.loadString(catalogAsset),
              ))!,
            ),
          );
          final language = LanguageCubit(
                await SharedPreferencesLanguage.open(),
              ),
              cubit = CatalogCubit(MemoryCatalogue());
          await tester.pumpWidget(
            HelpyApp(
              catalog: resources,
              languageCubit: language,
              catalogCubit: cubit,
            ),
          );
          await tester.pumpAndSettle();
          final category = navigationItem('category-').first;
          final button = tester.widget<OutlinedButton>(category);

          expect(
            button.style?.backgroundColor?.resolve(const <WidgetState>{}),
            HelpyDesign.panel,
          );
          expect(
            button.style?.side?.resolve(const <WidgetState>{}),
            const BorderSide(color: HelpyDesign.controlBorder),
          );
          await tester.tap(category);
          await tester.pumpAndSettle();
          expect(
            find.byKey(const ValueKey('service-information')),
            findsNothing,
          );
          expect(navigationItem('service-'), findsNothing);
          expect(navigationItem('action-'), findsNothing);
          expect(
            find.text(
              '${source.name.toUpperCase()} service / ${source.name.toUpperCase()} action',
            ),
            findsOneWidget,
          );
          await tester.tap(find.byKey(const ValueKey('language-menu')));
          await tester.pumpAndSettle();
          expect(find.byType(PopupMenuItem<wire.Language>), findsNWidgets(3));
          await tester.tap(find.byKey(ValueKey(target.name)));
          await tester.pumpAndSettle();
          expect(
            find.text(
              '${target.name.toUpperCase()} service / ${target.name.toUpperCase()} action',
            ),
            findsOneWidget,
          );
          await returnHome(tester);
          await tester.tap(find.byKey(const ValueKey('open-jobs')));
          await tester.pumpAndSettle();
          expect(find.text('${target.name.toUpperCase()} job'), findsOneWidget);
          await tester.tap(find.text('${target.name.toUpperCase()} job'));
          await tester.pumpAndSettle();
          expect(find.text(compactTime(100)), findsOneWidget);
          expect(find.text('1970-01-01T00:01:40.000Z'), findsNothing);
          expect(
            (await SharedPreferencesLanguage.open()).read().getOrElse(
              (_) => null,
            ),
            target,
          );
          await tester.tap(find.byKey(const ValueKey('language-menu')));
          await tester.pumpAndSettle();
          await tester.tap(find.byKey(ValueKey(source.name)));
          await tester.pumpAndSettle();
          expect(find.text('${source.name.toUpperCase()} job'), findsOneWidget);
          expect(find.text(compactTime(100)), findsOneWidget);
          expect(tester.takeException(), isNull);
        },
      );
    }
  }

  testWidgets(
    'F4 anonymous order and response propose authentication; mobile viewport and foreground refresh work',
    (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      SharedPreferences.setMockInitialValues({});
      final resources = wire.FoundationCatalog.fromJson(
        jsonDecode(
          (await tester.runAsync(() => rootBundle.loadString(catalogAsset)))!,
        ),
      );
      final repository = MemoryCatalogue(),
          cubit = CatalogCubit(repository),
          language = LanguageCubit(await SharedPreferencesLanguage.open());
      await tester.pumpWidget(
        HelpyApp(
          catalog: resources,
          languageCubit: language,
          catalogCubit: cubit,
        ),
      );
      await tester.pumpAndSettle();
      await openFirstForm(tester);
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('submit-order')),
        200,
      );
      await tester.ensureVisible(find.byType(FilledButton));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('submit-order')));
      await tester.pumpAndSettle();
      expect(
        find.text(
          resources.ui(wire.Language.en, wire.UiKey.registrationRequired),
        ),
        findsOneWidget,
      );
      await tester.tap(
        find.text(resources.ui(wire.Language.en, wire.UiKey.cancel)),
      );
      await tester.pumpAndSettle();
      repository.failure = CatalogFailure.network;
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(cubit.state.failure, CatalogFailure.network);
      expect(cubit.state.catalogue, isNotNull);
      expect(tester.takeException(), isNull);
    },
  );

  test('F4 real HTTP transport validates data, handles network, API, malformed and timeout without false success', () async {
    final fixtures = jsonDecode(
      File('../../packages/contracts/fixtures/f4-api.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    var mode = 'success';
    final requests = <Map<String, dynamic>>[];
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final value = jsonDecode(
        await utf8.decoder.bind(request).join(),
      ) as Map<String, dynamic>;
      requests.add(value);
      if (mode == 'timeout') return;
      request.response.headers.contentType = ContentType.json;
      if (mode == 'api') {
        request.response.statusCode = 401;
        request.response.write(
          jsonEncode({
            'ok': false,
            'error': {'code': 'Unauthorized'},
          }),
        );
      } else if (mode == 'invalid') {
        request.response.write('{');
      } else if (request.uri.path.endsWith('/commands')) {
        request.response.write(
          jsonEncode({
            'ok': true,
            'value': {'kind': 'recorded', 'id': 'id'},
          }),
        );
      } else {
        request.response.write(
          jsonEncode({
            'ok': true,
            'value': fixtures[(value['query'] as Map<String, dynamic>)['type']],
          }),
        );
      }
      await request.response.close();
    });
    final api = CatalogApi(
      baseUrl: 'http://127.0.0.1:${server.port}',
      localTest: true,
      client: RealHttp().createHttpClient(null),
    );
    final slow = CatalogApi(
      baseUrl: api.baseUrl,
      localTest: true,
      client: RealHttp().createHttpClient(null),
      timeout: const Duration(milliseconds: 100),
    );
    try {
      final loaded = (await api.catalogue()).getRight().toNullable()!;
      final dto = wire.PublicCatalogQueryView.fromJson(
        fixtures['public_catalog'],
      ).catalog!;
      expect(loaded.scenarios.length, dto.scenarios.length);
      for (final scenario in loaded.scenarios) {
        final source = dto.scenarios.singleWhere(
          (item) => item.id == scenario.id,
        );
        final entity = dto.entities.singleWhere(
          (item) => item.id == source.entityId,
        );
        final description = dto.texts
            .singleWhere((item) => item.id == entity.description)
            .editions;
        expect(scenario.description.inLanguage('th'), description.th);
        expect(scenario.description.inLanguage('ru'), description.ru);
        expect(scenario.description.inLanguage('en'), description.en);
        expect(scenario.formId, source.form.id);
        expect(scenario.linkedCategories, source.form.linkedCategories);
        for (final table in scenario.tables) {
          final original = source.form.tables.singleWhere(
            (item) => item.id == table.id,
          );
          expect(table.minimumRows, original.minimumRows);
          expect(table.initialRows, original.initialRows);
          expect(table.fixedRows, original.fixedRows);
          expect(
            table.columns.map((column) => column.kind),
            original.columns.map((column) => column.kind),
          );
        }
      }
      expect((await api.jobs()).isRight(), true);
      mode = 'invalid';
      expect(
        (await api.catalogue()).getLeft().toNullable(),
        CatalogFailure.invalidResponse,
      );
      mode = 'api';
      expect(
        (await api.catalogue()).getLeft().toNullable(),
        CatalogFailure.denied,
      );
      mode = 'timeout';
      expect(
        (await slow.catalogue()).getLeft().toNullable(),
        CatalogFailure.timeout,
      );
      final envelope = wire.CommandEnvelope(
        operationId: 'unchanged-operation',
        command: const wire.CompleteCommand(jobId: 'job'),
      );
      expect(
        (await slow.command(envelope, 'opaque-session')).getLeft().toNullable(),
        CatalogFailure.timeout,
      );
      mode = 'success';
      await api.command(envelope, 'opaque-session');
      expect(
        requests
            .where((value) => value.containsKey('operationId'))
            .map((value) => value['operationId']),
        ['unchanged-operation', 'unchanged-operation'],
      );
      final production = CatalogApi(baseUrl: api.baseUrl);
      expect(
        (await production.catalogue()).getLeft().toNullable(),
        CatalogFailure.configuration,
      );
      production.close();
    } finally {
      slow.close();
      api.close();
      await server.close(force: true);
    }
    expect((await api.catalogue()).isLeft(), true);
  });

  test('F4 Admin publication reaches a running Mobile repository over actual Node HTTP without rebuild', () async {
    final process = await Process.start(
      'node',
      ['test/f4-preview.mjs'],
      workingDirectory: '../backend',
      environment: {'NODE_ENV': 'test', 'HELPY_F4_TEST_ONLY': 'true'},
    );
    final errors = StringBuffer();
    process.stderr.transform(utf8.decoder).listen(errors.write);
    CatalogApi? api;
    try {
      final ready = await process.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .first
          .timeout(const Duration(seconds: 20));
      final configuration = jsonDecode(ready) as Map<String, dynamic>;
      api = CatalogApi(
        baseUrl: 'http://127.0.0.1:${configuration['port']}',
        localTest: true,
        client: RealHttp().createHttpClient(null),
      );
      final cubit = CatalogCubit(api);
      await cubit.refresh();
      expect(cubit.state.catalogue!.version, 2);
      final fixtures = jsonDecode(
        File('../../packages/contracts/fixtures/f4-api.json')
            .readAsStringSync(),
      ) as Map<String, dynamic>;
      final draft =
          fixtures['admin_catalog']['current'] as Map<String, dynamic>;
      draft['version'] = 3;
      draft['sequence'] = 1;
      draft['status'] = 'draft';
      final changedCategory =
          (draft['categories'] as List<dynamic>).first as Map<String, dynamic>;
      changedCategory['order'] = 1000;
      final titleId = changedCategory['title'];
      for (final text in draft['texts'] as List<dynamic>) {
        for (final edition
            in (text['editions'] as Map<String, dynamic>).entries) {
          (edition.value as Map<String, dynamic>)['approvedBy'] = null;
          if (text['id'] == titleId) {
            (edition.value as Map<String, dynamic>)['text'] =
                'TEST ONLY ${edition.key}: F4 changed category';
          }
        }
      }
      final token = configuration['tokens']['admin'] as String;
      final commands = <wire.ApiCommand>[
        wire.SaveCatalogCommand(
          draft: wire.CatalogRevision.fromJson(draft),
          expectedSequence: null,
        ),
        wire.ApproveContentSetCommand(
          key: 'test-catalog:3',
          sequence: 1,
          revisions: (draft['texts'] as List<dynamic>)
              .map<wire.TextRevisionReference>(
                (dynamic text) => wire.TextRevisionReference(
                  textId: text['id'] as String,
                  revision: text['revision'] as int,
                ),
              )
              .toList(),
          confirmed: true,
        ),
        const wire.PublishCatalogCommand(key: 'test-catalog:3', sequence: 2),
      ];
      for (var i = 0; i < commands.length; i++) {
        expect(
          (await api.command(
            wire.CommandEnvelope(
              operationId: 'mobile-integration-$i',
              command: commands[i],
            ),
            token,
          )).isRight(),
          true,
        );
      }
      await cubit.refresh();
      expect(cubit.state.catalogue!.version, 3);
      expect(cubit.state.catalogue!.categories.last.id, changedCategory['id']);
      expect(
        cubit.state.catalogue!.categories.last.label.inLanguage('ru'),
        'TEST ONLY ru: F4 changed category',
      );
      expect(cubit.state.jobs.single.catalogKey, 'test-catalog:2');
      await cubit.close();
    } finally {
      api?.close();
      process.kill();
      await process.exitCode.timeout(const Duration(seconds: 5));
    }
    expect(errors.toString(), isEmpty);
  });

  test(
    'F4 timeout aborts a late connection before headers or payload can be sent',
    () async {
      final client = DelayedConnection(), request = CancelledRequest();
      final api = CatalogApi(
        baseUrl: 'https://fixture.invalid',
        client: client,
        timeout: const Duration(milliseconds: 10),
      );
      expect(
        (await api.catalogue()).getLeft().toNullable(),
        CatalogFailure.timeout,
      );
      client.opened.complete(request);
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(request.aborted, true);
      api.close();
    },
  );
}
