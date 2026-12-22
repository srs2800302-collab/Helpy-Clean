import 'dart:async';

import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/anchored_scroll_controller.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../../../core/data_refresh.dart';
import '../../../core/compact_time.dart';
import '../../../core/photo_thumbnail.dart';
import '../../../core/photo_tile_grid.dart';
import '../../../core/photo_viewer_dialog.dart';
import '../../notifications/presentation/notification_read_scope.dart';
import '../../notifications/presentation/read_aware_history.dart';
import '../../../core/session/domain/session_repository.dart';

import 'package:flutter_bloc/flutter_bloc.dart';

import 'dart:typed_data';

import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../domain/conversation_repository.dart';
import 'conversation_cubit.dart';
import 'support_cubit.dart';
import '../../../core/deadline_label.dart';
import 'negotiation_status.dart';
import '../../../core/route_polling.dart';

class ConversationPage extends StatefulWidget {
  const ConversationPage({
    required this.catalog,
    required this.cubit,
    this.supportCubit,
    this.direct = false,
    this.initialChatId,
    super.key,
  });
  final FoundationCatalog catalog;
  final ConversationCubit cubit;
  final SupportCubit Function()? supportCubit;
  final bool direct;
  final String? initialChatId;
  @override
  State<ConversationPage> createState() => _ConversationPageState();
}

