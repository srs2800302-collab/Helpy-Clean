import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../localization/language_cubit.dart';
import '../../session/presentation/session_cubit.dart';
import '../../user_feature_routes.dart';
import '../../../features/catalog/presentation/catalog_cubit.dart';
import '../../../features/catalog/presentation/catalog_page.dart';
import '../domain/workspace_state.dart';
import 'workspace_cubit.dart';
import 'workspace_navigation.dart';

/// SessionLifecycle mounts this only after the initial session check. No
/// protected route or draft is reconstructed before that check succeeds.
class WorkspaceHost extends StatefulWidget {
  const WorkspaceHost({
    required this.navigation,
    required this.sessions,
    required this.root,
    required this.routes,
    required this.child,
    super.key,
  });
  final WorkspaceNavigation navigation;
  final SessionCubit sessions;
  final CatalogPage root;
  final UserFeatureRoutes routes;
  final Widget child;
  @override
  State<WorkspaceHost> createState() => _WorkspaceHostState();
}

class _WorkspaceHostState extends State<WorkspaceHost> {
  WorkspaceCubit get workspace => widget.navigation.cubit;
  bool _scheduled = false,
      _resuming = false,
      _activated = false,
      _hadAccount = false;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    _schedule();
  }

  void _schedule() {
    if (_scheduled || !mounted) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (mounted) unawaited(_resume());
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  Future<void> _resume({bool retry = false}) async {
    if (!mounted || _resuming) return;
    final session = widget.sessions.state;
    if (session.busy) return;
    final navigator = widget.navigation.key.currentState;
    if (navigator == null) {
      _schedule();
      return;
    }
    final catalogue = context.read<CatalogCubit>();
    if (session.failure != null) {
      if (session.identity == null && _activated) {
        workspace.suspend();
        widget.navigation.removePrivateRoutes();
        catalogue.resetWorkspace();
      }
      return;
    }
    if (workspace.current &&
        !retry &&
        (workspace.ready || workspace.state.phase == WorkspacePhase.blocked)) {
      return;
    }
    _resuming = true;
    final request = ++_request;
    try {
      final switching = _activated;
      // A guest may finish a public form by signing in. Never carry a draft
      // from one confirmed account/role to another, or across sign-out.
      final keepGuestForm =
          switching && !_hadAccount && session.identity != null;
      if (switching) {
        workspace.suspend();
        widget.navigation.removePrivateRoutes(removeForms: !keepGuestForm);
        if (!keepGuestForm) catalogue.resetWorkspace();
      }
      if (!await workspace.begin() || !mounted || request != _request) return;
      final generation = workspace.generation;
      final recovered = workspace.state;
      bool valid() =>
          mounted &&
          workspace.current &&
          generation == workspace.generation &&
          request == _request &&
          !widget.sessions.state.busy &&
          widget.sessions.state.failure == null;
      // The first catalogue refresh is already started by the home provider.
      // Await it only when a saved form or route requires live catalogue facts.
      final needsCatalogue =
          !switching &&
          (recovered.catalogue.forms.isNotEmpty ||
              recovered.handles.any(
                (h) =>
                    h.route.catalogueScreen &&
                    h.route.screen != WorkScreen.home &&
                    h.route.screen != WorkScreen.settings,
              ));
      if (needsCatalogue) {
        if (catalogue.state.loading) {
          await catalogue.stream
              .firstWhere((s) => !s.loading)
              .timeout(const Duration(seconds: 30));
        } else if (retry &&
            (catalogue.state.catalogue == null ||
                catalogue.state.failure != null)) {
          await catalogue.refresh();
        }
        if (!valid()) return;
        if (catalogue.state.failure != null ||
            catalogue.state.catalogue == null) {
          workspace.block();
          return;
        }
      }
      if (!valid() || !navigator.mounted) return;
      if (!switching) catalogue.restoreWorkspace(recovered.catalogue);
      // Explicitly reconstruct only allowed route descriptors. Every feature
      // then performs its existing authorized read; no cached server object is
      // supplied by the workspace checkpoint.
      for (final handle
          in switching ? const <WorkHandle>[] : recovered.handles.skip(1)) {
        final route = handle.route;
        if (route.requiresSession &&
                widget.sessions.repository.current == null ||
            route.screen == WorkScreen.workbench && !workspace.localTest) {
          break;
        }
        final page = route.catalogueScreen
            ? widget.root.restorePage(route, catalogue.state)
            : route.screen == WorkScreen.workbench
            ? widget.root.workspaceBuilder?.call(navigator.context)
            : widget.routes.restorePage(route);
        if (page == null) break;
        if (route.screen == WorkScreen.form) catalogue.select(route.id!);
        unawaited(
          navigator.push<void>(
            workingRoute<void>(route, (_) => page, handle: handle),
          ),
        );
      }
      workspace.finish(widget.navigation.handles, catalogue.workspaceDraft());
      _activated = true;
      _hadAccount = session.identity != null;
    } on TimeoutException {
      workspace.block();
    } finally {
      _resuming = false;
      if (mounted &&
          (!workspace.current ||
              workspace.state.phase == WorkspacePhase.restoring) &&
          !widget.sessions.state.busy &&
          widget.sessions.state.failure == null) {
        _schedule();
      }
    }
  }

  Future<void> _retry() async {
    if (widget.sessions.state.failure != null) {
      await widget.sessions.revalidate();
      _schedule();
    } else {
      await _resume(retry: true);
    }
  }

  @override
  Widget build(
    BuildContext context,
  ) => BlocListener<SessionCubit, SessionState>(
    bloc: widget.sessions,
    listener: (_, state) => _schedule(),
    child: BlocListener<CatalogCubit, CatalogState>(
      listener: (context, _) =>
          workspace.catalogue(context.read<CatalogCubit>().workspaceDraft()),
      child: BlocBuilder<SessionCubit, SessionState>(
        bloc: widget.sessions,
        builder: (_, session) => BlocBuilder<WorkspaceCubit, WorkspaceState>(
          bloc: workspace,
          buildWhen: (previous, current) =>
              previous.phase != current.phase ||
              previous.writeFailed != current.writeFailed ||
              previous.handles.first != current.handles.first,
          builder: (context, state) {
            final language = context.watch<LanguageCubit>().state.language;
            String t(UiKey key) => widget.root.catalog.ui(language, key);
            final blocked =
                state.phase == WorkspacePhase.blocked ||
                session.failure != null;
            final guarded = !workspace.ready;
            return WorkspaceAccess(
              cubit: workspace,
              home: workspace.home,
              phase: state.phase,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  ExcludeSemantics(
                    excluding: guarded,
                    child: IgnorePointer(
                      ignoring: guarded,
                      child: Opacity(
                        opacity: guarded ? 0 : 1,
                        child: widget.child,
                      ),
                    ),
                  ),
                  if (guarded)
                    Material(
                      child: Center(
                        child: blocked
                            ? Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(t(UiKey.loadFailed)),
                                  TextButton(
                                    onPressed: _retry,
                                    child: Text(t(UiKey.retry)),
                                  ),
                                  TextButton(
                                    onPressed: widget.sessions.signOut,
                                    child: Text(t(UiKey.disconnect)),
                                  ),
                                ],
                              )
                            : const CircularProgressIndicator(),
                      ),
                    ),
                  if (!guarded && state.writeFailed)
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: SafeArea(
                        child: Material(
                          child: Wrap(
                            alignment: WrapAlignment.center,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(t(UiKey.loadFailed)),
                              TextButton(
                                onPressed: workspace.retryWrite,
                                child: Text(t(UiKey.retry)),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            );
          },
        ),
      ),
    ),
  );
}
