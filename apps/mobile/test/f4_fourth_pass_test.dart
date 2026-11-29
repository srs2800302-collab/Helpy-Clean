import 'package:flutter_test/flutter_test.dart';

import 'package:helpy_mobile/features/catalog/presentation/catalog_cubit.dart';

import 'f4_third_pass_test.dart' show Repository, configuration;

void main() {
  test('Mobile: initial absence of publication is legitimate', () async {
    final repository = Repository()..config = null;
    final cubit = CatalogCubit(repository);
    addTearDown(cubit.close);

    await cubit.refresh();

    expect(cubit.state.catalogue, isNull);
  });

  test('Mobile: empty stale response cannot erase known publication', () async {
    final repository = Repository()..config = configuration(version: 2);

    final cubit = CatalogCubit(repository);
    addTearDown(cubit.close);

    await cubit.refresh();
    cubit.select('first');
    cubit.answer('answer-first', 'Retained independent answer');

    cubit.cell('table-first', 0, 'cell-first', 'Retained cell');
    cubit.select('second');
    cubit.answer('answer-second', 'Retained second form');
    cubit.select('first');

    repository.config = null;
    await cubit.refresh();

    expect(cubit.state.catalogue?.version, 2);
    expect(cubit.state.answers['answer-first'], 'Retained independent answer');
    expect(
      cubit.state.tables['table-first']?.first['cell-first'],
      'Retained cell',
    );
    cubit.select('second');
    expect(cubit.state.answers['answer-second'], 'Retained second form');
    repository.config = configuration(version: 3);
    await cubit.refresh();
    expect(cubit.state.catalogue?.version, 3);
    expect(cubit.state.answers['answer-second'], 'Retained second form');
  });

  test('Preview: explicit clear still removes previous answers', () async {
    final repository = Repository();

    final cubit = CatalogCubit(repository, allowRevisionSelection: true);

    addTearDown(cubit.close);

    await cubit.refresh();
    cubit.select('first');
    cubit.answer('answer-first', 'Preview answer');

    cubit.clear();

    expect(cubit.state.catalogue, isNull);
    expect(cubit.state.answers, isEmpty);
    expect(cubit.state.tables, isEmpty);
  });
}
