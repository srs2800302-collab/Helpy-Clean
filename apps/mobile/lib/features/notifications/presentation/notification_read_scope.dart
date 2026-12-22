import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/helpy_theme.dart';
import '../../../core/session/presentation/session_cubit.dart';
import '../../../core/sync/presentation/addressed_refresh_cubit.dart';
import '../domain/notification_read_repository.dart';
import 'notification_read_cubit.dart';

String unreadLabel(Language language) => switch (language) {
  Language.ru => 'Непрочитанные',
  Language.en => 'Unread',
  Language.th => 'ยังไม่ได้อ่าน',
};
String latestMessageLabel(Language language) => switch (language) {
  Language.ru => 'К последнему сообщению',
  Language.en => 'Go to latest message',
  Language.th => 'ไปที่ข้อความล่าสุด',
};
String firstUnreadMessageLabel(Language language) => switch (language) {
  Language.ru => 'К первому непрочитанному',
  Language.en => 'Go to first unread message',
  Language.th => 'ไปที่ข้อความแรกที่ยังไม่ได้อ่าน',
};
String markReadLabel(Language language) => switch (language) {
  Language.ru => 'Отметить прочитанным',
  Language.en => 'Mark as read',
  Language.th => 'ทำเครื่องหมายว่าอ่านแล้ว',
};

/// The scope is mounted below the existing startup/session guard. Preview and
/// guest-only tests need not supply a read repository.
class NotificationReadScope extends StatefulWidget {
  const NotificationReadScope({
    required this.repository,
    required this.sessions,
    required this.openInbox,
    required this.child,
    this.refreshCycle,
    super.key,
  });
  final NotificationReadRepository repository;
  final AddressedRefreshCubit? refreshCycle;
  final SessionCubit sessions;
  final void Function(BuildContext) openInbox;
  final Widget child;

  static NotificationReadAccess? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<NotificationReadAccess>();

  @override
  State<NotificationReadScope> createState() => _NotificationReadScopeState();
}

class _NotificationReadScopeState extends State<NotificationReadScope>
    with WidgetsBindingObserver {
  late final NotificationReadCubit _global;
  late final StreamSubscription<SessionState> _session;
  bool _foreground = true;
  bool get _allowed =>
      _foreground &&
      !widget.sessions.state.busy &&
      widget.sessions.state.failure == null &&
      widget.sessions.state.identity != null;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    _global = NotificationReadCubit(
      widget.repository,
      widget.sessions.repository,
      allowed: () => _allowed,
      refreshCycle: widget.refreshCycle,
    );
    _session = widget.sessions.stream.listen((_) => _update());
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _update();
    });
  }

  void _update() {
    if (_allowed) {
      _global.start();
    } else {
      _global.stop(clear: widget.sessions.state.identity == null);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _update();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(_session.cancel());
    unawaited(_global.close());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => NotificationReadAccess(
    global: _global,
    sessions: widget.sessions,
    allowed: () => _allowed,
    openInbox: widget.openInbox,
    child: widget.child,
  );
}

class NotificationReadAccess extends InheritedWidget {
  const NotificationReadAccess({
    required this.global,
    required this.sessions,
    required this.allowed,
    required this.openInbox,
    required super.child,
    super.key,
  });
  final NotificationReadCubit global;
  final SessionCubit sessions;
  final bool Function() allowed;
  final void Function(BuildContext) openInbox;

  NotificationReadCubit localReader() => NotificationReadCubit(
    global.repository,
    sessions.repository,
    allowed: allowed,
    summaryReader: global,
  );

  @override
  bool updateShouldNotify(NotificationReadAccess oldWidget) =>
      global != oldWidget.global || sessions != oldWidget.sessions;
}

class ReadCountBadge extends StatelessWidget {
  const ReadCountBadge({
    required this.count,
    required this.language,
    this.compact = false,
    super.key,
  });
  final int count;
  final Language language;
  final bool compact;
  @override
  Widget build(BuildContext context) {
    if (count <= 0) return const SizedBox.shrink();
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      label: '${unreadLabel(language)}: $count',
      excludeSemantics: true,
      child: Container(
        constraints: BoxConstraints(minWidth: 24, minHeight: compact ? 18 : 24),
        alignment: compact ? Alignment.center : null,
        padding: EdgeInsets.symmetric(horizontal: 6, vertical: compact ? 0 : 2),
        decoration: BoxDecoration(
          color: colors.primary,
          borderRadius: BorderRadius.circular(20),
        ),
        child: Text(
          '$count',
          textAlign: TextAlign.center,
          style: HelpyDesign.caption.copyWith(
            color: colors.onPrimary,
            fontWeight: FontWeight.w500,
          ),
        ),
      ),
    );
  }
}

/// The Inbox filter uses exactly the same server-confirmed summary as the bell.
class InboxUnreadLabel extends StatelessWidget {
  const InboxUnreadLabel({required this.language, super.key});
  final Language language;

  @override
  Widget build(BuildContext context) {
    final access = NotificationReadScope.maybeOf(context);
    if (access == null) return Text(unreadLabel(language));
    return BlocSelector<NotificationReadCubit, NotificationReadState, int>(
      bloc: access.global,
      selector: (state) => state.snapshot?.unreadCount ?? 0,
      builder: (_, count) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(child: Text(unreadLabel(language))),
          if (count > 0) ...[
            const SizedBox(width: 6),
            ReadCountBadge(
              key: const ValueKey('inbox-global-unread-count'),
              count: count,
              language: language,
            ),
          ],
        ],
      ),
    );
  }
}

class ChatUnreadBadge extends StatelessWidget {
  const ChatUnreadBadge({
    required this.chatId,
    required this.language,
    super.key,
  });
  final String chatId;
  final Language language;
  @override
  Widget build(BuildContext context) {
    final access = NotificationReadScope.maybeOf(context);
    if (access == null) return const SizedBox.shrink();
    return BlocSelector<NotificationReadCubit, NotificationReadState, int>(
      bloc: access.global,
      selector: (state) => state.snapshot?.dialogs[chatId]?.count ?? 0,
      builder: (_, count) => ReadCountBadge(count: count, language: language),
    );
  }
}

class NotificationBell extends StatelessWidget {
  const NotificationBell({
    required this.label,
    required this.language,
    super.key,
  });
  final String label;
  final Language language;
  @override
  Widget build(BuildContext context) {
    final access = NotificationReadScope.maybeOf(context);
    if (access == null) return const SizedBox.shrink();
    return BlocBuilder<SessionCubit, SessionState>(
      bloc: access.sessions,
      builder: (context, session) {
        if (session.identity == null ||
            session.busy ||
            session.failure != null) {
          return const SizedBox.shrink();
        }
        return BlocSelector<NotificationReadCubit, NotificationReadState, int>(
          bloc: access.global,
          selector: (state) => state.snapshot?.unreadCount ?? 0,
          builder: (context, count) => IconButton(
            key: const ValueKey('global-notifications'),
            tooltip: count > 0
                ? '$label · ${unreadLabel(language)}: $count'
                : label,
            onPressed: () => access.openInbox(context),
            icon: Stack(
              clipBehavior: Clip.none,
              alignment: Alignment.center,
              children: [
                const Icon(Icons.notifications_none),
                if (count > 0)
                  Positioned(
                    right: -12,
                    top: -15,
                    child: ReadCountBadge(
                      count: count,
                      language: language,
                      compact: true,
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
