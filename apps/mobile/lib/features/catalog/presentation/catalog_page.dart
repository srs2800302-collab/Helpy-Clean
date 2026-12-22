import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:fpdart/fpdart.dart' show Either;
import 'package:helpy_contracts/helpy_contracts.dart' hide CatalogForm;
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/compact_time.dart';
import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../../../core/data_refresh.dart';
import '../../../core/route_polling.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../../../core/session/domain/authentication_gateway.dart';
import '../../../core/session/domain/session_repository.dart';
import '../../authentication/presentation/authentication_cubit.dart';
import '../../authentication/presentation/authentication_page.dart';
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
  roleRules,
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
    this.workspaceBuilder,
    this.supportBuilder,
    this.notificationBuilder,
    this.sessionAvailable,
    this.authenticationGateway,
    this.openAddress,
    super.key,
  });
  final FoundationCatalog catalog;
  final CatalogScreen screen;
  final String? categoryId;
  final String? entityId;
  final String? jobId;
  final String? scenarioId;
  final WidgetBuilder? workspaceBuilder;
  final WidgetBuilder? supportBuilder, notificationBuilder;
  final bool Function()? sessionAvailable;
  final AuthenticationGateway? authenticationGateway;
  final Future<void> Function(BuildContext, String)? openAddress;

  CatalogPage? restorePage(WorkRoute route, CatalogState state) {
    if (!route.catalogueScreen || route.screen == WorkScreen.home) return null;
    final screen = CatalogScreen.values.byName(route.screen.name);
    final id = route.id;
    final scenarios = state.catalogue?.scenarios ?? const <PreviewScenario>[];
    final allowed = switch (screen) {
      CatalogScreen.services =>
        !state.professional && scenarios.any((s) => s.categoryId == id),
      CatalogScreen.scenarios =>
        !state.professional && scenarios.any((s) => s.entityId == id),
      CatalogScreen.form =>
        !state.professional && scenarios.any((s) => s.id == id),
      CatalogScreen.categories =>
        !state.professional && state.catalogue != null,
      CatalogScreen.job => state.jobs.any((job) => job.id == id),
      CatalogScreen.information =>
        id == null || scenarios.any((s) => s.id == id),
      _ => true,
    };
    if (!allowed) return null;
    return CatalogPage(
      catalog: catalog,
      screen: screen,
      categoryId: screen == CatalogScreen.services ? id : null,
      entityId: screen == CatalogScreen.scenarios ? id : null,
      jobId: screen == CatalogScreen.job ? id : null,
      scenarioId:
          screen == CatalogScreen.form || screen == CatalogScreen.information
          ? id
          : null,
      workspaceBuilder: workspaceBuilder,
      supportBuilder: supportBuilder,
      notificationBuilder: notificationBuilder,
      sessionAvailable: sessionAvailable,
      authenticationGateway: authenticationGateway,
      openAddress: openAddress,
    );
  }

  @override
  State<CatalogPage> createState() => _CatalogPageState();
}

