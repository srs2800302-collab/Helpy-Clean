import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import 'core/design/helpy_theme.dart';
import 'core/design/helpy_app_bar.dart';
import 'core/localization/language_cubit.dart';
import 'core/localization/language_menu.dart';
import 'core/session/domain/session_repository.dart';
import 'core/session/presentation/session_cubit.dart';
import 'features/address/presentation/address_cubit.dart';
import 'features/address/presentation/address_page.dart';
import 'features/messaging/presentation/conversation_cubit.dart';
import 'features/messaging/presentation/conversation_page.dart';
import 'features/messaging/presentation/support_cubit.dart';
import 'features/activity/presentation/activity_cubit.dart';
import 'features/activity/domain/activity_repository.dart';
import 'core/user_feature_routes.dart';
import 'core/workspace/domain/workspace_state.dart';
import 'core/workspace/presentation/workspace_navigation.dart';

/// Isolated localTest entry into the real API-backed feature, not a production login.
class LocalTestWorkbench extends StatefulWidget {
  const LocalTestWorkbench({
    required this.catalog,
    required this.sessions,
    required this.addressCubit,
    required this.conversationCubit,
    required this.supportCubit,
    required this.activityCubit,
    super.key,
  });
  final FoundationCatalog catalog;
  final SessionCubit sessions;
  final AddressCubit Function() addressCubit;
  final ConversationCubit Function() conversationCubit;
  final SupportCubit Function() supportCubit;
  final ActivityCubit Function() activityCubit;
  @override
  State<LocalTestWorkbench> createState() => _LocalTestWorkbenchState();
}

class _LocalTestWorkbenchState extends State<LocalTestWorkbench> {
  final _token = TextEditingController(), _job = TextEditingController();
  late final _routes = UserFeatureRoutes(
    catalog: widget.catalog,
    sessions: widget.sessions,
    conversationCubit: widget.conversationCubit,
    supportCubit: widget.supportCubit,
    activityCubit: widget.activityCubit,
    addressCubit: widget.addressCubit,
  );
  MaterialPageRoute<T> _route<T>(Widget page, WorkRoute route) =>
      workingRoute<T>(route, (_) => page);
  @override
  void dispose() {
    _token.dispose();
    _job.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => BlocProvider.value(
    value: widget.sessions,
    child: BlocBuilder<SessionCubit, SessionState>(
      builder: (context, state) {
        final language = context.watch<LanguageCubit>().state.language;
        String t(UiKey key) => widget.catalog.ui(language, key);
        return HelpyScaffold(
          appBar: HelpyAppBar(
            inboxCatalog: widget.catalog,
            title: t(UiKey.localWorkspace),
            actions: [LanguageMenu(catalog: widget.catalog)],
          ),
          body: SafeArea(
            child: ListView(
              padding: const EdgeInsets.all(HelpyDesign.screenPadding),
              children: [
                if (state.busy) const LinearProgressIndicator(),
                if (state.failure != null)
                  Text(
                    t(
                      state.failure == SessionFailure.denied
                          ? UiKey.accessDenied
                          : UiKey.loadFailed,
                    ),
                  ),
                if (state.identity == null) ...[
                  TextField(
                    key: const ValueKey('test-session-token'),
                    controller: _token,
                    obscureText: true,
                    enableSuggestions: false,
                    autocorrect: false,
                    decoration: InputDecoration(
                      labelText: t(UiKey.sessionToken),
                    ),
                  ),
                  FilledButton(
                    onPressed: state.busy
                        ? null
                        : () {
                            final token = _token.text;
                            _token.clear();
                            widget.sessions.attach(token);
                          },
                    child: Text(t(UiKey.connect)),
                  ),
                ] else ...[
                  Text(
                    '${t(UiKey.confirmedSession)}: ${state.identity!.displayName} / ${t(state.identity!.role == UserRole.client ? UiKey.customer : UiKey.professional)}',
                  ),
                  TextButton(
                    onPressed: widget.sessions.signOut,
                    child: Text(t(UiKey.disconnect)),
                  ),
                  FilledButton(
                    key: const ValueKey('open-activity'),
                    onPressed: () => _routes.push(
                      context,
                      _routes.activity(context, ActivitySection.inbox),
                      route: UserFeatureRoutes.activityRoute(
                        ActivitySection.inbox,
                      ),
                    ),
                    child: Text(t(UiKey.notificationsTitle)),
                  ),
                  FilledButton(
                    key: const ValueKey('open-finance'),
                    onPressed: () => _routes.push(
                      context,
                      _routes.activity(context, ActivitySection.finance),
                      route: UserFeatureRoutes.activityRoute(
                        ActivitySection.finance,
                      ),
                    ),
                    child: Text(t(UiKey.finance)),
                  ),
                  FilledButton(
                    key: const ValueKey('open-dialogs'),
                    onPressed: () => Navigator.of(context).push(
                      _route<void>(
                        ConversationPage(
                          catalog: widget.catalog,
                          cubit: widget.conversationCubit(),
                          supportCubit: widget.supportCubit,
                        ),
                        const WorkRoute(WorkScreen.dialogs),
                      ),
                    ),
                    child: Text(t(UiKey.dialogs)),
                  ),
                  TextField(
                    key: const ValueKey('address-job-id'),
                    controller: _job,
                    decoration: InputDecoration(
                      labelText: t(UiKey.jobIdentifier),
                    ),
                  ),
                  FilledButton(
                    key: const ValueKey('open-address'),
                    onPressed: () {
                      if (_job.text.trim().isNotEmpty) {
                        Navigator.of(context).push(
                          _route<void>(
                            AddressPage(
                              catalog: widget.catalog,
                              cubit: widget.addressCubit(),
                              jobId: _job.text.trim(),
                            ),
                            WorkRoute(WorkScreen.address, _job.text.trim()),
                          ),
                        );
                      }
                    },
                    child: Text(t(UiKey.addressMap)),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    ),
  );
}
