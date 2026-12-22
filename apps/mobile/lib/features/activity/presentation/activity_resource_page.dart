import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/anchored_scroll_controller.dart';
import '../../../core/data_refresh.dart';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/deadline_label.dart';
import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../domain/activity_repository.dart';
import 'activity_cubit.dart';
import 'financial_record_card.dart';
import '../../../core/route_polling.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';

class ActivityResourcePage extends StatefulWidget {
  const ActivityResourcePage({
    required this.catalog,
    required this.cubit,
    required this.kind,
    required this.id,
    required this.openChat,
    super.key,
  });
  final FoundationCatalog catalog;
  final ActivityCubit cubit;
  final String kind, id;
  final Future<void> Function(String) openChat;
  @override
  State<ActivityResourcePage> createState() => _ActivityResourcePageState();
}

class _ActivityResourcePageState extends State<ActivityResourcePage>
    with WidgetsBindingObserver, RoutePolling<ActivityResourcePage> {
  @override
  void startRoutePolling() {
    if (routePollingForeground) {
      widget.cubit.startResource(widget.kind, widget.id);
    }
  }

  @override
  void stopRoutePolling() => widget.cubit.stop();
  final _scroll = AnchoredScrollController();
  late final _workspaceScroll = WorkspaceScroll(_scroll);
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    startRoutePolling();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) {
      stopRoutePolling();
    } else if (ModalRoute.of(context)?.isCurrent == true) {
      startRoutePolling();
    }
  }

  @override
  void dispose() {
    _workspaceScroll.dispose();
    _scroll.dispose();
    WidgetsBinding.instance.removeObserver(this);
    widget.cubit.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    String t(UiKey key) => widget.catalog.ui(language, key);
    return BlocConsumer<ActivityCubit, ActivityState>(
      bloc: widget.cubit,
      listener: (context, state) {
        if (state.failure == ActivityFailure.denied) {
          WorkspaceAccess.of(context)?.revoke();
        }
      },
      builder: (context, state) {
        _workspaceScroll.bind(
          context,
          ready: state.resource != null && !state.busy && state.failure == null,
        );
        return HelpyScaffold(
          appBar: HelpyAppBar(
            inboxCatalog: widget.catalog,
            title: widget.kind == 'repayment'
                ? t(UiKey.repayment)
                : widget.kind == 'job'
                ? t(UiKey.jobContext)
                : widget.catalog.code(language, widget.kind),
            actions: [LanguageMenu(catalog: widget.catalog)],
          ),
          body: SafeArea(
            child: DataRefresh(
              onRefresh: () =>
                  widget.cubit.loadResource(widget.kind, widget.id),
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                controller: _scroll,
                padding: const EdgeInsets.all(HelpyDesign.screenPadding),
                children: [
                  DataProgress(loading: state.busy),
                  if (state.failure != null)
                    Text(
                      t(
                        state.failure == ActivityFailure.denied
                            ? UiKey.accessDenied
                            : UiKey.loadFailed,
                      ),
                    ),
                  if (state.resource case final value?) ...[
                    if (value.financialRecord case final record?)
                      FinancialRecordCard(
                        record: record,
                        catalog: widget.catalog,
                        language: language,
                        openChat:
                            value.chatId != null &&
                                value.chatId == record.supportChatId
                            ? widget.openChat
                            : null,
                      )
                    else
                      Text(widget.catalog.code(language, value.state)),
                    if (value.deadline != null)
                      DeadlineLabel(
                        deadline: value.deadline!,
                        catalog: widget.catalog,
                        language: language,
                      ),
                    if (value.chatId != null &&
                        value.financialRecord?.supportChatId == null)
                      TextButton(
                        onPressed: () => widget.openChat(value.chatId!),
                        child: Text(
                          t(
                            value.kind == 'repayment'
                                ? UiKey.openSupportChat
                                : UiKey.dialogs,
                          ),
                        ),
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