class _ConversationPageState extends State<ConversationPage>
    with WidgetsBindingObserver, RoutePolling<ConversationPage> {
  @override
  void startRoutePolling() {
    if (!_openingInitial && routePollingForeground) {
      widget.cubit.startPolling();
    }
  }

  @override
  void stopRoutePolling() => widget.cubit.stopPolling();
  final _dialogsScroll = AnchoredScrollController(),
      _historyScroll = AnchoredScrollController(pinEmpty: true);
  late final _workspaceScroll = WorkspaceScroll(_dialogsScroll);
  bool _workspaceBound = false,
      _openingInitial = false,
      _restoringDialog = false;
  final _text = TextEditingController();
  final _focus = FocusNode();
  final _originals = <String>{};
  bool _sending = false;
  String? _expandedBasisFor;
  static const _messagePadding = 12.0;
  static const _messageStyle = TextStyle(fontSize: 16, height: 1.4);
  int _completionRevision = 0;
  int _historyEndRequest = 0;

  bool get _readAware =>
      context.getInheritedWidgetOfExactType<NotificationReadAccess>() != null;

  // Explicit composer focus/confirmed send only. Authorized history owns
  // positioning, including the lazy-list seek to its real end.
  void showEnd() {
    if (!mounted) return;
    if (_readAware) {
      setState(() => _historyEndRequest++);
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _historyScroll.hasClients) {
        _historyScroll.pinEnabled = true;
        _historyScroll.jumpTo(_historyScroll.position.maxScrollExtent);
      }
    });
  }

  final _privatePhotos = <Uint8List>{};
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.cubit.language(context.read<LanguageCubit>().state.language.name);
    if (widget.initialChatId case final id?) {
      _openingInitial = true;
      unawaited(
        widget.cubit.open(id).then((_) {
          _openingInitial = false;
          if (mounted && ModalRoute.of(context)?.isCurrent == true) {
            startRoutePolling();
          }
        }),
      );
    } else {
      startRoutePolling();
    }
    _focus.addListener(() {
      if (_focus.hasFocus) showEnd();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final binding = WorkspaceAccess.of(context);
    if (_workspaceBound || binding == null || !binding.cubit.ready) return;
    _workspaceBound = true;
    final id = binding.view.dialog;
    if (!widget.direct && id != null && widget.cubit.selectedId == null) {
      _restoringDialog = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _restoringDialog = false;
        if (mounted && widget.cubit.sessions.current != null) {
          unawaited(widget.cubit.open(id));
        }
      });
    }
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
    _dialogsScroll.dispose();
    _historyScroll.dispose();
    WidgetsBinding.instance.removeObserver(this);
    for (final bytes in {
      ..._privatePhotos,
      ...widget.cubit.state.photos.values,
    }) {
      MemoryImage(bytes).evict();
    }
    _privatePhotos.clear();
    _text.dispose();
    _focus.dispose();
    widget.cubit.close();
    super.dispose();
  }

  double _supportReasonMaxHeight(
    BuildContext context, {
    required bool hasPhotos,
  }) {
    final size = MediaQuery.sizeOf(context);
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    final expanded =
        hasPhotos &&
        keyboard == 0 &&
        size.height >= 650 &&
        size.height > size.width;
    // Reserve room for the conversation and composer on smaller viewports.
    return ((size.height - keyboard) * (expanded ? 0.4 : 0.25)).clamp(
      60.0,
      expanded ? 300.0 : 180.0,
    );
  }

  Future<void> confirm(
    ConversationAction action,
    String title,
    String warning,
    String confirm,
  ) async {
    final accepted = await showDialog<bool>(
      context: context,
      builder: (context) {
        final closingSupport = action == ConversationAction.closeSupport;
        final cancelLabel = widget.catalog.ui(
          context.read<LanguageCubit>().state.language,
          UiKey.cancel,
        );
        final cancelButton = TextButton(
          style: closingSupport
              ? TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 10,
                  ),
                )
              : null,
          onPressed: () => Navigator.pop(context, false),
          child: Text(
            cancelLabel,
            textAlign: closingSupport ? TextAlign.center : null,
          ),
        );
        final confirmButton = FilledButton(
          style: closingSupport
              ? FilledButton.styleFrom(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 10,
                  ),
                )
              : null,
          onPressed: () => Navigator.pop(context, true),
          child: Text(
            confirm,
            textAlign: closingSupport ? TextAlign.center : null,
          ),
        );
        return AlertDialog(
          title: Text(
            title,
            textAlign: closingSupport ? TextAlign.center : null,
          ),
          content: Text(warning),
          actionsPadding: closingSupport
              ? const EdgeInsets.fromLTRB(12, 0, 12, 16)
              : null,
          actions: [
            if (closingSupport)
              Row(
                key: const ValueKey('close-support-actions'),
                children: [
                  Expanded(child: cancelButton),
                  const SizedBox(width: 8),
                  Expanded(child: confirmButton),
                ],
              )
            else ...[
              cancelButton,
              confirmButton,
            ],
          ],
        );
      },
    );
    if (accepted == true && mounted) {
      await widget.cubit.apply(action);
    }
  }

  Future<void> openPhoto(String id) async {
    widget.cubit.viewingPhoto = id;
    widget.cubit.loadPhoto(id);
    try {
      await showDialog<void>(
        context: context,
        useSafeArea: false,
        builder: (context) => BlocProvider.value(
          value: widget.cubit,
          child: BlocBuilder<ConversationCubit, ConversationState>(
            builder: (context, state) {
              final language = context.watch<LanguageCubit>().state.language;
              String t(UiKey key) => widget.catalog.ui(language, key);
              final bytes = state.photos[id];
              final conversation = state.conversation;
              final allowed =
                  conversation != null &&
                  !state.deniedPhotos.contains(id) &&
                  widget.cubit.linkedPhotos(conversation).contains(id);
              return PhotoViewerDialog(
                bytes: allowed ? bytes : null,
                loadFailedLabel: t(UiKey.loadFailed),
                removeLabel: t(UiKey.remove),
                onRemove:
                    state.conversation?.draftPhotoIds.contains(id) == true &&
                        !state.busy &&
                        !state.pending
                    ? () async {
                        await widget.cubit.discardPhoto();
                        if (context.mounted &&
                            ModalRoute.of(context)?.isCurrent == true &&
                            widget.cubit.state.conversation?.draftPhotoIds
                                    .contains(id) !=
                                true) {
                          Navigator.pop(context);
                        }
                      }
                    : null,
                unavailable: !allowed
                    ? Text(t(UiKey.accessDenied))
                    : state.photoFailures.contains(id)
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(t(UiKey.loadFailed)),
                          TextButton(
                            onPressed: () => widget.cubit.loadPhoto(id),
                            child: Text(t(UiKey.retry)),
                          ),
                        ],
                      )
                    : state.loadingPhotos.contains(id)
                    ? const CircularProgressIndicator()
                    : TextButton(
                        onPressed: () => widget.cubit.loadPhoto(id),
                        child: Text(t(UiKey.retry)),
                      ),
              );
            },
          ),
        ),
      );
    } finally {
      widget.cubit.viewingPhoto = null;
    }
    final bytes = widget.cubit.state.photos[id];
    if (bytes != null) await MemoryImage(bytes).evict();
  }

  @override
  Widget build(BuildContext context) => BlocProvider.value(
    value: widget.cubit,
    child: BlocListener<LanguageCubit, LanguageState>(
      listener: (_, state) => widget.cubit.language(state.language.name),
      child: BlocConsumer<ConversationCubit, ConversationState>(
        listener: (context, state) {
          final binding = WorkspaceAccess.of(context);
          if (state.failure == ConversationFailure.denied) {
            if (widget.direct) {
              binding?.revoke();
            } else {
              binding?.update(
                (v) => v.copy(clearDialog: true, clearAnchor: true),
              );
            }
          } else if (!widget.direct && _workspaceBound && !_restoringDialog) {
            final id = widget.cubit.selectedId;
            if (binding?.view.dialog != id) {
              binding?.update(
                (v) => v.copy(
                  dialog: id,
                  clearDialog: id == null,
                  clearAnchor: true,
                ),
              );
            }
          }
          if (!_readAware &&
              _historyScroll.pinEnabled &&
              _historyScroll.hasClients &&
              _historyScroll.position.extentAfter <= 1) {
            showEnd();
          }
          final current = state.photos.values.toSet();
          for (final bytes in _privatePhotos.difference(current)) {
            MemoryImage(bytes).evict();
          }
          _privatePhotos
            ..clear()
            ..addAll(current);
          if (_text.text != state.draft) {
            _text.value = TextEditingValue(
              text: state.draft,
              selection: TextSelection.collapsed(offset: state.draft.length),
            );
          }
          if (_sending &&
              !state.busy &&
              !state.pending &&
              state.failure == null &&
              state.draft.isEmpty) {
            _sending = false;
            _focus.unfocus();
            showEnd();
          }
          if (state.completionRevision != _completionRevision) {
            _completionRevision = state.completionRevision;
            if (state.completedAction == ConversationAction.send &&
                state.failure == null &&
                !state.pending) {
              _sending = false;
              _focus.unfocus();
              showEnd();
            }
            if (state.completedAction == ConversationAction.closeSupport &&
                state.failure == null &&
                !state.pending &&
                state.conversation?.dialog.mode == ConversationMode.closed) {
              Navigator.of(context).popUntil((route) => route.isFirst);
            }
          }
        },
        builder: (context, state) {
          if (state.conversation == null && widget.cubit.selectedId == null) {
            _workspaceScroll.bind(
              context,
              ready: !state.loading && state.failure == null,
            );
          }
          final locale = context.watch<LanguageCubit>().state.language;
          String t(UiKey key) => widget.catalog.ui(locale, key);
          String dateTime(int at) => compactTime(at);
          String counterpart(DialogSummary value) => [
            if (!value.support)
              t(
                widget.cubit.sessions.current?.role == UserRole.master
                    ? UiKey.customer
                    : UiKey.professional,
              ),
            if (value.counterpartName != null &&
                value.counterpartName!.trim().isNotEmpty &&
                value.counterpartName != value.counterpartId)
              value.counterpartName!,
          ].join(' · ');
          String sourceLanguage(String? value) {
            final known = parseLanguage(value);
            return known == null
                ? t(UiKey.unknownLanguage)
                : widget.catalog.code(locale, 'language_${known.name}');
          }

          String originalTextLabel(String? value) {
            final heading = t(UiKey.original);
            return parseLanguage(value) == null
                ? heading
                : '$heading · ${sourceLanguage(value)}';
          }

          Widget thumbnail(String id, {bool draft = false}) => PhotoThumbnail(
            key: ValueKey('view-photo-$id'),
            bytes: state.photos[id],
            failed: state.photoFailures.contains(id),
            loading: state.loadingPhotos.contains(id),
            label: t(UiKey.photoAttachments),
            retryLabel: t(UiKey.retry),
            load: () => widget.cubit.loadPhoto(id),
            open: () => openPhoto(id),
            remove: draft && !state.busy && !state.pending
                ? widget.cubit.discardPhoto
                : null,
          );

          final conversation = state.conversation,
              dialog = conversation?.dialog;
          final showJobPhotos =
              conversation != null &&
              !conversation.dialog.support &&
              !conversation.jobPhotosDenied &&
              conversation.jobPhotoIds.isNotEmpty;
          Widget withJobPhotos(Widget history) {
            if (conversation == null || conversation.dialog.support) {
              return history;
            }
            // Use the space remaining after the app bar, chat controls and
            // composer, rather than a fixed fraction of the full screen.
            return LayoutBuilder(
              builder: (context, constraints) => Column(
                children: [
                  if (showJobPhotos && state.jobPhotosExpanded)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: PhotoTileGrid(
                        key: ValueKey(
                          'job-scope-grid-${conversation.dialog.id}',
                        ),
                        itemCount: conversation.jobPhotoIds.length,
                        maxHeight: (constraints.maxHeight * 0.45)
                            .clamp(0.0, 300.0)
                            .toDouble(),
                        itemBuilder: (_, index) =>
                            thumbnail(conversation.jobPhotoIds[index]),
                      ),
                    ),
                  Expanded(child: history),
                ],
              ),
            );
          }

          // Derive from the full ordered history, never from lazy build order.
          final originalBlocks = <String>{};
          Language? previousIncomingLanguage;
          var originalShown = false;
          if (widget.cubit.sessions.current?.role == UserRole.master &&
              conversation != null) {
            for (final message in conversation.messages) {
              if (message.mine || message.original.isEmpty) continue;
              final source = parseLanguage(message.originalLanguage);
              if (source == null || source != previousIncomingLanguage) {
                originalShown = false;
              }
              previousIncomingLanguage = source;
              final translated = state.translations[message.id];
              if (source != locale &&
                  translated != null &&
                  translated != message.original &&
                  (source == null || !originalShown)) {
                originalBlocks.add(message.id);
                originalShown = source != null;
              }
            }
          }
          final failure = state.failure;
          return PopScope(
            canPop: widget.direct || conversation == null,
            onPopInvokedWithResult: (popped, _) {
              if (!popped && !state.busy) widget.cubit.leave();
            },
            child: HelpyScaffold(
              appBar: HelpyAppBar(
                inboxCatalog: widget.catalog,
                title: dialog != null && !dialog.support
                    ? dialog.jobLabels[locale.name] ?? t(UiKey.jobContext)
                    : dialog?.support == true
                    ? t(UiKey.supportTitle)
                    : t(UiKey.dialogs),
                subtitle: dialog != null && !dialog.support
                    ? counterpart(dialog)
                    : null,
                leading: conversation == null
                    ? null
                    : BackButton(
                        onPressed: state.busy
                            ? null
                            : () {
                                if (widget.direct) {
                                  Navigator.of(context).pop();
                                } else {
                                  widget.cubit.leave();
                                }
                              },
                      ),
                actions: [
                  if (dialog?.canClose == true)
                    IconButton(
                      key: const ValueKey('close-support'),
                      tooltip: t(UiKey.closeSupport),
                      onPressed: state.busy || state.pending
                          ? null
                          : () => confirm(
                              ConversationAction.closeSupport,
                              t(UiKey.closeSupport),
                              t(UiKey.confirmCloseSupport),
                              t(UiKey.closeSupport),
                            ),
                      icon: const Icon(Icons.close),
                    ),
                  LanguageMenu(catalog: widget.catalog),
                ],
              ),
              body: SafeArea(
                child: DataRefresh(
                  onRefresh: () => widget.cubit.refresh(),
                  child: Column(
                    children: [
                      DataProgress(loading: state.loading, busy: state.busy),
                      if (state.pending)
                        Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 4,
                          ),
                          child: Wrap(
                            spacing: 8,
                            runSpacing: 4,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(t(UiKey.mutationUncertain)),
                              FilledButton(
                                key: const ValueKey('retry-conversation'),
                                onPressed: state.busy
                                    ? null
                                    : () => widget.cubit.apply(
                                        ConversationAction.retry,
                                      ),
                                child: Text(t(UiKey.retry)),
                              ),
                            ],
                          ),
                        ),
                      if (failure != null && !state.pending)
                        Padding(
                          padding: const EdgeInsets.all(12),
                          child: Text(
                            t(
                              failure == ConversationFailure.textRejected
                                  ? dialog?.support == false
                                        ? UiKey.contactDataWarning
                                        : UiKey.messageRejected
                                  : failure == ConversationFailure.denied
                                  ? UiKey.accessDenied
                                  : UiKey.loadFailed,
                            ),
                            key: const ValueKey('conversation-error'),
                            style:
                                failure == ConversationFailure.textRejected &&
                                    dialog?.support == false
                                ? TextStyle(
                                    color: Theme.of(context).colorScheme.error,
                                    fontWeight: FontWeight.bold,
                                  )
                                : null,
                          ),
                        ),
                      if (conversation == null)
                        Expanded(
                          child: state.dialogs.isEmpty
                              ? ListView(
                                  physics:
                                      const AlwaysScrollableScrollPhysics(),
                                  children: [
                                    if (state.loading || state.failure == null)
                                      Text(
                                        t(
                                          state.loading
                                              ? UiKey.loading
                                              : UiKey.noDialogs,
                                        ),
                                      ),
                                  ],
                                )
                              : ListView.builder(
                                  physics:
                                      const AlwaysScrollableScrollPhysics(),
                                  controller: _dialogsScroll,
                                  itemCount: state.dialogs.length,
                                  itemBuilder: (_, index) {
                                    final item = state.dialogs[index];
                                    return ListTile(
                                      key: ValueKey('dialog-${item.id}'),
                                      title: Text(
                                        item.support
                                            ? t(UiKey.supportTeam)
                                            : item.jobLabels[locale.name] ??
                                                  t(UiKey.jobContext),
                                      ),
                                      subtitle: Text(
                                        [
                                          if (counterpart(item).isNotEmpty)
                                            counterpart(item),
                                          if (item.mode ==
                                              ConversationMode.closed)
                                            t(UiKey.closedChat),
                                          if (item.lastMessageAt != null)
                                            dateTime(item.lastMessageAt!),
                                        ].join(' · '),
                                      ),
                                      trailing: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          ChatUnreadBadge(
                                            chatId: item.id,
                                            language: locale,
                                          ),
                                          const Icon(Icons.chevron_right),
                                        ],
                                      ),
                                      onTap: () => widget.cubit.open(item.id),
                                    );
                                  },
                                ),
                        )
                      else ...[
                        if (dialog!.mode == ConversationMode.closed ||
                            dialog.mode == ConversationMode.temporary ||
                            (dialog.support &&
                                dialog.basis != null &&
                                dialog.basis != SupportBasis.contact) ||
                            dialog.originalLanguage != null ||
                            dialog.actionDeadlines.isNotEmpty ||
                            dialog.canTerminate)
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 4,
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (dialog.support &&
                                    dialog.basis != null &&
                                    dialog.basis != SupportBasis.contact)
                                  Text(
                                    widget.catalog.code(
                                      locale,
                                      dialog.basis!.name,
                                    ),
                                  ),
                                NegotiationStatus(
                                  dialog: dialog,
                                  catalog: widget.catalog,
                                  language: locale,
                                ),
                                if (dialog.originalLanguage != null)
                                  Text(
                                    '${t(UiKey.sourceLanguage)}: ${sourceLanguage(dialog.originalLanguage)}',
                                  ),
                                for (final deadline in dialog.actionDeadlines)
                                  DeadlineLabel(
                                    key: ValueKey(
                                      '${deadline.kind}-${deadline.at}',
                                    ),
                                    deadline: deadline.at,
                                    catalog: widget.catalog,
                                    language: locale,
                                    label: deadline.kind == 'cancellation'
                                        ? UiKey.cancellationDeadline
                                        : UiKey.inactivityDeadline,
                                  ),
                                if (dialog.canTerminate)
                                  OutlinedButton(
                                    key: const ValueKey('end-negotiation'),
                                    onPressed: state.busy || state.pending
                                        ? null
                                        : () => confirm(
                                            ConversationAction
                                                .terminateNegotiation,
                                            t(UiKey.endNegotiation),
                                            t(UiKey.confirmEndNegotiation),
                                            t(UiKey.endNegotiation),
                                          ),
                                    child: Text(t(UiKey.endNegotiation)),
                                  ),
                              ],
                            ),
                          ),
                        if (conversation.jobPhotosDenied)
                          Padding(
                            key: const ValueKey('job-scope-photos-denied'),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 4,
                            ),
                            child: Text(
                              '${t(UiKey.jobScopePhotos)}: ${t(UiKey.accessDenied)}',
                            ),
                          ),
                        if (showJobPhotos)
                          Padding(
                            key: const ValueKey('job-scope-photos'),
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Align(
                              alignment: AlignmentDirectional.centerStart,
                              child: TextButton(
                                key: const ValueKey('toggle-job-scope-photos'),
                                onPressed: widget.cubit.toggleJobPhotos,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(
                                      state.jobPhotosExpanded
                                          ? Icons.expand_less
                                          : Icons.expand_more,
                                    ),
                                    const SizedBox(width: 8),
                                    Flexible(
                                      child: Text(
                                        state.jobPhotosExpanded
                                            ? t(UiKey.jobScopePhotos)
                                            : '${t(UiKey.jobScopePhotos)} (${conversation.jobPhotoIds.length})',
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        if (conversation.contactRequest case final request?)
                          Padding(
                            padding: const EdgeInsets.fromLTRB(
                              _messagePadding,
                              HelpyDesign.gap,
                              _messagePadding,
                              HelpyDesign.gap,
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Center(
                                  child: Semantics(
                                    expanded: _expandedBasisFor == dialog.id,
                                    child: TextButton(
                                      key: const ValueKey(
                                        'toggle-support-reason',
                                      ),
                                      onPressed: () => setState(() {
                                        _expandedBasisFor =
                                            _expandedBasisFor == dialog.id
                                            ? null
                                            : dialog.id;
                                      }),
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Flexible(
                                            child: Text(
                                              [
                                                if (request.createdAt
                                                    case final at?)
                                                  compactTime(at),
                                                t(UiKey.supportReason),
                                              ].join(' · '),
                                              textAlign: TextAlign.center,
                                            ),
                                          ),
                                          const SizedBox(width: 4),
                                          Icon(
                                            _expandedBasisFor == dialog.id
                                                ? Icons.expand_less
                                                : Icons.expand_more,
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                ),
                                if (_expandedBasisFor == dialog.id) ...[
                                  const SizedBox(height: HelpyDesign.gap),
                                  ConstrainedBox(
                                    key: const ValueKey(
                                      'support-reason-viewport',
                                    ),
                                    constraints: BoxConstraints(
                                      maxHeight: _supportReasonMaxHeight(
                                        context,
                                        hasPhotos: request.photoIds.isNotEmpty,
                                      ),
                                    ),
                                    child:
                                        NotificationListener<
                                          ScrollNotification
                                        >(
                                          onNotification: (_) => true,
                                          child: SingleChildScrollView(
                                            padding: const EdgeInsets.only(
                                              left: 17,
                                            ),
                                            child: Column(
                                              crossAxisAlignment:
                                                  CrossAxisAlignment.start,
                                              children: [
                                                SelectableText(request.reason),
                                                Wrap(
                                                  spacing: 8,
                                                  runSpacing: 8,
                                                  children: [
                                                    for (final id
                                                        in request.photoIds)
                                                      thumbnail(id),
                                                  ],
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        Expanded(
                          key: ValueKey(
                            'conversation-history-${conversation.dialog.id}',
                          ),
                          child: withJobPhotos(
                            conversation.messages.isEmpty
                                ? ListView(
                                    physics:
                                        const AlwaysScrollableScrollPhysics(),
                                    children: [
                                      Text(
                                        t(
                                          state.loading
                                              ? UiKey.loading
                                              : state.failure != null
                                              ? UiKey.loadFailed
                                              : UiKey.noMessages,
                                        ),
                                      ),
                                    ],
                                  )
                                : ConversationHistory(
                                    chatId: conversation.dialog.id,
                                    messages: conversation.messages,
                                    controller: _historyScroll,
                                    endRequest: _historyEndRequest,
                                    language: locale,
                                    catalog: widget.catalog,
                                    photoReady: (id) =>
                                        state.photos.containsKey(id) &&
                                        !state.deniedPhotos.contains(id),
                                    itemBuilder: (context, index, readKey) {
                                      final message =
                                              conversation.messages[index],
                                          translated =
                                              message.mine ||
                                                  parseLanguage(
                                                        message
                                                            .originalLanguage,
                                                      ) ==
                                                      locale
                                              ? null
                                              : state.translations[message.id];
                                      return Align(
                                        alignment: message.mine
                                            ? Alignment.centerRight
                                            : Alignment.centerLeft,
                                        child: Padding(
                                          padding: const EdgeInsets.only(
                                            bottom: HelpyDesign.gap,
                                          ),
                                          child: KeyedSubtree(
                                            key: readKey,
                                            child: Container(
                                              key: ValueKey(
                                                'message-${message.id}',
                                              ),
                                              constraints: const BoxConstraints(
                                                maxWidth: 560,
                                              ),
                                              padding: const EdgeInsets.all(
                                                _messagePadding,
                                              ),
                                              decoration: BoxDecoration(
                                                color: message.mine
                                                    ? HelpyDesign.unread
                                                    : HelpyDesign.panel,
                                                border: Border.all(
                                                  color: message.mine
                                                      ? HelpyDesign
                                                            .controlBorder
                                                      : HelpyDesign.cardBorder,
                                                ),
                                                borderRadius:
                                                    HelpyDesign.rounded,
                                              ),
                                              child: Column(
                                                crossAxisAlignment:
                                                    CrossAxisAlignment.start,
                                                children: [
                                                  Wrap(
                                                    spacing: 8,
                                                    crossAxisAlignment:
                                                        WrapCrossAlignment
                                                            .center,
                                                    children: [
                                                      Text(
                                                        dateTime(message.at),
                                                        style: Theme.of(context)
                                                            .textTheme
                                                            .labelSmall,
                                                      ),
                                                      if (message.fromHelpy)
                                                        Text(
                                                          widget.catalog.text(
                                                            locale,
                                                            TextKey.title,
                                                          ),
                                                          style:
                                                              const TextStyle(
                                                                fontWeight:
                                                                    FontWeight
                                                                        .bold,
                                                              ),
                                                        ),
                                                    ],
                                                  ),
                                                  if (message
                                                      .original
                                                      .isNotEmpty) ...[
                                                    const SizedBox(height: 5),
                                                    SelectableText(
                                                      translated ??
                                                          message.original,
                                                      style: _messageStyle,
                                                    ),
                                                  ],
                                                  if (originalBlocks.contains(
                                                    message.id,
                                                  ))
                                                    Column(
                                                      crossAxisAlignment:
                                                          CrossAxisAlignment
                                                              .start,
                                                      children: [
                                                        TextButton(
                                                          key: ValueKey(
                                                            'original-${message.id}',
                                                          ),
                                                          style: TextButton.styleFrom(
                                                            minimumSize:
                                                                const Size(
                                                                  64,
                                                                  0,
                                                                ),
                                                            padding: EdgeInsets.only(
                                                              top: 1.5,
                                                              bottom:
                                                                  !_originals.contains(
                                                                        message
                                                                            .id,
                                                                      ) &&
                                                                      message
                                                                          .photoIds
                                                                          .isNotEmpty
                                                                  ? 8.5
                                                                  : 3,
                                                            ),
                                                            visualDensity:
                                                                VisualDensity
                                                                    .standard,
                                                            tapTargetSize:
                                                                MaterialTapTargetSize
                                                                    .shrinkWrap,
                                                            alignment: Alignment
                                                                .centerLeft,
                                                          ),
                                                          onPressed: () =>
                                                              setState(() {
                                                                if (!_originals
                                                                    .remove(
                                                                      message
                                                                          .id,
                                                                    )) {
                                                                  _originals
                                                                      .add(
                                                                        message
                                                                            .id,
                                                                      );
                                                                }
                                                              }),
                                                          child: Text(
                                                            originalTextLabel(
                                                              message
                                                                  .originalLanguage,
                                                            ),
                                                          ),
                                                        ),
                                                        if (_originals.contains(
                                                          message.id,
                                                        ))
                                                          SelectableText(
                                                            message.original,
                                                            style:
                                                                _messageStyle,
                                                          ),
                                                        if (_originals.contains(
                                                              message.id,
                                                            ) &&
                                                            message
                                                                .photoIds
                                                                .isNotEmpty)
                                                          const SizedBox(
                                                            height: 7,
                                                          ),
                                                      ],
                                                    ),
                                                  for (final photo
                                                      in message.photoIds)
                                                    thumbnail(photo),
                                                  if (!message.mine &&
                                                      state.translationFailures
                                                          .contains(message.id))
                                                    Row(
                                                      mainAxisSize:
                                                          MainAxisSize.min,
                                                      children: [
                                                        Flexible(
                                                          child: Text(
                                                            t(
                                                              UiKey
                                                                  .translationFailed,
                                                            ),
                                                          ),
                                                        ),
                                                        TextButton(
                                                          onPressed: () => widget
                                                              .cubit
                                                              .retryTranslation(
                                                                message.id,
                                                              ),
                                                          child: Text(
                                                            t(UiKey.retry),
                                                          ),
                                                        ),
                                                      ],
                                                    ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                          ),
                        ),
                        if (dialog.canSend ||
                            state.pending ||
                            conversation.pendingUpload)
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Wrap(
                              spacing: 8,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                for (final id in conversation.draftPhotoIds)
                                  thumbnail(id, draft: true),
                                if (conversation.pendingUpload) ...[
                                  Text(t(UiKey.mutationUncertain)),
                                  TextButton(
                                    key: const ValueKey('retry-chat-upload'),
                                    onPressed: state.busy || state.pending
                                        ? null
                                        : () => widget.cubit.addPhoto(
                                            retry: true,
                                          ),
                                    child: Text(t(UiKey.retry)),
                                  ),
                                ],
                                if (conversation.draftPhotoIds.isNotEmpty ||
                                    conversation.pendingUpload)
                                  TextButton(
                                    key: const ValueKey('discard-chat-photo'),
                                    onPressed: state.busy || state.pending
                                        ? null
                                        : widget.cubit.discardPhoto,
                                    child: Text(t(UiKey.remove)),
                                  ),
                              ],
                            ),
                          ),
                        if (dialog.canSend || state.pending)
                          Padding(
                            padding: const EdgeInsets.all(12),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                if (dialog.canPhoto &&
                                    widget.cubit.picker != null)
                                  IconButton(
                                    key: const ValueKey('add-chat-photo'),
                                    tooltip: t(UiKey.addPhoto),
                                    onPressed:
                                        state.busy ||
                                            state.pending ||
                                            conversation.pendingUpload ||
                                            conversation
                                                .draftPhotoIds
                                                .isNotEmpty
                                        ? null
                                        : () {
                                            _focus.unfocus();
                                            widget.cubit.addPhoto();
                                          },
                                    icon: const Icon(
                                      Icons.add_photo_alternate_outlined,
                                    ),
                                  ),
                                Expanded(
                                  child: TextField(
                                    key: const ValueKey('conversation-draft'),
                                    controller: _text,
                                    focusNode: _focus,
                                    readOnly:
                                        state.busy ||
                                        state.pending ||
                                        conversation.pendingUpload,
                                    minLines: 1,
                                    maxLines: 3,
                                    decoration: InputDecoration(
                                      labelText: t(UiKey.writeMessage),
                                      border: HelpyDesign.fieldBorder,
                                    ),
                                    onChanged: widget.cubit.edit,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                IconButton.filled(
                                  style: HelpyDesign.filledIcon(),
                                  key: const ValueKey('send-message'),
                                  tooltip: t(UiKey.sendMessage),
                                  onPressed:
                                      state.busy ||
                                          state.pending ||
                                          conversation.pendingUpload ||
                                          state.draft.trim().isEmpty &&
                                              conversation.draftPhotoIds.isEmpty
                                      ? null
                                      : () {
                                          _sending = true;
                                          widget.cubit.apply(
                                            ConversationAction.send,
                                          );
                                        },
                                  icon: const Icon(Icons.send),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    ),
  );
}
