import 'dart:async';

import 'package:flutter/rendering.dart'
    show
        RenderAbstractViewport,
        RenderBox,
        RenderImage,
        RenderObject,
        ScrollDirection;
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/anchored_scroll_controller.dart';
import '../../../core/route_polling.dart';
import '../../../core/workspace/domain/workspace_state.dart';
import '../../../core/workspace/presentation/workspace_navigation.dart';
import '../../messaging/domain/conversation_repository.dart';
import '../domain/notification_read_repository.dart';
import 'notification_read_cubit.dart';
import 'notification_read_scope.dart';

/// The ordinary preview/test list remains unchanged if there is no authorized
/// read service. The real application always supplies that service.
class ConversationHistory extends StatelessWidget {
  const ConversationHistory({
    required this.chatId,
    required this.messages,
    required this.controller,
    required this.language,
    required this.catalog,
    required this.itemBuilder,
    required this.photoReady,
    this.endRequest = 0,
    super.key,
  });
  final String chatId;
  final List<ConversationMessage> messages;
  final AnchoredScrollController controller;
  final Language language;
  final FoundationCatalog catalog;
  final Widget Function(BuildContext, int, Key?) itemBuilder;
  final bool Function(String) photoReady;
  final int endRequest;

  @override
  Widget build(BuildContext context) {
    final access = NotificationReadScope.maybeOf(context);
    if (access == null) {
      return ListView.builder(
        key: const ValueKey('conversation-messages'),
        physics: const AlwaysScrollableScrollPhysics(),
        controller: controller,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        itemCount: messages.length,
        itemBuilder: (context, index) => itemBuilder(context, index, null),
      );
    }
    return _ReadAwareHistory(
      key: ValueKey(chatId),
      access: access,
      history: this,
    );
  }
}

/// The visibility criterion is the same as the Admin history: a short card
/// must be fully visible; a tall card must be visible from its beginning.
bool readableMessageRect(Rect message, Rect viewport) {
  if (message.isEmpty || viewport.isEmpty) return false;
  final intersection = message.intersect(viewport);
  if (intersection.isEmpty || message.top < viewport.top - 1) return false;
  final minimum = message.height <= viewport.height
      ? message.height
      : viewport.height * 0.6;
  return intersection.height + 1 >= minimum &&
      intersection.width + 1 >= message.width;
}

class _ReadAwareHistory extends StatefulWidget {
  const _ReadAwareHistory({
    required this.access,
    required this.history,
    super.key,
  });
  final NotificationReadAccess access;
  final ConversationHistory history;
  @override
  State<_ReadAwareHistory> createState() => _ReadAwareHistoryState();
}