class _CatalogPageState extends State<CatalogPage>
    with WidgetsBindingObserver, RoutePolling<CatalogPage> {
  final _scroll = ScrollController();
  late final _workspaceScroll = WorkspaceScroll(_scroll);
  int _informationRevision = 0;

  Future<void> _refresh() {
    if (widget.screen == CatalogScreen.information ||
        widget.screen == CatalogScreen.roleRules) {
      setState(() => _informationRevision++);
    }
    return context.read<CatalogCubit>().refresh();
  }

  @override
  void startRoutePolling() {
    if (widget.screen == CatalogScreen.form &&
        widget.scenarioId != null &&
        ModalRoute.of(context)?.isCurrent == true) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && ModalRoute.of(context)?.isCurrent == true) {
          context.read<CatalogCubit>().select(widget.scenarioId!);
        }
      });
    }
  }

  @override
  void stopRoutePolling() {}
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    _workspaceScroll.dispose();
    _scroll.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        mounted &&
        ModalRoute.of(context)?.isCurrent == true) {
      _refresh();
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
      workingRoute<void>(
        WorkRoute(
          WorkScreen.values.byName(screen.name),
          categoryId ?? entityId ?? jobId ?? scenarioId,
        ),
        (_) => CatalogPage(
          catalog: widget.catalog,
          screen: screen,
          categoryId: categoryId,
          entityId: entityId,
          jobId: jobId,
          openAddress: widget.openAddress,
          scenarioId: scenarioId,
          workspaceBuilder: widget.workspaceBuilder,
          supportBuilder: widget.supportBuilder,
          notificationBuilder: widget.notificationBuilder,
          sessionAvailable: widget.sessionAvailable,
          authenticationGateway: widget.authenticationGateway,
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
    final sessions = context.read<CatalogCubit>().sessions;
    if (sessions == null) return _build(context);
    return StreamBuilder(
      stream: sessions.changes,
      builder: (context, _) => _build(context),
    );
  }

  Widget _build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    final locale = language.name, resources = widget.catalog;
    String t(UiKey key) => resources.ui(language, key);
    final copy = CatalogCopy(t);
    final cubit = context.read<CatalogCubit>();
    return BlocConsumer<CatalogCubit, CatalogState>(
      listenWhen: (previous, current) =>
          !previous.needsAuthentication && current.needsAuthentication,
      listener: (context, state) async {
        if (ModalRoute.of(context)?.isCurrent != true) {
          return;
        }
        final mode = await showDialog<AuthenticationMode>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            scrollable: true,
            title: Text(t(UiKey.authSignInTitle), textAlign: TextAlign.center),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  t(UiKey.registrationRequired),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                FilledButton(
                  key: const ValueKey('auth-dialog-sign-in'),
                  onPressed: () =>
                      Navigator.of(dialogContext)
                          .pop(AuthenticationMode.signIn),
                  child: Text(t(UiKey.signIn), textAlign: TextAlign.center),
                ),
                const SizedBox(height: 8),
                OutlinedButton(
                  key: const ValueKey('auth-dialog-register'),
                  onPressed: () =>
                      Navigator.of(dialogContext)
                          .pop(AuthenticationMode.register),
                  child: Text(
                    t(UiKey.authRegister),
                    textAlign: TextAlign.center,
                  ),
                ),
                const SizedBox(height: 8),
                TextButton(
                  key: const ValueKey('auth-dialog-cancel'),
                  onPressed: () => Navigator.of(dialogContext).pop(),
                  child: Text(t(UiKey.cancel), textAlign: TextAlign.center),
                ),
              ],
            ),
          ),
        );
        if (!cubit.isClosed) {
          cubit.dismissAuthentication();
        }
        if (!context.mounted ||
            mode == null ||
            ModalRoute.of(context)?.isCurrent != true) {
          return;
        }
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => AuthenticationPage(
              catalog: resources,
              mode: mode,
              gateway: widget.authenticationGateway,
              sessionAvailable: widget.sessionAvailable,
            ),
          ),
        );
      },
      builder: (context, state) {
        final screen = widget.screen;
        _workspaceScroll.bind(
          context,
          ready:
              !state.loading &&
              state.catalogue != null &&
              state.failure == null,
        );
        final title = switch (screen) {
          CatalogScreen.home =>
            state.professional ? UiKey.professional : UiKey.customer,
          CatalogScreen.categories => UiKey.categories,
          CatalogScreen.services => UiKey.services,
          CatalogScreen.scenarios => UiKey.scenarios,
          CatalogScreen.form => UiKey.orderForm,
          CatalogScreen.jobs || CatalogScreen.job => UiKey.jobsTitle,
          CatalogScreen.information ||
          CatalogScreen.roleRules => UiKey.information,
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
                  padding: const EdgeInsets.only(bottom: HelpyDesign.gap),
                  child: IntrinsicHeight(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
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
                                        backgroundColor: HelpyDesign.panel,
                                        side: const BorderSide(
                                          color: HelpyDesign.controlBorder,
                                        ),
                                        shape: HelpyDesign.shape,
                                        padding: const EdgeInsets.all(
                                          HelpyDesign.gap,
                                        ),
                                      ),
                                      child: ConstrainedBox(
                                        constraints: const BoxConstraints(
                                          minHeight: 96,
                                        ),
                                        child: Column(
                                          mainAxisSize: MainAxisSize.min,
                                          mainAxisAlignment:
                                              MainAxisAlignment.center,
                                          children: [
                                            Icon(
                                              _categoryIcon(categories[j].id),
                                              size: HelpyDesign.icon,
                                            ),
                                            const SizedBox(
                                              height: HelpyDesign.gap,
                                            ),
                                            Text(
                                              categories[j].label.inLanguage(
                                                locale,
                                              ),
                                              textAlign: TextAlign.center,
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
          }
        }
        if (screen == CatalogScreen.settings) {
          void openUtility(WidgetBuilder builder, WorkScreen screen) {
            if (widget.sessionAvailable?.call() != true) {
              cubit.protectedAction();
              return;
            }
            final page = builder(context);
            Navigator.of(context)
                .push(workingRoute<void>(WorkRoute(screen), (_) => page));
          }

          if (widget.workspaceBuilder != null) {
            children.add(
              ListTile(
                key: const ValueKey('local-workspace'),
                title: Text(t(UiKey.localWorkspace)),
                leading: const Icon(Icons.hub_outlined),
                onTap: () => Navigator.of(context).push(
                  workingRoute<void>(
                    const WorkRoute(WorkScreen.workbench),
                    widget.workspaceBuilder!,
                  ),
                ),
              ),
            );
          }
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
              title: Text(copy.generalRules),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => open(CatalogScreen.information),
            ),
            if (cubit.sessions?.current case final identity?)
              ListTile(
                key: const ValueKey('own-role-rules'),
                leading: const Icon(Icons.info_outline),
                title: Text(
                  t(
                    identity.role == UserRole.master
                        ? UiKey.masterRules
                        : UiKey.clientRules,
                  ),
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => open(CatalogScreen.roleRules),
              ),
            if (widget.notificationBuilder != null)
              ListTile(
                key: const ValueKey('settings-notifications'),
                leading: const Icon(Icons.notifications_none),
                title: Text(t(UiKey.notificationPreferences)),
                onTap: () => openUtility(
                  widget.notificationBuilder!,
                  WorkScreen.preferences,
                ),
              ),
            if (widget.supportBuilder != null)
              ListTile(
                key: const ValueKey('settings-support'),
                leading: const Icon(Icons.support_agent_outlined),
                title: Text(t(UiKey.contactHelpy)),
                onTap: () =>
                    openUtility(widget.supportBuilder!, WorkScreen.support),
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
        final sessions = cubit.sessions,
            activeRole = cubit.sessions?.current?.role;
        if (screen == CatalogScreen.information && widget.scenarioId == null) {
          children.addAll(
            _informationCards(
              context,
              (activeRole == null ? state.informationFor() : state.generalRules)
                  .map((label) => label.inLanguage(locale)),
            ),
          );
        } else if (screen == CatalogScreen.information ||
            screen == CatalogScreen.roleRules) {
          final roleOnly = screen == CatalogScreen.roleRules;
          final key = state.catalogue?.key;
          final scenario = widget.scenarioId;
          final epoch = sessions?.epoch;
          if (key != null && sessions != null && activeRole != null) {
            children.add(
              _AuthorizedInformation(
                key: ValueKey((
                  key,
                  scenario,
                  epoch,
                  activeRole,
                  locale,
                  _informationRevision,
                )),
                load: () => cubit.authorizedInformation(
                  key,
                  scenario,
                  locale,
                  roleOnly: roleOnly,
                ),
                render: (texts) => Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: _informationCards(
                    context,
                    texts,
                    sessions: sessions,
                  ),
                ),
                loading: t(UiKey.loading),
                failed: t(UiKey.loadFailed),
                retryLabel: t(UiKey.retry),
                retry: _refresh,
              ),
            );
          } else if (roleOnly) {
            children.add(Text(t(UiKey.accessDenied)));
          } else {
            children.addAll(
              _informationCards(
                context,
                state
                    .informationFor(scenarioId: scenario)
                    .map((label) => label.inLanguage(locale)),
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
            Text(compactTime(job.publishedAt)),
            Text('${job.cep} THB'),
            Text(job.publicAddress),
            if (widget.openAddress != null)
              TextButton(
                onPressed: () => widget.openAddress!(context, job.id),
                child: Text(t(UiKey.addressMap)),
              ),
            OutlinedButton(
              onPressed: cubit.protectedAction,
              child: Text(t(UiKey.respond)),
            ),
          ]);
        }
        return HelpyScaffold(
          appBar: HelpyAppBar(
            inboxCatalog: resources,
            leading: screen == CatalogScreen.home
                ? IconButton(
                    key: const ValueKey('settings'),
                    tooltip: copy.settings,
                    onPressed: () => open(CatalogScreen.settings),
                    icon: const Icon(Icons.settings_outlined),
                  )
                : null,
            title: screen == CatalogScreen.home && !state.professional
                ? 'Helpy'
                : screen == CatalogScreen.settings
                ? copy.settings
                : screen == CatalogScreen.roleRules
                ? t(
                    activeRole == UserRole.master
                        ? UiKey.masterRules
                        : UiKey.clientRules,
                  )
                : screen == CatalogScreen.information
                ? (widget.scenarioId == null
                      ? copy.generalRules
                      : copy.serviceInformation)
                : (screen == CatalogScreen.jobs ||
                          screen == CatalogScreen.job) &&
                      !state.professional
                ? copy.openJobs
                : screen == CatalogScreen.home && state.professional
                ? t(UiKey.jobsTitle)
                : contextTitle ?? t(title),
            actions: [LanguageMenu(catalog: resources)],
          ),
          bottomNavigationBar: screen == CatalogScreen.form
              ? SafeArea(
                  key: const ValueKey('order-form-footer'),
                  top: false,
                  maintainBottomViewPadding: true,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (widget.workspaceBuilder != null)
                          TextButton(
                            key: const ValueKey('order-address-entry'),
                            onPressed: () => Navigator.of(context).push(
                              workingRoute<void>(
                                const WorkRoute(WorkScreen.workbench),
                                widget.workspaceBuilder!,
                              ),
                            ),
                            child: Text(t(UiKey.addressMap)),
                          ),
                        if (!state.professional && state.scenario != null)
                          FilledButton(
                            key: const ValueKey('submit-order'),
                            onPressed: state.canStartOrder
                                ? cubit.startOrder
                                : null,
                            child: Text(copy.submitOrder),
                          ),
                      ],
                    ),
                  ),
                )
              : null,
          body: SafeArea(
            child: Column(
              children: [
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
                    (cubit.allowRevisionSelection || activeRole != null))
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
                          controller: _scroll,
                          catalog: resources,
                          onSelect: (id) =>
                              open(CatalogScreen.form, scenarioId: id),
                        )
                      : screen == CatalogScreen.settings
                      ? DataRefresh(
                          onRefresh: _refresh,
                          child: Column(
                            children: [
                              DataProgress(loading: state.loading),
                              Expanded(
                                child: _SettingsMenu(
                                  controller: _scroll,
                                  configurationNotice: state.catalogue == null
                                      ? t(UiKey.noConfiguration)
                                      : null,
                                  items: children,
                                ),
                              ),
                            ],
                          ),
                        )
                      : DataRefresh(
                          enabled: screen != CatalogScreen.settings,
                          onRefresh: _refresh,
                          child: ListView(
                            controller: _scroll,
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.all(
                              HelpyDesign.screenPadding,
                            ),
                            children: [
                              DataProgress(loading: state.loading),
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

  List<Widget> _informationCards(
    BuildContext context,
    Iterable<String> texts, {
    SessionRepository? sessions,
  }) => [
    for (final (index, text) in texts.indexed)
      if (widget.scenarioId != null)
        Padding(padding: const EdgeInsets.only(bottom: 16), child: Text(text))
      else
        Card(
          key: ValueKey('role-rule-$index'),
          color: HelpyDesign.panel,
          elevation: 0,
          shape: HelpyDesign.cardShape,
          clipBehavior: Clip.antiAlias,
          margin: const EdgeInsets.only(bottom: HelpyDesign.gap),
          child: ListTile(
            title: Text(text, maxLines: 3, overflow: TextOverflow.ellipsis),
            onTap: () {
              final epoch = sessions?.epoch, role = sessions?.current?.role;
              showDialog<void>(
                context: context,
                builder: (dialogContext) {
                  Widget detail() => Dialog(
                    constraints: const BoxConstraints(maxWidth: 540),
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      child: InkWell(
                        key: const ValueKey('expanded-role-rule'),
                        onTap: () => Navigator.pop(dialogContext),
                        child: Padding(
                          padding: const EdgeInsets.all(
                            HelpyDesign.screenPadding,
                          ),
                          child: Text(text, style: HelpyDesign.heading),
                        ),
                      ),
                    ),
                  );
                  if (sessions == null) return detail();
                  return StreamBuilder(
                    stream: sessions.changes,
                    builder: (_, _) =>
                        sessions.epoch == epoch &&
                            sessions.current?.role == role &&
                            role != null
                        ? detail()
                        : const SizedBox.shrink(),
                  );
                },
              );
            },
          ),
        ),
  ];
}

class _AuthorizedInformation extends StatefulWidget {
  const _AuthorizedInformation({
    required this.load,
    required this.render,
    required this.loading,
    required this.failed,
    required this.retryLabel,
    required this.retry,
    super.key,
  });
  final Future<Either<CatalogFailure, List<String>>> Function() load;
  final Widget Function(List<String>) render;
  final String loading, failed, retryLabel;
  final VoidCallback retry;

  @override
  State<_AuthorizedInformation> createState() => _AuthorizedInformationState();
}

class _AuthorizedInformationState extends State<_AuthorizedInformation> {
  late final _request = widget.load();

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: _request,
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return Text(widget.loading);
      }
      final texts = snapshot.data?.getRight().toNullable();
      if (texts != null) return widget.render(texts);
      return Column(
        children: [
          Text(widget.failed),
          TextButton(onPressed: widget.retry, child: Text(widget.retryLabel)),
        ],
      );
    },
  );
}

class _SettingsMenu extends StatelessWidget {
  const _SettingsMenu({
    required this.items,
    required this.controller,
    this.configurationNotice,
  });
  final ScrollController controller;

  final List<Widget> items;
  final String? configurationNotice;
  static const _padding = HelpyDesign.screenPadding;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final available = constraints.maxHeight - 2 * _padding;
        return SingleChildScrollView(
          key: const ValueKey('settings-scroll'),
          controller: controller,
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(_padding),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: available > 0 ? available : 0,
            ),
            child: Center(
              child: Column(
                key: const ValueKey('settings-group'),
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (configurationNotice != null) ...[
                    Text(configurationNotice!),
                    const SizedBox(height: 8),
                  ],
                  for (var i = 0; i < items.length; i++) ...[
                    if (i > 0) const SizedBox(height: 8),
                    Card(
                      margin: EdgeInsets.zero,
                      elevation: 0,
                      color: HelpyDesign.panel,
                      surfaceTintColor: Colors.transparent,
                      shape: HelpyDesign.cardShape,
                      clipBehavior: Clip.antiAlias,
                      child: items[i],
                    ),
                  ],
                ],
              ),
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
