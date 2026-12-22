import '../../../core/design/helpy_theme.dart';
import '../../../core/design/helpy_app_bar.dart';
import '../../../core/anchored_scroll_controller.dart';
import '../../../core/data_refresh.dart';
import '../../../core/compact_time.dart';
import '../../../core/photo_thumbnail.dart';
import '../../../core/photo_viewer_dialog.dart';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter/services.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/localization/language_cubit.dart';
import '../../../core/localization/language_menu.dart';
import '../domain/conversation_repository.dart';
import 'support_cubit.dart';
import '../../../core/route_polling.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../../notifications/presentation/notification_read_scope.dart';

class SupportPage extends StatefulWidget {
  const SupportPage({
    required this.catalog,
    required this.cubit,
    this.openChat,
    super.key,
  });
  final FoundationCatalog catalog;
  final SupportCubit cubit;
  final Future<void> Function(String)? openChat;
  @override
  State<SupportPage> createState() => _SupportPageState();
}

class _SupportPageState extends State<SupportPage>
    with WidgetsBindingObserver, RoutePolling<SupportPage> {
  @override
  void startRoutePolling() {
    if (routePollingForeground) widget.cubit.startPolling();
  }

  @override
  void stopRoutePolling() => widget.cubit.stopPolling();
  final _scroll = AnchoredScrollController();
  late final _workspaceScroll = WorkspaceScroll(_scroll);
  bool _workspaceFormLoaded = false;
  final _reason = TextEditingController();
  Uint8List? _photoBytes;
  String? _photoId;
  final _expanded = <String>{};
  bool _returnScheduled = false;

  void _returnAfterSubmission() {
    if (!mounted ||
        _returnScheduled ||
        widget.cubit.state.submissionRevision == 0 ||
        ModalRoute.of(context)?.isCurrent != true ||
        !Navigator.of(context).canPop()) {
      return;
    }
    _returnScheduled = true;
    final epoch = widget.cubit.sessions.epoch;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _returnScheduled = false;
      if (!mounted ||
          widget.cubit.state.submissionRevision == 0 ||
          widget.cubit.sessions.current == null ||
          widget.cubit.sessions.epoch != epoch ||
          ModalRoute.of(context)?.isCurrent != true) {
        return;
      }
      FocusScope.of(context).unfocus();
      Navigator.of(context).pop();
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void didPopNext() {
    super.didPopNext();
    _returnAfterSubmission();
  }

  Widget photo(String id, String label, String retry, {VoidCallback? remove}) =>
      PhotoThumbnail(
        key: ValueKey('thumbnail-$id'),
        bytes: widget.cubit.state.photos[id],
        failed: widget.cubit.state.photoFailures.contains(id),
        loading: widget.cubit.state.loadingPhotos.contains(id),
        load: () => widget.cubit.loadPhoto(id),
        open: () => openPhoto(id),
        label: label,
        retryLabel: retry,
        remove: remove,
      );
  bool allowedPhoto(SupportState state, String id) =>
      state.desk?.photoIds.contains(id) == true ||
      state.desk?.requests.any(
            (request) =>
                request.status != SupportRequestStatus.withdrawn &&
                request.photoIds.contains(id),
          ) ==
          true;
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
    _reason.dispose();
    if (_photoBytes != null) MemoryImage(_photoBytes!).evict();
    for (final bytes in widget.cubit.state.photos.values) {
      MemoryImage(bytes).evict();
    }
    widget.cubit.close();
    super.dispose();
  }

  Future<void> openPhoto(String id) async {
    final epoch = widget.cubit.sessions.epoch;
    widget.cubit.viewingPhoto = id;
    await widget.cubit.loadPhoto(id);
    if (!mounted || epoch != widget.cubit.sessions.epoch) {
      widget.cubit.viewingPhoto = null;
      return;
    }
    final language = context.read<LanguageCubit>().state.language;
    String t(UiKey key) => widget.catalog.ui(language, key);
    final bytes = widget.cubit.state.photos[id];
    if (bytes == null) {
      widget.cubit.viewingPhoto = null;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            t(
              widget.cubit.state.deniedPhotos.contains(id)
                  ? UiKey.accessDenied
                  : UiKey.loadFailed,
            ),
          ),
        ),
      );
      return;
    }
    if (!allowedPhoto(widget.cubit.state, id)) {
      widget.cubit.viewingPhoto = null;
      return;
    }
    _photoBytes = bytes;
    _photoId = id;
    try {
      await showDialog<void>(
        context: context,
        useSafeArea: false,
        builder: (context) => BlocProvider.value(
          value: widget.cubit,
          child: BlocBuilder<SupportCubit, SupportState>(
            builder: (context, state) {
              final currentBytes = state.photos[id];
              final language = context.watch<LanguageCubit>().state.language;
              String t(UiKey key) => widget.catalog.ui(language, key);
              final allowed = allowedPhoto(state, id);
              return PhotoViewerDialog(
                bytes: allowed ? currentBytes : null,
                loadFailedLabel: t(UiKey.loadFailed),
                removeLabel: t(UiKey.remove),
                onRemove:
                    state.desk?.photoIds.contains(id) == true &&
                        !state.busy &&
                        !state.pending &&
                        !state.desk!.pendingUpload
                    ? () async {
                        await widget.cubit.removePhoto(id);
                        if (context.mounted &&
                            ModalRoute.of(context)?.isCurrent == true &&
                            !allowedPhoto(widget.cubit.state, id)) {
                          Navigator.pop(context);
                        }
                      }
                    : null,
                unavailable: allowed && state.loadingPhotos.contains(id)
                    ? const CircularProgressIndicator()
                    : Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            t(
                              !allowed || state.deniedPhotos.contains(id)
                                  ? UiKey.accessDenied
                                  : UiKey.loadFailed,
                            ),
                          ),
                          if (allowed)
                            TextButton(
                              onPressed: () => widget.cubit.loadPhoto(id),
                              child: Text(t(UiKey.retry)),
                            ),
                        ],
                      ),
              );
            },
          ),
        ),
      );
    } finally {
      widget.cubit.viewingPhoto = null;
      _photoBytes = null;
      _photoId = null;
      await MemoryImage(bytes).evict();
    }
  }

  void _restoreWorkspaceForm(BuildContext context, SupportState state) {
    final binding = WorkspaceAccess.of(context);
    if (_workspaceFormLoaded ||
        binding == null ||
        !binding.cubit.ready ||
        state.desk == null ||
        state.loading ||
        state.busy ||
        state.failure != null) {
      return;
    }
    _workspaceFormLoaded = true;
    final saved = binding.view.supportForm;
    if (saved != null) widget.cubit.restoreForm(saved);
    binding.update((v) => v.copy(supportForm: widget.cubit.state.form));
  }

  @override
  Widget build(BuildContext context) => BlocProvider.value(
    value: widget.cubit,
    child: BlocConsumer<SupportCubit, SupportState>(
      listener: (context, state) {
        if (state.failure == ConversationFailure.denied) {
          WorkspaceAccess.of(context)?.revoke();
        }
        _restoreWorkspaceForm(context, state);
        if (_workspaceFormLoaded && state.desk != null) {
          WorkspaceAccess.of(context)
              ?.update((v) => v.copy(supportForm: widget.cubit.state.form));
        }
        if (!state.form && state.failure == null && !state.pending) {
          FocusScope.of(context).unfocus();
        }
        if (_photoId != null &&
            _photoBytes != null &&
            (!allowedPhoto(state, _photoId!) ||
                state.photos[_photoId] != _photoBytes)) {
          MemoryImage(_photoBytes!).evict();
        }
        if (_reason.text != state.reason) {
          _reason.value = TextEditingValue(
            text: state.reason,
            selection: TextSelection.collapsed(offset: state.reason.length),
          );
        }
        _returnAfterSubmission();
      },
      builder: (context, state) {
        _workspaceScroll.bind(
          context,
          ready: state.desk != null && !state.loading && state.failure == null,
        );
        if (WorkspaceAccess.of(context) != null &&
            !_workspaceFormLoaded &&
            state.desk != null &&
            !state.loading &&
            state.failure == null) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) _restoreWorkspaceForm(context, widget.cubit.state);
          });
        }
        final language = context.watch<LanguageCubit>().state.language;
        String t(UiKey key) => widget.catalog.ui(language, key);
        String requestStatus(ContactRequest request) =>
            t(switch (request.status) {
              SupportRequestStatus.pending => UiKey.awaitingReview,
              SupportRequestStatus.opened =>
                request.chatMode == ConversationMode.closed
                    ? UiKey.requestCompleted
                    : UiKey.requestOpened,
              SupportRequestStatus.withdrawn => UiKey.requestWithdrawn,
            });
        final uploadPending = state.desk?.pendingUpload == true;
        final canRequest = state.desk?.canRequest == true;
        final blocked = state.desk != null && !canRequest;
        return HelpyScaffold(
          appBar: HelpyAppBar(
            inboxCatalog: widget.catalog,
            title: t(UiKey.supportTitle),
            actions: [LanguageMenu(catalog: widget.catalog)],
          ),
          body: SafeArea(
            child: DataRefresh(
              onRefresh: () => widget.cubit.refresh(),
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                controller: _scroll,
                padding: const EdgeInsets.all(HelpyDesign.screenPadding),
                children: [
                  DataProgress(loading: state.loading, busy: state.busy),
                  if (state.pending) ...[
                    Text(t(UiKey.mutationUncertain)),
                    FilledButton(
                      key: const ValueKey('retry-support-request'),
                      onPressed: state.busy
                          ? null
                          : () => widget.cubit.apply(SupportAction.retry),
                      child: Text(t(UiKey.retry)),
                    ),
                  ] else if (state.failure != null)
                    Text(
                      t(
                        state.failure == ConversationFailure.invalid ||
                                state.failure ==
                                    ConversationFailure.invalidPhoto
                            ? UiKey.invalidInput
                            : UiKey.loadFailed,
                      ),
                      key: const ValueKey('support-error'),
                    ),
                  if (uploadPending) ...[
                    Text(t(UiKey.mutationUncertain)),
                    FilledButton(
                      key: const ValueKey('retry-support-upload'),
                      onPressed: state.busy || state.pending
                          ? null
                          : () => widget.cubit.addPhoto(retry: true),
                      child: Text(t(UiKey.retry)),
                    ),
                  ],
                  if (blocked) ...[
                    Text(
                      t(
                        state.desk!.activeChats.isNotEmpty ||
                                state.desk!.requests.any(
                                  (request) =>
                                      request.status ==
                                          SupportRequestStatus.opened &&
                                      request.chatMode !=
                                          ConversationMode.closed,
                                )
                            ? UiKey.supportRequestBlockedChat
                            : UiKey.supportRequestBlockedPending,
                      ),
                    ),
                    for (final chat in state.desk!.activeChats.where(
                      (chat) => !state.desk!.requests.any(
                        (request) => request.chatId == chat.id,
                      ),
                    ))
                      TextButton(
                        key: ValueKey('open-active-support-${chat.id}'),
                        onPressed: state.busy
                            ? null
                            : () {
                                if (widget.openChat != null) {
                                  widget.openChat!(chat.id);
                                } else {
                                  Navigator.pop(context, chat.id);
                                }
                              },
                        child: Text(
                          '${t(UiKey.openSupportChat)}${chat.basis == null || chat.basis == SupportBasis.contact ? '' : ' · ${widget.catalog.code(language, chat.basis!.name)}'}',
                        ),
                      ),
                    if (state.form &&
                        (state.reason.isNotEmpty ||
                            state.desk!.attachmentSetId != null))
                      TextButton(
                        key: const ValueKey('cancel-blocked-support-draft'),
                        onPressed: state.busy || state.pending || uploadPending
                            ? null
                            : () => widget.cubit.apply(SupportAction.cancel),
                        child: Text(t(UiKey.cancel)),
                      ),
                  ],
                  if (state.form && !blocked) ...[
                    const SizedBox(height: 16),
                    Stack(
                      children: [
                        TextField(
                          key: const ValueKey('support-reason'),
                          controller: _reason,
                          readOnly:
                              state.desk == null ||
                              state.busy ||
                              state.pending ||
                              uploadPending,
                          minLines: 3,
                          maxLines: 8,
                          maxLength: 1000,
                          maxLengthEnforcement: MaxLengthEnforcement.enforced,
                          decoration: InputDecoration(
                            labelText: t(UiKey.writeMessage),
                            floatingLabelBehavior: FloatingLabelBehavior.always,
                            floatingLabelAlignment:
                                FloatingLabelAlignment.center,
                            border: HelpyDesign.fieldBorder,
                            counterText: '',
                            contentPadding: const EdgeInsets.fromLTRB(
                              12,
                              18,
                              12,
                              36,
                            ),
                          ),
                          onChanged: widget.cubit.edit,
                        ),
                        Positioned(
                          bottom: 10,
                          right: 12,
                          child: Text(
                            '${state.reason.characters.length}/1000',
                            style: Theme.of(context).textTheme.labelSmall,
                          ),
                        ),
                      ],
                    ),
                    if (state.desk != null)
                      Text(
                        '${t(UiKey.photoAttachments)}: ${state.desk!.photoIds.length} / ${state.desk!.photoLimit}',
                      ),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final id in state.desk?.photoIds ?? <String>[])
                          photo(
                            id,
                            t(UiKey.photoAttachments),
                            t(UiKey.retry),
                            remove: state.busy || state.pending || uploadPending
                                ? null
                                : () => widget.cubit.removePhoto(id),
                          ),
                      ],
                    ),
                    OutlinedButton.icon(
                      key: const ValueKey('add-support-photo'),
                      onPressed:
                          state.busy ||
                              state.pending ||
                              uploadPending ||
                              widget.cubit.picker == null ||
                              state.desk == null ||
                              state.desk!.photoIds.length >=
                                  state.desk!.photoLimit
                          ? null
                          : () {
                              FocusScope.of(context).unfocus();
                              widget.cubit.addPhoto();
                            },
                      icon: const Icon(Icons.add_photo_alternate_outlined),
                      label: Text(t(UiKey.addPhoto)),
                    ),
                    Wrap(
                      spacing: 8,
                      children: [
                        FilledButton(
                          key: const ValueKey('send-support-request'),
                          onPressed:
                              state.busy ||
                                  state.pending ||
                                  uploadPending ||
                                  state.reason.trim().isEmpty
                              ? null
                              : () => widget.cubit.apply(SupportAction.submit),
                          child: Text(t(UiKey.sendSupportRequest)),
                        ),
                        TextButton(
                          key: const ValueKey('cancel-support-request'),
                          onPressed: state.busy || state.pending
                              ? null
                              : () => widget.cubit.apply(SupportAction.cancel),
                          child: Text(t(UiKey.cancel)),
                        ),
                      ],
                    ),
                  ],
                  const SizedBox(height: 24),
                  Text(
                    t(UiKey.myRequests),
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  if (state.desk != null &&
                      state.desk!.requests.isEmpty &&
                      !state.loading &&
                      state.failure == null)
                    Text(t(UiKey.noRequests)),
                  for (final request
                      in state.desk?.requests ?? <ContactRequest>[])
                    Container(
                      key: ValueKey('request-${request.id}'),
                      margin: const EdgeInsets.only(top: HelpyDesign.gap),
                      decoration: BoxDecoration(
                        color: HelpyDesign.panel,
                        border: Border.all(color: HelpyDesign.cardBorder),
                        borderRadius: HelpyDesign.rounded,
                      ),
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(
                              HelpyDesign.cardPadding,
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (request.createdAt != null)
                                  Text(
                                    compactTime(request.createdAt!),
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelSmall,
                                  ),
                                LayoutBuilder(
                                  builder: (context, constraints) {
                                    final painter = TextPainter(
                                      text: TextSpan(
                                        text: request.reason,
                                        style: DefaultTextStyle.of(context)
                                            .style,
                                      ),
                                      textDirection: Directionality.of(context),
                                      textScaler: MediaQuery.textScalerOf(
                                        context,
                                      ),
                                      maxLines: 3,
                                    )..layout(maxWidth: constraints.maxWidth);
                                    final overflow = painter.didExceedMaxLines;
                                    painter.dispose();
                                    return Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Expanded(
                                          child: _expanded.contains(request.id)
                                              ? SelectableText(request.reason)
                                              : Text(
                                                  request.reason,
                                                  maxLines: 3,
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                ),
                                        ),
                                        if (overflow)
                                          IconButton(
                                            tooltip: t(UiKey.openRequest),
                                            icon: Icon(
                                              _expanded.contains(request.id)
                                                  ? Icons.expand_less
                                                  : Icons.expand_more,
                                            ),
                                            onPressed: () => setState(() {
                                              if (!_expanded.remove(
                                                request.id,
                                              )) {
                                                _expanded.add(request.id);
                                              }
                                            }),
                                          ),
                                      ],
                                    );
                                  },
                                ),
                                if (request.chatId != null)
                                  Center(
                                    child: TextButton(
                                      key: ValueKey(
                                        'open-support-${request.id}',
                                      ),
                                      onPressed: state.busy
                                          ? null
                                          : () {
                                              if (widget.openChat != null) {
                                                widget.openChat!(
                                                  request.chatId!,
                                                );
                                              } else {
                                                Navigator.pop(
                                                  context,
                                                  request.chatId,
                                                );
                                              }
                                            },
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Flexible(
                                            child: Text(
                                              t(
                                                request.chatMode ==
                                                        ConversationMode.closed
                                                    ? UiKey.viewConversation
                                                    : UiKey.openSupportChat,
                                              ),
                                            ),
                                          ),
                                          ChatUnreadBadge(
                                            chatId: request.chatId!,
                                            language: language,
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                if (request.status !=
                                        SupportRequestStatus.withdrawn &&
                                    request.photoIds.isNotEmpty)
                                  LayoutBuilder(
                                    builder: (context, constraints) {
                                      const gap = 8.0;
                                      final width = constraints.maxWidth;
                                      final columns = width >= 160
                                          ? 3
                                          : width >= 104
                                          ? 2
                                          : 1;
                                      final tileSize =
                                          ((width - gap * (columns - 1)) /
                                                  columns)
                                              .floorToDouble();
                                      return SizedBox(
                                        width: width,
                                        child: Wrap(
                                          key: ValueKey(
                                            'request-photos-${request.id}',
                                          ),
                                          spacing: gap,
                                          runSpacing: gap,
                                          children: [
                                            for (final id in request.photoIds)
                                              SizedBox.square(
                                                dimension: tileSize,
                                                child: photo(
                                                  id,
                                                  t(UiKey.photoAttachments),
                                                  t(UiKey.retry),
                                                ),
                                              ),
                                          ],
                                        ),
                                      );
                                    },
                                  ),
                                if (request.status ==
                                    SupportRequestStatus.pending)
                                  Align(
                                    alignment: Alignment.bottomRight,
                                    child: TextButton(
                                      key: ValueKey('withdraw-${request.id}'),
                                      onPressed:
                                          state.busy ||
                                              state.pending ||
                                              uploadPending
                                          ? null
                                          : () async {
                                              final accepted = await showDialog<bool>(
                                                context: context,
                                                builder: (context) => AlertDialog(
                                                  title: Text(
                                                    t(UiKey.confirmWithdraw),
                                                  ),
                                                  actions: [
                                                    TextButton(
                                                      onPressed: () =>
                                                          Navigator.pop(
                                                            context,
                                                            false,
                                                          ),
                                                      child: Text(
                                                        t(UiKey.cancel),
                                                      ),
                                                    ),
                                                    FilledButton(
                                                      onPressed: () =>
                                                          Navigator.pop(
                                                            context,
                                                            true,
                                                          ),
                                                      child: Text(
                                                        t(
                                                          UiKey
                                                              .withdrawSupportRequest,
                                                        ),
                                                      ),
                                                    ),
                                                  ],
                                                ),
                                              );
                                              if (accepted == true && mounted) {
                                                await widget.cubit.apply(
                                                  SupportAction.withdraw,
                                                  requestId: request.id,
                                                );
                                              }
                                            },
                                      child: Text(
                                        t(UiKey.withdrawSupportRequest),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          Positioned(
                            top: -12,
                            left: 12,
                            right: 12,
                            child: Center(
                              child: ColoredBox(
                                color: Theme.of(context)
                                    .scaffoldBackgroundColor,
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                  ),
                                  child: Text(requestStatus(request)),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
      },
    ),
  );
}
