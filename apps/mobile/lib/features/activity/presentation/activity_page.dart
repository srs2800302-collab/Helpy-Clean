import 'dart:async';

import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/anchored_scroll_controller.dart';
import '../../../core/data_refresh.dart';
import '../../../core/compact_time.dart';
import '../../../core/record_pagination.dart';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter/rendering.dart' show RenderAbstractViewport, RenderBox;
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../domain/activity_repository.dart';
import '../domain/inbox_group.dart';
import 'inbox_read_projection.dart';
import '../../notifications/domain/notification_read_repository.dart';
import '../../notifications/presentation/notification_read_cubit.dart';
import '../../notifications/presentation/notification_read_scope.dart';
import 'activity_cubit.dart';
import 'financial_record_card.dart';
import '../../../core/route_polling.dart';
import '../../../core/session/domain/session_repository.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';

// Format the server's whole-THB decimal string without numeric conversion.
String _formatDebtAmount(String amount, Language language) => amount.replaceAll(
  RegExp(r'\B(?=(?:[0-9]{3})+$)'),
  language == Language.ru ? '\u00a0' : ',',
);

class ActivityPage extends StatefulWidget {
  const ActivityPage({
    required this.catalog,
    required this.cubit,
    this.openResource,
    this.section = ActivitySection.inbox,
    super.key,
  });
  final FoundationCatalog catalog;
  final ActivityCubit cubit;
  final void Function(String kind, String id)? openResource;
  final ActivitySection section;
  @override
  State<ActivityPage> createState() => _ActivityPageState();
}

