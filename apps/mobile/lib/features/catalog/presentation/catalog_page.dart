import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart' hide CatalogForm;
import 'package:material_ui/material_ui.dart';

import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../domain/catalog_repository.dart';
import 'catalog_copy.dart';
import 'catalog_cubit.dart';
import 'catalog_form.dart';

enum CatalogScreen {
  home,
  categories,
  services,
  scenarios,
  form,
  jobs,
  job,
  information,
  settings,
}

class CatalogPage extends StatefulWidget {
  const CatalogPage({
    required this.catalog,
    this.screen = CatalogScreen.home,
    this.categoryId,
    this.entityId,
    this.jobId,
    this.scenarioId,
    super.key,
  });
  final FoundationCatalog catalog;
  final CatalogScreen screen;
  final String? categoryId;
  final String? entityId;
  final String? jobId;
  final String? scenarioId;

  @override
  State<CatalogPage> createState() => _CatalogPageState();
}

class _CatalogPageState extends State<CatalogPage> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        mounted &&
        ModalRoute.of(context)?.isCurrent == true) {
      context.read<CatalogCubit>().refresh();
    }
  }

  Future<void> open(
    CatalogScreen screen, {
    String? categoryId,
    String? entityId,
    String? jobId,
    String? scenarioId,
  }) async {
    final cubit = context.read<CatalogCubit>(),
        previous = cubit.state.scenarioId;
    if (screen == CatalogScreen.form && scenarioId != null) {
      cubit.select(scenarioId);
    }
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => CatalogPage(
          catalog: widget.catalog,
          screen: screen,
          categoryId: categoryId,
          entityId: entityId,
          jobId: jobId,
          scenarioId: scenarioId,
        ),
      ),
    );
    if (mounted &&
        !cubit.isClosed &&
        screen == CatalogScreen.form &&
        widget.screen == CatalogScreen.form &&
        previous != null) {
      cubit.select(previous);
    }
  }

  void openCategory(String id, PublicCatalogue? catalogue) {
    final scenarios =
        catalogue?.scenarios
            .where((scenario) => scenario.categoryId == id)
            .toList(growable: false) ??
        <PreviewScenario>[];
    final entities = scenarios.map((scenario) => scenario.entityId).toSet();
    if (entities.length == 1) {
      if (scenarios.length == 1) {
        open(CatalogScreen.form, scenarioId: scenarios.single.id);
      } else {
        open(CatalogScreen.scenarios, entityId: entities.single);
      }
      return;
    }
    open(CatalogScreen.services, categoryId: id);
  }

  @override
  Widget build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    final locale = language.name, resources = widget.catalog;
    String t(UiKey key) => resources.ui(language, key);
    final copy = CatalogCopy(t);
    final cubit = context.read<CatalogCubit>();
    return BlocConsumer<CatalogCubit, CatalogState>(
      listenWhen: (previous, current) =>
          !previous.needsAuthentication && current.needsAuthentication,
      listener: (context, state) {
        if (ModalRoute.of(context)?.isCurrent != true) return;
        showDialog<void>(
          context: context,
          builder: (_) => AlertDialog(
            title: Text(t(UiKey.signIn)),
            content: Text(t(UiKey.registrationRequired)),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: Text(t(UiKey.cancel)),
              ),
            ],
          ),
        ).then((_) {
          if (!cubit.isClosed) cubit.dismissAuthentication();
        });
      },
      builder: (context, state) {
        final screen = widget.screen;
        final title = switch (screen) {
          CatalogScreen.home =>
            state.professional ? UiKey.professional : UiKey.customer,
          CatalogScreen.categories => UiKey.categories,
          CatalogScreen.services => UiKey.services,
          CatalogScreen.scenarios => UiKey.scenarios,
          CatalogScreen.form => UiKey.orderForm,
          CatalogScreen.jobs || CatalogScreen.job => UiKey.jobsTitle,
          CatalogScreen.information => UiKey.information,
          CatalogScreen.settings => UiKey.customer,
        };
        final contextTitle = switch (screen) {
          CatalogScreen.services =>
            state.catalogue?.categories
                .where((category) => category.id == widget.categoryId)
                .firstOrNull
                ?.label
                .inLanguage(locale),
          CatalogScreen.scenarios =>
            state.catalogue?.scenarios
                .where((scenario) => scenario.entityId == widget.entityId)
                .firstOrNull
                ?.service
                .inLanguage(locale),
          _ => null,
        };
        final children = <Widget>[];
        if (screen == CatalogScreen.home) {
          if (!state.professional) {
            final categories =
                state.catalogue?.categories ?? <PublicCategory>[];
            if (categories.isEmpty && state.catalogue != null) {
              children.add(Text(copy.noOptions));
            }
            for (var i = 0; i < categories.length; i += 2) {
              children.add(
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Row(
                    children: [
                      for (var j = i; j < i + 2; j++)
                        Expanded(
                          child: j >= categories.length
                              ? const SizedBox.shrink()
                              : Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 4,
                                  ),
                                  child: OutlinedButton(
                                    key: ValueKey(
                                      'category-${categories[j].id}',
                                    ),
                                    onPressed: () => openCategory(
                                      categories[j].id,
                                      state.catalogue,
                                    ),
                                    style: OutlinedButton.styleFrom(
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      padding: const EdgeInsets.all(8),
                                    ),
                                    child: SizedBox(
                                      height: 96,
                                      child: Column(
                                        mainAxisAlignment:
                                            MainAxisAlignment.center,
                                        children: [
                                          Icon(
                                            _categoryIcon(categories[j].id),
                                            size: 30,
                                          ),
                                          const SizedBox(height: 6),
                                          Text(
                                            categories[j].label.inLanguage(
                                              locale,
                                            ),
                                            textAlign: TextAlign.center,
                                            maxLines: 3,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                ),
                        ),
                    ],
                  ),
                ),
              );
            }
            children.addAll([
              const SizedBox(height: 16),
              OutlinedButton(
                onPressed: cubit.protectedAction,
                child: Text(t(UiKey.myOrders)),
              ),
              const SizedBox(height: 8),
              OutlinedButton(
                key: const ValueKey('open-jobs'),
                onPressed: () => open(CatalogScreen.jobs),
                child: Text(copy.openJobs),
              ),
            ]);
          } else {
            children.add(
              OutlinedButton.icon(
                key: const ValueKey('general-information'),
                onPressed: () => open(CatalogScreen.information),
                icon: const Icon(Icons.info_outline),
                label: Text(copy.workRules),
              ),
            );
          }
        }
        if (screen == CatalogScreen.settings) {
          children.addAll([
            ListTile(
              key: const ValueKey('role-client'),
              title: Text(t(UiKey.customer)),
              trailing: !state.professional ? const Icon(Icons.check) : null,
              onTap: () {
                cubit.role(false);
                Navigator.of(context).pop();
              },
            ),
            ListTile(
              key: const ValueKey('role-master'),
              title: Text(t(UiKey.professional)),
              trailing: state.professional ? const Icon(Icons.check) : null,
              onTap: () {
                cubit.role(true);
                Navigator.of(context).pop();
              },
            ),
            ListTile(
              key: const ValueKey('general-information'),
              leading: const Icon(Icons.info_outline),
              title: Text(
                state.professional ? copy.workRules : copy.generalRules,
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => open(CatalogScreen.information),
            ),
          ]);
        }
        if (screen == CatalogScreen.categories && !state.professional) {
          for (final category
              in state.catalogue?.categories ?? <PublicCategory>[]) {
            children.add(
              ListTile(
                key: ValueKey(category.id),
                title: Text(category.label.inLanguage(locale)),
                subtitle: Text(category.description.inLanguage(locale)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => openCategory(category.id, state.catalogue),
              ),
            );
          }
        }
        if (screen == CatalogScreen.services && !state.professional) {
          final seen = <String>{};
          for (final scenario
              in state.catalogue?.scenarios ?? <PreviewScenario>[]) {
            if (scenario.categoryId != widget.categoryId ||
                !seen.add(scenario.entityId)) {
              continue;
            }
            children.add(
              ListTile(
                key: ValueKey('service-${scenario.entityId}'),
                title: Text(scenario.service.inLanguage(locale)),
                subtitle: Text(scenario.description.inLanguage(locale)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () {
                  final actions =
                      state.catalogue?.scenarios
                          .where((item) => item.entityId == scenario.entityId)
                          .toList() ??
                      <PreviewScenario>[];
                  if (actions.length == 1) {
                    open(CatalogScreen.form, scenarioId: actions.single.id);
                  } else {
                    open(CatalogScreen.scenarios, entityId: scenario.entityId);
                  }
                },
              ),
            );
          }
        }
        if (screen == CatalogScreen.scenarios && !state.professional) {
          for (final scenario
              in state.catalogue?.scenarios ?? <PreviewScenario>[]) {
            if (scenario.entityId != widget.entityId) continue;
            children.add(
              ListTile(
                key: ValueKey('action-${scenario.id}'),
                title: Text(scenario.label.inLanguage(locale)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () {
                  open(CatalogScreen.form, scenarioId: scenario.id);
                },
              ),
            );
          }
        }
        if ([
              CatalogScreen.categories,
              CatalogScreen.services,
              CatalogScreen.scenarios,
            ].contains(screen) &&
            children.isEmpty &&
            state.catalogue != null &&
            !state.professional) {
          children.add(Text(copy.noOptions));
        }
        if (screen == CatalogScreen.information) {
          for (final label in state.informationFor(
            scenarioId: widget.scenarioId,
          )) {
            children.add(
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Text(label.inLanguage(locale)),
              ),
            );
          }
        }
        if (screen == CatalogScreen.jobs ||
            screen == CatalogScreen.home && state.professional) {
          if (state.jobs.isEmpty) children.add(Text(t(UiKey.noJobs)));
          for (final job in state.jobs) {
            children.add(
              Card(
                child: ListTile(
                  title: Text(
                    job.services
                        .map((item) => item.inLanguage(locale))
                        .join(' / '),
                  ),
                  subtitle: Text('${job.cep} THB\n${job.publicAddress}'),
                  isThreeLine: true,
                  onTap: () => open(CatalogScreen.job, jobId: job.id),
                ),
              ),
            );
          }
        }
        final job = state.jobs
            .where((item) => item.id == widget.jobId)
            .firstOrNull;
        if (screen == CatalogScreen.job && job == null) {
          children.add(Text(t(UiKey.noJobs)));
        }
        if (screen == CatalogScreen.job && job != null) {
          children.addAll([
            Text(
              job.services.map((item) => item.inLanguage(locale)).join(' / '),
            ),
            Text(job.id),
            Text(
              DateTime.fromMillisecondsSinceEpoch(
                job.publishedAt * 1000,
                isUtc: true,
              ).toIso8601String(),
            ),
            Text('${job.cep} THB'),
            Text(job.publicAddress),
            OutlinedButton(
              onPressed: cubit.protectedAction,
              child: Text(t(UiKey.respond)),
            ),
          ]);
        }
        return Scaffold(
          appBar: AppBar(
            centerTitle: true,
            leading: screen == CatalogScreen.home
                ? IconButton(
                    key: const ValueKey('settings'),
                    tooltip: copy.settings,
                    onPressed: () => open(CatalogScreen.settings),
                    icon: const Icon(Icons.settings_outlined),
                  )
                : null,
            title: Text(
              screen == CatalogScreen.home && !state.professional
                  ? 'Helpy'
                  : screen == CatalogScreen.settings
                  ? copy.settings
                  : screen == CatalogScreen.information
                  ? widget.scenarioId == null
                        ? (state.professional
                              ? copy.workRules
                              : copy.generalRules)
                        : copy.serviceInformation
                  : (screen == CatalogScreen.jobs ||
                            screen == CatalogScreen.job) &&
                        !state.professional
                  ? copy.openJobs
                  : screen == CatalogScreen.home && state.professional
                  ? t(UiKey.jobsTitle)
                  : contextTitle ?? t(title),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            actions: [LanguageMenu(catalog: resources)],
          ),
          body: SafeArea(
            child: Column(
              children: [
                if (state.loading) const LinearProgressIndicator(),
                if (state.failure != null)
                  Padding(
                    padding: const EdgeInsets.all(8),
                    child: Column(
                      children: [
                        Text(
                          t(UiKey.loadFailed),
                          key: const ValueKey('transport-error'),
                        ),
                        TextButton(
                          onPressed: cubit.refresh,
                          child: Text(t(UiKey.refresh)),
                        ),
                      ],
                    ),
                  ),
                if (context.watch<LanguageCubit>().state.failure != null)
                  Text(resources.text(language, TextKey.preferenceUnavailable)),
                if (screen == CatalogScreen.form &&
                    cubit.allowRevisionSelection)
                  Center(
                    child: OutlinedButton.icon(
                      key: const ValueKey('service-information'),
                      icon: const Icon(Icons.info_outline),
                      onPressed: () => open(
                        CatalogScreen.information,
                        scenarioId: widget.scenarioId,
                      ),
                      label: Text(copy.serviceInformation),
                    ),
                  ),
                Expanded(
                  child: screen == CatalogScreen.form
                      ? CatalogForm(
                          key: const ValueKey('catalog-form'),
                          catalog: resources,
                          onSelect: (id) =>
                              open(CatalogScreen.form, scenarioId: id),
                        )
                      : RefreshIndicator(
                          onRefresh: cubit.refresh,
                          child: ListView(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.all(20),
                            children: [
                              if (state.catalogue == null)
                                Text(t(UiKey.noConfiguration)),
                              ...children,
                            ],
                          ),
                        ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

IconData _categoryIcon(String id) => switch (id) {
  'air' || 'category:air' => Icons.ac_unit,
  'cleaning' || 'category:cleaning' => Icons.cleaning_services,
  'plumbing' || 'category:plumbing' => Icons.water_drop_outlined,
  'electrical' || 'category:electrical' => Icons.electrical_services,
  'locks' || 'category:locks' => Icons.key_outlined,
  'furniture' || 'category:furniture' => Icons.chair_outlined,
  'appliance' || 'category:appliance' => Icons.local_laundry_service_outlined,
  'built-in' || 'category:built-in' => Icons.handyman_outlined,
  _ => Icons.category_outlined,
};
