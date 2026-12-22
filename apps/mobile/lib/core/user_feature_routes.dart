import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import 'session/presentation/session_cubit.dart';
import 'workspace/domain/workspace_state.dart';
import 'workspace/presentation/workspace_navigation.dart';
import '../features/activity/domain/activity_repository.dart';
import '../features/activity/presentation/activity_cubit.dart';
import '../features/activity/presentation/activity_page.dart';
import '../features/activity/presentation/activity_resource_page.dart';
import '../features/messaging/presentation/conversation_cubit.dart';
import '../features/messaging/presentation/conversation_page.dart';
import '../features/messaging/presentation/support_cubit.dart';
import '../features/messaging/presentation/support_page.dart';
import '../features/address/presentation/address_cubit.dart';
import '../features/address/presentation/address_page.dart';

final class UserFeatureRoutes {
  const UserFeatureRoutes({
    required this.catalog,
    required this.sessions,
    required this.conversationCubit,
    required this.supportCubit,
    required this.activityCubit,
    this.addressCubit,
  });
  final FoundationCatalog catalog;
  final SessionCubit sessions;
  final ConversationCubit Function() conversationCubit;
  final SupportCubit Function() supportCubit;
  final ActivityCubit Function() activityCubit;
  final AddressCubit Function()? addressCubit;
  Future<void> address(BuildContext context, String id) async {
    if (addressCubit == null) return;
    await push(
      context,
      AddressPage(catalog: catalog, cubit: addressCubit!(), jobId: id),
      route: WorkRoute(WorkScreen.address, id),
    );
  }

  Future<void> push(BuildContext context, Widget page, {WorkRoute? route}) =>
      Navigator.of(context).push<void>(
        route == null
            ? MaterialPageRoute<void>(builder: (_) => page)
            : workingRoute<void>(route, (_) => page),
      );

  static WorkRoute activityRoute(ActivitySection section) =>
      WorkRoute(switch (section) {
        ActivitySection.inbox => WorkScreen.inbox,
        ActivitySection.finance => WorkScreen.finance,
        ActivitySection.preferences => WorkScreen.preferences,
      });

  Widget? restorePage(WorkRoute route) => switch (route.screen) {
    WorkScreen.address =>
      addressCubit == null
          ? null
          : AddressPage(
              catalog: catalog,
              cubit: addressCubit!(),
              jobId: route.id!,
            ),
    WorkScreen.support => _support(),
    WorkScreen.inbox => _activity(ActivitySection.inbox),
    WorkScreen.finance => _activity(ActivitySection.finance),
    WorkScreen.preferences => _activity(ActivitySection.preferences),
    WorkScreen.dialogs => ConversationPage(
      catalog: catalog,
      cubit: conversationCubit(),
      supportCubit: supportCubit,
    ),
    WorkScreen.chat => ConversationPage(
      catalog: catalog,
      cubit: conversationCubit(),
      direct: true,
      initialChatId: route.id,
    ),
    WorkScreen.jobResource => _resource('job', route.id!),
    WorkScreen.repaymentResource => _resource('repayment', route.id!),
    _ => null,
  };
  Future<void> chat(BuildContext context, String id) async {
    final epoch = sessions.repository.epoch;
    final source = ModalRoute.of(context);
    if (sessions.repository.current == null) return;
    final value = conversationCubit();
    await value.open(id);
    if (!context.mounted ||
        epoch != sessions.repository.epoch ||
        sessions.repository.current == null ||
        source != null && !source.isCurrent) {
      await value.close();
      return;
    }
    await push(
      context,
      ConversationPage(catalog: catalog, cubit: value, direct: true),
      route: WorkRoute(WorkScreen.chat, id),
    );
  }

  Widget support(BuildContext context) => _support();

  Widget _support() {
    final value = supportCubit();
    return Builder(
      builder: (routeContext) => SupportPage(
        catalog: catalog,
        cubit: value,
        openChat: (id) => chat(routeContext, id),
      ),
    );
  }

  Widget activity(BuildContext context, ActivitySection section) =>
      _activity(section);

  Widget _activity(ActivitySection section) {
    final value = activityCubit();
    return Builder(
      builder: (routeContext) => ActivityPage(
        catalog: catalog,
        cubit: value,
        section: section,
        openResource: (kind, id) {
          if (kind == 'support' || kind == 'chat') {
            chat(routeContext, id);
          } else if (kind == 'job' || kind == 'repayment') {
            push(
              routeContext,
              _resource(kind, id),
              route: WorkRoute(
                kind == 'job'
                    ? WorkScreen.jobResource
                    : WorkScreen.repaymentResource,
                id,
              ),
            );
          }
        },
      ),
    );
  }

  Widget _resource(String kind, String id) {
    final value = activityCubit();
    return Builder(
      builder: (context) => ActivityResourcePage(
        catalog: catalog,
        cubit: value,
        kind: kind,
        id: id,
        openChat: (chatId) => chat(context, chatId),
      ),
    );
  }
}