class _ActivityPageState extends State<ActivityPage>
    with WidgetsBindingObserver, RoutePolling<ActivityPage> {
  NotificationReadCubit? _reader;
  bool _workspaceBound = false,
      _workspaceDraftLoaded = false,
      _configured = false;
  WorkView? _restoredView;
  WorkspaceBinding? _workspace;
  late final _workspaceScroll = WorkspaceScroll(_scroll);
  @override
  void startRoutePolling() {
    if (!_configured || !routePollingForeground) return;
    widget.cubit.start();
    _reader?.start();
  }

  @override
  void stopRoutePolling() {
    widget.cubit.stop();
    _reader?.stop();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final access = NotificationReadScope.maybeOf(context);
    final binding = WorkspaceAccess.of(context);
    if (!_workspaceBound && binding != null && binding.cubit.ready) {
      _workspaceBound = true;
      _workspace = binding;
      _restoredView = binding.view;
    }
    if (widget.section == ActivitySection.inbox &&
        _reader == null &&
        access != null) {
      _reader = access.localReader();
    }
    if (!_configured && (binding == null || _workspaceBound)) {
      _configured = true;
      final saved = _restoredView;
      widget.cubit.restoreWindow(
        saved?.pages ?? 1,
        unreadOnly: saved?.unreadOnly ?? false,
      );
      if (saved?.unreadOnly == true) _reader?.filter(true);
      _selectInbox(widget.cubit.state.snapshot);
      if (ModalRoute.of(context)?.isCurrent != false) startRoutePolling();
    }
  }

  void _selectInbox(ActivitySnapshot? view) {
    if (_reader == null) return;
    final rows = view?.inbox ?? const <InboxEntry>[];
    _reader!.select(
      ReadRequest(
        eventIds: rows
            .where(
              (row) =>
                  row.type != 'chat_message' && row.type != 'inbox_message',
            )
            .map((row) => row.id),
        inboxIds: rows
            .where((row) => row.type == 'inbox_message')
            .map((row) => row.id),
      ),
    );
  }

  List<InboxGroup> _visibleGroups(
    ActivitySnapshot? view,
    NotificationReadState read,
  ) => groupInbox(view?.inbox ?? const [])
      .where(
        (group) =>
            !read.unreadOnly || (unreadForGroup(group, read.snapshot) ?? 0) > 0,
      )
      .toList(growable: false);

  void _filter(bool unreadOnly) {
    _reader?.filter(unreadOnly);
    _workspace?.update(
      (v) => v.copy(
        unreadOnly: unreadOnly,
        clearAnchor: true,
        scroll: 0,
        pages: 1,
      ),
    );
    unawaited(widget.cubit.filterInbox(unreadOnly));
    if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.minScrollExtent);
  }

  final _scroll = AnchoredScrollController();
  final _amount = TextEditingController();
  final _rowKeys = <String, GlobalKey<State<StatefulWidget>>>{};
  List<String> _renderedRows = const [];

  Widget anchoredRow(String id, Widget child) => KeyedSubtree(
    key: _rowKeys.putIfAbsent(
      id,
      () => GlobalKey<State<StatefulWidget>>(debugLabel: id),
    ),
    child: child,
  );

  List<String> rowIds(ActivitySnapshot? view) => switch (widget.section) {
    ActivitySection.finance => [
      for (final row in view?.financial ?? <FinancialEntry>[])
        'finance:${row.id}',
    ],
    ActivitySection.inbox => [
      for (final group in _visibleGroups(
        view,
        _reader?.state ?? const NotificationReadState(),
      ))
        group.key,
    ],
    ActivitySection.preferences => <String>[],
  };

  WorkAnchor? _workAnchor() {
    if (!_scroll.hasClients || !_scroll.position.hasContentDimensions) {
      return null;
    }
    final pixels = _scroll.offset;
    for (final id in _renderedRows) {
      final render = _rowKeys[id]?.currentContext?.findRenderObject();
      if (render is! RenderBox || !render.attached || !render.hasSize) continue;
      final offset = RenderAbstractViewport.of(render)
          .getOffsetToReveal(render, 0)
          .offset;
      if (offset + render.size.height > pixels &&
          offset < pixels + _scroll.position.viewportDimension) {
        return WorkAnchor(widget.section.name, id, pixels - offset);
      }
    }
    return null;
  }

  WorkScrollTarget? _resolveWorkAnchor(WorkView view) {
    final anchor = view.anchor;
    if (anchor == null ||
        anchor.resourceId != widget.section.name ||
        !_scroll.hasClients) {
      return null;
    }
    final index = _renderedRows.indexOf(anchor.itemId);
    if (index < 0) return null;
    final render = _rowKeys[anchor.itemId]?.currentContext?.findRenderObject();
    if (render is RenderBox && render.attached && render.hasSize) {
      return (
        offset:
            RenderAbstractViewport.of(render)
                .getOffsetToReveal(render, 0)
                .offset +
            anchor.offset,
        exact: true,
      );
    }
    // If the row moved outside the lazy viewport, seek toward its current
    // index, then resolve against the materialized row's exact geometry.
    final position = _scroll.position;
    final visible = _workAnchor();
    final currentIndex = visible == null
        ? -1
        : _renderedRows.indexOf(visible.itemId);
    final estimate = currentIndex < 0
        ? position.maxScrollExtent * index / _renderedRows.length
        : position.pixels +
              (index - currentIndex) *
                  (position.maxScrollExtent + position.viewportDimension) /
                  _renderedRows.length;
    return (offset: estimate, exact: false);
  }

  // Capture the visible data row, not just a pixel offset, before polling
  // replaces a list. A second layout pass handles rows moved outside cache.
  void preserveVisibleRow(ActivityState state) {
    final view = state.snapshot;
    final next = rowIds(view);
    if (_renderedRows.isEmpty || !_scroll.hasClients) return;
    if (_renderedRows.length == next.length &&
        _renderedRows.asMap().entries.every(
          (entry) => next[entry.key] == entry.value,
        )) {
      return;
    }
    final position = _scroll.position;
    if (!position.hasContentDimensions ||
        position.pixels <= 0 ||
        position.pixels >= position.maxScrollExtent - 0.5 ||
        position.isScrollingNotifier.value) {
      return;
    }
    final pixels = position.pixels, extent = position.maxScrollExtent;
    String? anchor;
    double? relative;
    double? reveal(String id) {
      final render = _rowKeys[id]?.currentContext?.findRenderObject();
      if (render is! RenderBox || !render.attached || !render.hasSize) {
        return null;
      }
      return RenderAbstractViewport.of(render)
          .getOffsetToReveal(render, 0)
          .offset;
    }

    for (final id in _renderedRows) {
      if (!next.contains(id)) continue;
      final offset = reveal(id);
      final render = _rowKeys[id]?.currentContext?.findRenderObject();
      if (offset != null &&
          render is RenderBox &&
          offset + render.size.height > pixels) {
        anchor = id;
        relative = offset - pixels;
        break;
      }
    }
    if (anchor == null || relative == null) return;
    final selected = anchor, delta = relative;
    final prepend =
        next.length > _renderedRows.length &&
        _renderedRows.asMap().entries.every(
          (entry) =>
              entry.value ==
              next[entry.key + next.length - _renderedRows.length],
        );
    void restore({bool secondPass = false}) {
      if (!mounted ||
          !_scroll.hasClients ||
          !_renderedRows.contains(selected) ||
          _scroll.position.isScrollingNotifier.value) {
        return;
      }
      final current = _scroll.position;
      if (!secondPass && (current.pixels - pixels).abs() > 0.5) return;
      final offset = reveal(selected);
      if (offset == null && !prepend) return;
      final target = offset == null
          ? pixels + current.maxScrollExtent - extent
          : offset - delta;
      final clamped = target
          .clamp(current.minScrollExtent, current.maxScrollExtent)
          .toDouble();
      if ((current.pixels - clamped).abs() > 0.5) current.jumpTo(clamped);
      if (offset == null && !secondPass) {
        WidgetsBinding.instance.addPostFrameCallback(
          (_) => restore(secondPass: true),
        );
      }
    }

    WidgetsBinding.instance.addPostFrameCallback((_) => restore());
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.cubit.section = widget.section;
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
    _amount.dispose();
    final reader = _reader;
    if (reader != null) unawaited(reader.close());
    _reader = null;
    widget.cubit.close();
    super.dispose();
  }

  void _restoreDraft(ActivityState state) {
    final saved = _restoredView, snapshot = state.snapshot;
    if (_workspaceDraftLoaded ||
        !_workspaceBound ||
        snapshot == null ||
        state.busy ||
        state.failure != null) {
      return;
    }
    if (snapshot.pendingOperation != null) return;
    _workspaceDraftLoaded = true;
    if (saved == null) return;
    // Restoring an edit never invokes the payment or preference command.
    if (widget.section == ActivitySection.finance &&
        snapshot.activeRepaymentId == null &&
        BigInt.tryParse(snapshot.debt?.amount ?? '0') != null &&
        (BigInt.tryParse(snapshot.debt?.amount ?? '0') ?? BigInt.zero) >
            BigInt.zero) {
      widget.cubit.amount(saved.amount);
    } else if (widget.section == ActivitySection.preferences &&
        saved.preferences != null) {
      final preferences = saved.preferences!;
      widget.cubit.preferences(
        events: preferences.events.intersection(snapshot.eventTypes.toSet()),
        channels: preferences.channels.intersection(
          snapshot.availableChannels.toSet(),
        ),
        sound: preferences.sound,
      );
    }
  }

  void _checkpointDraft(ActivityState state) {
    if (!_workspaceDraftLoaded || state.snapshot == null) return;
    final view = state.snapshot!;
    _workspace?.update(
      (v) => v.copy(pages: widget.cubit.loadedPages.clamp(1, 128).toInt()),
    );
    if (widget.section == ActivitySection.finance) {
      _workspace?.update(
        (v) => v.copy(
          amount: view.activeRepaymentId == null ? state.repaymentAmount : '',
        ),
      );
    } else if (widget.section == ActivitySection.preferences) {
      _workspace?.update(
        (v) => state.dirty
            ? v.copy(
                preferences: WorkPreferences(
                  state.events,
                  state.channels,
                  state.sound,
                ),
              )
            : v.copy(clearPreferences: true),
      );
    }
  }

  UiKey label(String value) => switch (value) {
    'ready' => UiKey.readyForExecution,
    'needsResolution' || 'unknown' => UiKey.providerUnknown,
    'settled' || 'success' => UiKey.providerSuccess,
    'pending' => UiKey.providerPending,
    'failed' => UiKey.providerFailed,
    'agreed' => UiKey.repaymentAgreed,
    'received' => UiKey.repaymentReceived,
    'requested' => UiKey.requestPending,
    'closed' => UiKey.closedChat,
    'payout' => UiKey.payout,
    'refund' => UiKey.refund,
    'compensation' => UiKey.compensation,
    'repayment' => UiKey.repayment,
    _ => UiKey.systemEvent,
  };
  @override
  Widget build(BuildContext context) {
    final language = context.watch<LanguageCubit>().state.language;
    final reader = _reader;
    if (reader == null) {
      return _buildActivity(context, language, const NotificationReadState());
    }
    return BlocConsumer<NotificationReadCubit, NotificationReadState>(
      bloc: reader,
      listener: (_, state) => preserveVisibleRow(widget.cubit.state),
      builder: (context, state) => _buildActivity(context, language, state),
    );
  }

  Widget _buildActivity(
    BuildContext context,
    Language language,
    NotificationReadState read,
  ) {
    String t(UiKey key) => widget.catalog.ui(language, key);
    String eventLabel(String type) => t(
      UiKey.values.firstWhere(
        (key) => key.name == 'event_$type',
        orElse: () => UiKey.systemEvent,
      ),
    );
    return BlocConsumer<ActivityCubit, ActivityState>(
      bloc: widget.cubit,
      listener: (context, state) {
        preserveVisibleRow(state);
        _restoreDraft(state);
        _checkpointDraft(widget.cubit.state);
        if (widget.section == ActivitySection.inbox) {
          _selectInbox(state.snapshot);
        }
        if (_amount.text != state.repaymentAmount) {
          final cleared =
              _amount.text.isNotEmpty && state.repaymentAmount.isEmpty;
          _amount.text = state.repaymentAmount;
          if (cleared && state.failure == null) {
            FocusScope.of(context).unfocus();
          }
        }
        if (state.failure == ActivityFailure.denied) {
          _workspace?.revoke();
          _amount.clear();
          final route = ModalRoute.of(context);
          if (route != null) {
            Navigator.of(context).popUntil((candidate) => candidate == route);
          }
        }
      },
      builder: (context, state) {
        final view = state.snapshot,
            enabled = !state.busy && view?.pendingOperation == null;
        _workspaceScroll.bind(
          context,
          ready: view != null && !state.busy && state.failure == null,
          anchor: _workAnchor,
          resolve: _resolveWorkAnchor,
        );
        if (_workspaceBound &&
            !_workspaceDraftLoaded &&
            view != null &&
            !state.busy &&
            state.failure == null) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) _restoreDraft(widget.cubit.state);
          });
        }
        final inboxGroups = _visibleGroups(view, read);
        _renderedRows = rowIds(view);
        final currentRows = _renderedRows.toSet();
        _rowKeys.removeWhere((id, _) => !currentRows.contains(id));
        return HelpyScaffold(
          appBar: HelpyAppBar(
            inboxCatalog: widget.section == ActivitySection.inbox
                ? null
                : widget.catalog,
            title: t(switch (widget.section) {
              ActivitySection.finance => UiKey.finance,
              ActivitySection.inbox => UiKey.notificationsTitle,
              ActivitySection.preferences => UiKey.notificationPreferences,
            }),
            actions: [LanguageMenu(catalog: widget.catalog)],
          ),
          body: SafeArea(
            child: DataRefresh(
              onRefresh: widget.cubit.load,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                controller: _scroll,
                key: PageStorageKey('activity-scroll-${widget.section.name}'),
                padding: const EdgeInsets.all(HelpyDesign.screenPadding),
                children: [
                  DataProgress(loading: state.busy),
                  if (state.failure != null)
                    Text(
                      t(
                        state.failure == ActivityFailure.denied
                            ? UiKey.accessDenied
                            : state.failure == ActivityFailure.uncertain
                            ? UiKey.mutationUncertain
                            : state.failure == ActivityFailure.invalid
                            ? UiKey.invalidInput
                            : state.failure == ActivityFailure.conflict
                            ? UiKey.invalidInput
                            : UiKey.loadFailed,
                      ),
                    ),
                  if (view?.pendingOperation != null) ...[
                    Text(t(UiKey.mutationUncertain)),
                    FilledButton(
                      key: const ValueKey('retry-activity'),
                      onPressed: state.busy ? null : widget.cubit.retry,
                      child: Text(t(UiKey.retry)),
                    ),
                  ],
                  if (widget.section == ActivitySection.finance) ...[
                    if (view?.debt case final debt?
                        when widget.cubit.sessions.current?.role ==
                            UserRole.master) ...[
                      Text(
                        '${t(UiKey.mobileDebtThreshold)}: '
                        '${_formatDebtAmount(debt.threshold, language)} THB',
                      ),
                      Text(
                        '${t(UiKey.mobileOutstandingDebt)}: '
                        '${_formatDebtAmount(debt.amount, language)} THB',
                      ),
                      Text(
                        t(
                          debt.cashAvailable
                              ? UiKey.cashAvailable
                              : UiKey.noncashOnly,
                        ),
                      ),
                      const SizedBox(height: HelpyDesign.gap),
                      if (view?.activeRepaymentId == null &&
                          BigInt.parse(debt.amount) > BigInt.zero) ...[
                        TextField(
                          key: const ValueKey('repayment-amount'),
                          controller: _amount,
                          enabled: enabled,
                          keyboardType: TextInputType.number,
                          onChanged: widget.cubit.amount,
                          decoration: InputDecoration(
                            labelText: t(UiKey.repaymentAmount),
                            errorText:
                                state.repaymentAmount.isNotEmpty &&
                                    !widget.cubit.validAmount(
                                      state.repaymentAmount,
                                    )
                                ? t(UiKey.invalidInput)
                                : null,
                          ),
                        ),
                        const SizedBox(height: HelpyDesign.gap),
                        FilledButton(
                          key: const ValueKey('request-repayment'),
                          onPressed:
                              !enabled ||
                                  !widget.cubit.validAmount(
                                    state.repaymentAmount,
                                  )
                              ? null
                              : () async {
                                  final amount = _amount.text,
                                      epoch = widget.cubit.sessions.epoch;
                                  final confirmed = await showDialog<bool>(
                                    context: context,
                                    builder: (context) => AlertDialog(
                                      title: Text(t(UiKey.requestRepayment)),
                                      content: Text('$amount THB'),
                                      actions: [
                                        TextButton(
                                          onPressed: () =>
                                              Navigator.pop(context, false),
                                          child: Text(t(UiKey.cancel)),
                                        ),
                                        FilledButton(
                                          onPressed: () =>
                                              Navigator.pop(context, true),
                                          child: Text(
                                            t(UiKey.requestRepayment),
                                          ),
                                        ),
                                      ],
                                    ),
                                  );
                                  if (confirmed == true &&
                                      mounted &&
                                      epoch == widget.cubit.sessions.epoch &&
                                      widget.cubit.sessions.current != null) {
                                    await widget.cubit.requestRepayment(amount);
                                  }
                                },
                          child: Text(t(UiKey.requestRepayment)),
                        ),
                        const SizedBox(height: HelpyDesign.gap),
                      ],
                    ],
                    for (final record in view?.financial ?? <FinancialEntry>[])
                      anchoredRow(
                        'finance:${record.id}',
                        FinancialRecordCard(
                          record: record,
                          catalog: widget.catalog,
                          language: language,
                          openChat: widget.openResource == null
                              ? null
                              : (id) => widget.openResource!('support', id),
                        ),
                      ),
                    if (view != null && view.financial.isNotEmpty)
                      RecordPagination(
                        catalog: widget.catalog,
                        language: language,
                        count: view.financial.length,
                        more: view.financialCursor != null && !state.busy
                            ? () => widget.cubit.load(moreFinance: true)
                            : null,
                      ),
                    if (view != null &&
                        view.financial.isEmpty &&
                        state.failure == null)
                      Text(t(UiKey.noOperations)),
                  ],
                  if (widget.section == ActivitySection.inbox) ...[
                    if (_reader != null) ...[
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        children: [
                          ChoiceChip(
                            key: const ValueKey('inbox-all'),
                            label: Text(t(UiKey.all)),
                            selected: !read.unreadOnly,
                            onSelected: (_) => _filter(false),
                          ),
                          ChoiceChip(
                            key: const ValueKey('inbox-unread'),
                            label: InboxUnreadLabel(language: language),
                            selected: read.unreadOnly,
                            onSelected: (_) => _filter(true),
                          ),
                        ],
                      ),
                      if (read.failure != null)
                        Row(
                          children: [
                            Expanded(child: Text(t(UiKey.loadFailed))),
                            TextButton(
                              onPressed: () => _reader?.refresh(),
                              child: Text(t(UiKey.retry)),
                            ),
                          ],
                        ),
                      DataProgress(
                        loading: read.snapshot == null && read.failure == null,
                      ),
                      if (read.unreadOnly &&
                          read.snapshot != null &&
                          view != null &&
                          inboxGroups.isEmpty &&
                          view.inbox.isNotEmpty)
                        Text(switch (language) {
                          Language.ru => 'Нет непрочитанных уведомлений',
                          Language.en => 'No unread notifications',
                          Language.th => 'ไม่มีการแจ้งเตือนที่ยังไม่ได้อ่าน',
                        }),
                    ],
                    if (view != null &&
                        view.inbox.isEmpty &&
                        state.failure == null)
                      Text(t(UiKey.noMessages)),
                    for (final group in inboxGroups)
                      anchoredRow(
                        group.key,
                        _InboxCard(
                          group: group,
                          catalog: widget.catalog,
                          language: language,
                          openResource: widget.openResource,
                          serverRead: _reader != null,
                          unreadCount: unreadForGroup(group, read.snapshot),
                          acknowledge:
                              _reader != null &&
                                  group.latest.type != 'chat_message' &&
                                  unreadForGroup(group, read.snapshot) == 1 &&
                                  read.failure == null
                              ? () => unawaited(
                                  _reader!.acknowledgeInbox(
                                    group.latest.id,
                                    direct:
                                        group.latest.type == 'inbox_message',
                                  ),
                                )
                              : null,
                        ),
                      ),
                    if (view != null && view.inbox.isNotEmpty)
                      RecordPagination(
                        catalog: widget.catalog,
                        language: language,
                        count: inboxGroups.length,
                        more: view.inboxCursor != null && !state.busy
                            ? () => widget.cubit.load(moreInbox: true)
                            : null,
                      ),
                  ],
                  if (view != null &&
                      widget.section == ActivitySection.preferences)
                    Column(
                      key: const PageStorageKey('notification-preferences'),
                      children: [
                        if (view.availableChannels.isEmpty)
                          Text(t(UiKey.noChannel)),
                        for (final channel in view.availableChannels)
                          CheckboxListTile(
                            title: Text(widget.catalog.code(language, channel)),
                            value: state.channels.contains(channel),
                            onChanged: !enabled
                                ? null
                                : (value) {
                                    final channels = Set.of(state.channels);
                                    value == true
                                        ? channels.add(channel)
                                        : channels.remove(channel);
                                    widget.cubit.preferences(
                                      channels: channels,
                                    );
                                  },
                          ),
                        for (final event in view.eventTypes)
                          CheckboxListTile(
                            title: Text(eventLabel(event)),
                            value: state.events.contains(event),
                            onChanged: !enabled
                                ? null
                                : (value) {
                                    final events = Set.of(state.events);
                                    value == true
                                        ? events.add(event)
                                        : events.remove(event);
                                    widget.cubit.preferences(events: events);
                                  },
                          ),
                        SwitchListTile(
                          title: Text(t(UiKey.notificationSound)),
                          value: state.sound,
                          onChanged: !enabled
                              ? null
                              : (value) =>
                                    widget.cubit.preferences(sound: value),
                        ),
                      ],
                    ),
                ],
              ),
            ),
          ),
          bottomNavigationBar: widget.section != ActivitySection.preferences
              ? null
              : SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: FilledButton(
                      key: const ValueKey('save-notifications'),
                      onPressed: enabled && state.dirty
                          ? () async {
                              await widget.cubit.savePreferences();
                              if (context.mounted &&
                                  widget.cubit.state.failure == null &&
                                  !widget.cubit.state.dirty) {
                                FocusScope.of(context).unfocus();
                              }
                            }
                          : null,
                      child: Text(t(UiKey.saveChanges)),
                    ),
                  ),
                ),
        );
      },
    );
  }
}