class _ReadAwareHistoryState extends State<_ReadAwareHistory>
    with WidgetsBindingObserver, RoutePolling<_ReadAwareHistory> {
  late final NotificationReadCubit _reader;
  final _viewportKey = GlobalKey<State<StatefulWidget>>();
  final _messageKeys = <String, GlobalKey<State<StatefulWidget>>>{};
  final _visibleSince = <String, int>{};
  final _clock = Stopwatch()..start();
  Timer? _sampling;
  int? _sampleEpoch;
  String? _targetId;
  bool _targetEnd = false, _positionFailed = false, _unreadAbove = false;
  int _positionAttempts = 0;
  double? _seekLow, _seekHigh;
  double _targetOffset = 0;
  bool _workspacePositionUsed = false;
  bool _positioned = false,
      _positionPending = false,
      _atEnd = false,
      _userScroll = false,
      _followEnd = false;
  int _scrollRevision = 0;

  // Only a completed positioning operation or an explicit scroll can change
  // follow intent. Polling and estimated sliver extents cannot re-enable it.
  void _setFollowEnd(bool value) {
    _followEnd = value;
    _controller.pinEnabled = value;
  }

  AnchoredScrollController get _controller => widget.history.controller;
  bool get _active =>
      mounted &&
      widget.access.allowed() &&
      (WorkspaceAccess.of(context)?.cubit.ready ?? true) &&
      ModalRoute.of(context)?.isCurrent != false &&
      routePollingForeground;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _reader = widget.access.localReader();
    _reader.select(ReadRequest(chatId: widget.history.chatId));
    _setFollowEnd(false);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_active) startRoutePolling();
  }

  @override
  void startRoutePolling() {
    if (!routePollingForeground) return;
    _reader.start();
    _sampling ??= Timer.periodic(
      const Duration(milliseconds: 250),
      (_) => _sample(),
    );
  }

  @override
  void stopRoutePolling() {
    _reader.stop();
    _sampling?.cancel();
    _sampling = null;
    _visibleSince.clear();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        ModalRoute.of(context)?.isCurrent != false) {
      startRoutePolling();
    } else {
      stopRoutePolling();
    }
  }

  @override
  void didUpdateWidget(covariant _ReadAwareHistory oldWidget) {
    super.didUpdateWidget(oldWidget);
    final previous = oldWidget.history.messages, next = widget.history.messages;
    final changed =
        previous.length != next.length ||
        (previous.isNotEmpty &&
            next.isNotEmpty &&
            previous.last.id != next.last.id);
    if (changed) _reader.refresh();
    final ids = next.map((message) => message.id).toSet();
    _messageKeys.removeWhere((id, _) => !ids.contains(id));
    _visibleSince.removeWhere((id, _) => !ids.contains(id));
    if (next.isEmpty) return;
    if (oldWidget.history.endRequest != widget.history.endRequest ||
        (changed && _positioned && _followEnd && !_userScroll)) {
      _startPosition(next.last.id, end: true);
    }
  }

  Rect? _rect(RenderObject? object) {
    if (object is! RenderBox || !object.attached || !object.hasSize) {
      return null;
    }
    return Rect.fromPoints(
      object.localToGlobal(Offset.zero),
      object.localToGlobal(object.size.bottomRight(Offset.zero)),
    );
  }

  bool _imagesReady(RenderObject object, ConversationMessage message) {
    if (message.photoIds.isEmpty) return true;
    if (!message.photoIds.every(widget.history.photoReady)) return false;
    var decoded = 0;
    void visit(RenderObject child) {
      if (child is RenderImage && child.image != null) decoded++;
      child.visitChildren(visit);
    }

    visit(object);
    return decoded >= message.photoIds.length;
  }

  // An estimated zero extent is insufficient: the real last card must be
  // laid out at the end of the actual viewport.
  bool _isAtEnd() {
    if (!_controller.hasClients ||
        !_controller.position.hasContentDimensions ||
        _controller.position.extentAfter > 1 ||
        widget.history.messages.isEmpty) {
      return false;
    }
    final bounds = _rect(_viewportKey.currentContext?.findRenderObject());
    final last = _rect(
      _messageKeys[widget.history.messages.last.id]?.currentContext
          ?.findRenderObject(),
    );
    return bounds != null &&
        last != null &&
        last.bottom <= bounds.bottom + 1 &&
        last.bottom > bounds.top;
  }

  void _beginUserScroll() {
    _scrollRevision++;
    _userScroll = true;
    _setFollowEnd(false);
    // A real gesture supersedes any queued automatic seek.
    if (!_positioned) {
      _positioned = true;
      _positionFailed = false;
    }
  }

  bool _onScroll(ScrollNotification notice) {
    if (notice.depth != 0) return false;
    if (notice is ScrollStartNotification ||
        notice is ScrollUpdateNotification) {
      _visibleSince.clear();
    }
    if ((notice is ScrollStartNotification && notice.dragDetails != null) ||
        (notice is UserScrollNotification &&
            notice.direction != ScrollDirection.idle)) {
      _beginUserScroll();
    }
    if (notice is ScrollUpdateNotification && _positioned) {
      _scrollRevision++;
      if (notice.dragDetails != null) _beginUserScroll();
      if (notice.metrics.extentAfter > 1) _setFollowEnd(false);
    }
    if (notice is ScrollEndNotification) _userScroll = false;
    if (notice is ScrollEndNotification && _positioned) {
      final revision = ++_scrollRevision;
      if (notice.metrics.extentAfter > 1) {
        _setFollowEnd(false);
      } else {
        // A scroll notification can precede the final child layout. Check
        // again after layout, but never override a subsequent gesture/seek.
        _setFollowEnd(_isAtEnd());
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted &&
              _scrollRevision == revision &&
              _positioned &&
              !_userScroll) {
            _setFollowEnd(_isAtEnd());
          }
        });
      }
    }
    return false;
  }

  void _sample() {
    if (_active && !_positioned && !_positionFailed && _targetId != null) {
      _position();
      WidgetsBinding.instance.ensureVisualUpdate();
    }
    if (!_active ||
        !_positioned ||
        !_controller.hasClients ||
        !_controller.position.hasContentDimensions) {
      _visibleSince.clear();
      return;
    }
    final epoch = widget.access.sessions.repository.epoch;
    if (_sampleEpoch != epoch) {
      _sampleEpoch = epoch;
      _visibleSince.clear();
    }
    final atEnd = _isAtEnd();
    if (_followEnd && !_userScroll && !atEnd) {
      // A late image/translation or viewport change can revise lazy extents.
      // Only an already following history may seek again.
      setState(
        () => _startPosition(widget.history.messages.last.id, end: true),
      );
      return;
    }
    final snapshot = _reader.state.snapshot;
    final first = snapshot?.dialogs[widget.history.chatId]?.firstMessageId;
    final bounds = _rect(_viewportKey.currentContext?.findRenderObject());
    final firstRect = _rect(
      _messageKeys[first]?.currentContext?.findRenderObject(),
    );
    final firstIndex = widget.history.messages.indexWhere(
      (message) => message.id == first,
    );
    final visibleIndices = _laidOutIndices();
    final unreadAbove =
        firstIndex >= 0 &&
        bounds != null &&
        (firstRect != null
            ? firstRect.top < bounds.top - 1
            : visibleIndices.isNotEmpty && firstIndex < visibleIndices.first);
    if (_atEnd != atEnd || _unreadAbove != unreadAbove) {
      setState(() {
        _atEnd = atEnd;
        _unreadAbove = unreadAbove;
      });
      // The jump control changes the actual viewport height. Observe only
      // after the new layout, never acknowledge against the previous bounds.
      _visibleSince.clear();
      return;
    }
    if (snapshot == null || _reader.state.failure != null) {
      _visibleSince.clear();
      return;
    }
    if (bounds == null) return;
    final workspace = WorkspaceAccess.of(context);
    if (workspace != null && workspace.cubit.ready) {
      for (final message in widget.history.messages) {
        final rect = _rect(
          _messageKeys[message.id]?.currentContext?.findRenderObject(),
        );
        if (rect != null &&
            rect.bottom > bounds.top &&
            rect.top < bounds.bottom) {
          final offset = bounds.top - rect.top;
          workspace.update(
            (v) => v.copy(
              anchor: WorkAnchor(widget.history.chatId, message.id, offset),
            ),
          );
          break;
        }
      }
    }
    final viewport = bounds.intersect(Offset.zero & MediaQuery.sizeOf(context));
    final candidates = <String>[];
    final now = _clock.elapsedMilliseconds;
    for (final message in widget.history.messages) {
      if (message.mine || snapshot.chatMessages[message.id] != false) continue;
      final render = _messageKeys[message.id]?.currentContext
          ?.findRenderObject();
      final rect = _rect(render);
      if (render == null ||
          rect == null ||
          !readableMessageRect(rect, viewport) ||
          !_imagesReady(render, message)) {
        continue;
      }
      candidates.add(message.id);
      _visibleSince.putIfAbsent(message.id, () => now);
    }
    _visibleSince.removeWhere((id, _) => !candidates.contains(id));
    final visible = candidates.where((id) => now - _visibleSince[id]! >= 350);
    unawaited(_reader.acknowledgeChat(widget.history.chatId, visible));
  }

  // Use one conventional lazy list: its min/max extents are the actual
  // boundaries, not two artificial half-viewports around a central sliver.
  List<int> _laidOutIndices() {
    final messages = widget.history.messages;
    return [
      for (var index = 0; index < messages.length; index++)
        if (_rect(
              _messageKeys[messages[index].id]?.currentContext
                  ?.findRenderObject(),
            ) !=
            null)
          index,
    ];
  }

  void _startPosition(String id, {required bool end, double offset = 0}) {
    _targetId = id;
    _targetOffset = offset;
    _targetEnd = end;
    _userScroll = false;
    _positioned = false;
    _positionFailed = false;
    _positionAttempts = 0;
    _seekLow = null;
    _seekHigh = null;
    _visibleSince.clear();
    _scrollRevision++;
    _setFollowEnd(false);
    _position();
  }

  void _position() {
    if (_positionPending || _positioned || _positionFailed) return;
    _positionPending = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _positionPending = false;
      if (!mounted || _positioned || _positionFailed || _userScroll) return;
      if (!_controller.hasClients ||
          !_controller.position.hasContentDimensions ||
          _controller.position.viewportDimension <= 0) {
        return;
      }
      final position = _controller.position;
      final messages = widget.history.messages;
      if (messages.isEmpty) return;
      final id = _targetEnd ? messages.last.id : _targetId;
      final index = messages.indexWhere((message) => message.id == id);
      if (index < 0) {
        setState(() => _positionFailed = true);
        return;
      }
      final min = position.minScrollExtent;
      final max = position.maxScrollExtent;
      final render = _messageKeys[id]?.currentContext?.findRenderObject();
      final rect = _rect(render);
      double target;
      if (_targetEnd) {
        target = max;
      } else if (rect != null && render != null) {
        target =
            (RenderAbstractViewport.of(render)
                        .getOffsetToReveal(render, 0)
                        .offset +
                    _targetOffset)
                .clamp(min, max)
                .toDouble();
      } else {
        // SliverList estimates total extent from materialized children. Seek
        // only until the target is materialized, then use its exact geometry.
        final indices = _laidOutIndices();
        if (indices.isNotEmpty && index < indices.first) {
          _seekHigh = position.pixels;
        } else if (indices.isNotEmpty && index > indices.last) {
          _seekLow = position.pixels;
        }
        final low = (_seekLow ?? min).clamp(min, max).toDouble();
        final high = (_seekHigh ?? max).clamp(min, max).toDouble();
        final estimate =
            min +
            (max - min + position.viewportDimension) * index / messages.length;
        target = _positionAttempts == 0 || low >= high
            ? estimate.clamp(min, max).toDouble()
            : (low + high) / 2;
      }
      final reached = (target - position.pixels).abs() <= 0.5 && rect != null;
      if (reached) {
        _positioned = true;
        _atEnd = _isAtEnd();
        _setFollowEnd(_atEnd);
        setState(() {});
        return;
      }
      if (++_positionAttempts > 32) {
        setState(() => _positionFailed = true);
        return;
      }
      _controller.jumpTo(target);
      _position();
      WidgetsBinding.instance.ensureVisualUpdate();
    });
  }

  void _latest() {
    final messages = widget.history.messages;
    if (messages.isEmpty) return;
    final first =
        _reader.state.snapshot?.dialogs[widget.history.chatId]?.firstMessageId;
    if (_atEnd && _unreadAbove && first != null) {
      setState(() => _startPosition(first, end: false));
    } else {
      setState(() => _startPosition(messages.last.id, end: true));
    }
  }

  Widget _item(BuildContext context, int index) {
    final message = widget.history.messages[index];
    final key = _messageKeys.putIfAbsent(
      message.id,
      () => GlobalKey<State<StatefulWidget>>(debugLabel: 'read-${message.id}'),
    );
    return KeyedSubtree(
      key: ValueKey(message.id),
      child: widget.history.itemBuilder(context, index, key),
    );
  }

  int? _childIndex(Key key) {
    if (key is! ValueKey<String>) return null;
    final index = widget.history.messages.indexWhere(
      (message) => message.id == key.value,
    );
    return index < 0 ? null : index;
  }

  @override
  Widget build(
    BuildContext context,
  ) => BlocBuilder<NotificationReadCubit, NotificationReadState>(
    bloc: _reader,
    builder: (context, state) {
      final messages = widget.history.messages;
      if (messages.isEmpty) return const SizedBox.shrink();
      final snapshot = state.snapshot;
      if (_targetId == null && snapshot == null && state.failure == null) {
        return const Center(child: CircularProgressIndicator());
      }
      if (_targetId == null ||
          !messages.any((message) => message.id == _targetId)) {
        final first = snapshot?.dialogs[widget.history.chatId]?.firstMessageId;
        final workspace = WorkspaceAccess.of(context);
        final anchor = !_workspacePositionUsed ? workspace?.view.anchor : null;
        final hasAnchor =
            anchor != null &&
            anchor.resourceId == widget.history.chatId &&
            messages.any((message) => message.id == anchor.itemId);
        if (!hasAnchor &&
            first != null &&
            !messages.any((message) => message.id == first)) {
          return const Center(child: CircularProgressIndicator());
        }
        _workspacePositionUsed = true;
        if (anchor != null &&
            anchor.resourceId == widget.history.chatId &&
            messages.any((message) => message.id == anchor.itemId)) {
          _startPosition(anchor.itemId, end: false, offset: anchor.offset);
        } else {
          _startPosition(first ?? messages.last.id, end: first == null);
        }
      }
      if (!_positioned && !_positionPending && !_positionFailed) {
        _position();
      }
      final count = snapshot?.dialogs[widget.history.chatId]?.count ?? 0;
      return Column(
        children: [
          Expanded(
            child: ClipRect(
              key: _viewportKey,
              child: NotificationListener<ScrollNotification>(
                onNotification: _onScroll,
                child: ListView.builder(
                  key: const ValueKey('conversation-messages'),
                  controller: _controller,
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: messages.length,
                  findChildIndexCallback: _childIndex,
                  addAutomaticKeepAlives: false,
                  itemBuilder: _item,
                ),
              ),
            ),
          ),
          if (_positioned && (!_atEnd || _unreadAbove))
            TextButton.icon(
              key: const ValueKey('conversation-latest'),
              onPressed: _latest,
              icon: Icon(
                _atEnd && _unreadAbove
                    ? Icons.arrow_upward
                    : Icons.arrow_downward,
              ),
              label: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Flexible(
                    child: Text(
                      _atEnd && _unreadAbove
                          ? firstUnreadMessageLabel(widget.history.language)
                          : latestMessageLabel(widget.history.language),
                    ),
                  ),
                  if (count > 0) ...[
                    const SizedBox(width: 8),
                    ReadCountBadge(
                      count: count,
                      language: widget.history.language,
                    ),
                  ],
                ],
              ),
            ),
          if (_positionFailed)
            TextButton(
              onPressed: () =>
                  setState(() => _startPosition(_targetId!, end: _targetEnd)),
              child: Text(
                widget.history.catalog.ui(widget.history.language, UiKey.retry),
              ),
            ),
          if (state.failure != null)
            TextButton(
              onPressed: () => _reader.refresh(),
              child: Text(
                widget.history.catalog.ui(widget.history.language, UiKey.retry),
              ),
            ),
        ],
      );
    },
  );

  @override
  void dispose() {
    stopRoutePolling();
    WidgetsBinding.instance.removeObserver(this);
    _controller.pinEnabled = true;
    unawaited(_reader.close());
    super.dispose();
  }
}