/// Renders one independent business event or a group of loaded chat events.
/// Only the confirmed server projection may supply an unread count.
class _InboxCard extends StatelessWidget {
  const _InboxCard({
    required this.group,
    required this.catalog,
    required this.language,
    required this.openResource,
    this.serverRead = false,
    this.unreadCount,
    this.acknowledge,
  });

  final bool serverRead;
  final int? unreadCount;
  final VoidCallback? acknowledge;
  final InboxGroup group;
  final FoundationCatalog catalog;
  final Language language;
  final void Function(String kind, String id)? openResource;

  String t(UiKey key) => catalog.ui(language, key);

  String eventLabel(String type) => t(
    UiKey.values.firstWhere(
      (key) => key.name == 'event_$type',
      orElse: () => UiKey.systemEvent,
    ),
  );

  @override
  Widget build(BuildContext context) {
    final event = group.latest;
    final colors = Theme.of(context).colorScheme;
    final service = event.jobLabels[language.name];
    final name = event.counterpartName;
    final support =
        event.resourceKind == 'support' && event.type == 'chat_message';
    final target = group.target;
    final canOpen = target != null && openResource != null;
    final count = group.entries.length;
    final countKey = count % 10 == 1 && count % 100 != 11
        ? UiKey.shownRecord
        : count % 10 >= 2 &&
              count % 10 <= 4 &&
              !(count % 100 >= 12 && count % 100 <= 14)
        ? UiKey.shownFewRecords
        : UiKey.shownRecords;
    final details = <String>[
      if (event.original != null) event.original!,
      if (support) eventLabel(event.type),
      if (service != null && service.trim().isNotEmpty)
        service
      else if (!support && event.resourceKind != null)
        catalog.code(language, event.resourceKind!),
      if (event.counterpartRole != null)
        [
          catalog.code(language, event.counterpartRole!),
          if (name != null &&
              name.trim().isNotEmpty &&
              name != event.counterpartId)
            name,
        ].join(' · '),
      if (!serverRead && count > 1) t(countKey).replaceAll('{count}', '$count'),
      compactTime(event.at),
    ];
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      elevation: 0,
      clipBehavior: Clip.antiAlias,
      color: serverRead && (unreadCount ?? 0) > 0
          ? HelpyDesign.unread
          : HelpyDesign.panel,
      shape: HelpyDesign.cardShape,
      child: ListTile(
        key: ValueKey('inbox-${group.key}'),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        leading: Icon(switch (event.type) {
          'chat_message' when support => Icons.support_agent,
          'chat_message' || 'inbox_message' => Icons.message_outlined,
          'support_opened' || 'contact_requested' => Icons.support_agent,
          'payment_status' ||
          'payment_requested' ||
          'payout_requested' ||
          'debt_repayment_requested' ||
          'debt_repayment_agreed' ||
          'debt_repayment_received' ||
          'debt_repayment_closed' => Icons.payments_outlined,
          'negotiation_reminder' ||
          'cancellation_reminder' ||
          'inactivity_reminder' ||
          'inactivity_threshold_reached' => Icons.schedule,
          _ =>
            event.resourceKind == 'job'
                ? Icons.assignment_outlined
                : Icons.notifications_outlined,
        }, color: colors.primary),
        title: Text(
          support ? t(UiKey.supportTeam) : eventLabel(event.type),
          style: HelpyDesign.section,
        ),
        subtitle: Text(details.join('\n')),
        trailing: (unreadCount ?? 0) > 0 || canOpen
            ? Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if ((unreadCount ?? 0) > 0)
                    ReadCountBadge(count: unreadCount!, language: language),
                  if (canOpen) const Icon(Icons.chevron_right),
                ],
              )
            : null,
        onTap: acknowledge != null || canOpen
            ? () {
                acknowledge?.call();
                if (target != null && openResource != null) {
                  openResource!(target.$1, target.$2);
                }
              }
            : null,
      ),
    );
  }
}
