import 'dart:async';

import 'package:flutter/foundation.dart' as foundation;
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:helpy_contracts/helpy_contracts.dart';
import 'package:material_ui/material_ui.dart';

import '../../localization/language_cubit.dart';
import 'session_cubit.dart';

class SessionLifecycle extends StatefulWidget {
  const SessionLifecycle({
    required this.sessions,
    required this.child,
    required this.catalog,
    this.restoreOnStart = false,
    super.key,
  });
  final SessionCubit sessions;
  final Widget child;
  final FoundationCatalog catalog;
  final bool restoreOnStart;
  @override
  State<SessionLifecycle> createState() => _SessionLifecycleState();
}

class _SessionLifecycleState extends State<SessionLifecycle>
    with WidgetsBindingObserver {
  bool _paused = false;
  late bool _starting;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _starting = widget.restoreOnStart;
    if (_starting) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_restoreInitialSession());
      });
    }
  }

  Future<void> _restoreInitialSession() async {
    final watch = Stopwatch()..start();
    if (foundation.kDebugMode) {
      foundation.debugPrint('HELPY_STARTUP first_frame_built');
    }
    await widget.sessions.restore();
    if (!mounted) return;
    if (foundation.kDebugMode) {
      foundation.debugPrint(
        'HELPY_STARTUP session_restore_finished '
        'elapsed_ms=${watch.elapsedMilliseconds} '
        'failed=${widget.sessions.state.failure != null}',
      );
    }
    setState(() => _starting = false);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) setState(() => _paused = true);
    if (state == AppLifecycleState.resumed && _paused) {
      if (!_starting) unawaited(widget.sessions.revalidate());
      setState(() => _paused = false);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Do not mount routes (or trigger the lazy catalogue provider) while the
    // session repository is changing the shared transport generation.
    if (_starting) {
      return Material(
        color: Theme.of(context).colorScheme.surface,
        child: const Center(child: CircularProgressIndicator()),
      );
    }
    return BlocBuilder<SessionCubit, SessionState>(
      bloc: widget.sessions,
      builder: (context, state) {
        final guarded =
            state.busy ||
            state.identity != null && (_paused || state.failure != null);
        final language = context.watch<LanguageCubit>().state.language;
        String t(UiKey key) => widget.catalog.ui(language, key);
        return Stack(
          fit: StackFit.expand,
          children: [
            ExcludeSemantics(
              excluding: guarded,
              child: IgnorePointer(
                ignoring: guarded,
                child: Opacity(opacity: guarded ? 0 : 1, child: widget.child),
              ),
            ),
            if (guarded)
              Material(
                child: Center(
                  child: state.failure == null
                      ? const CircularProgressIndicator()
                      : Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(t(UiKey.loadFailed)),
                            TextButton(
                              onPressed: widget.sessions.revalidate,
                              child: Text(t(UiKey.retry)),
                            ),
                            TextButton(
                              onPressed: widget.sessions.signOut,
                              child: Text(t(UiKey.disconnect)),
                            ),
                          ],
                        ),
                ),
              ),
          ],
        );
      },
    );
  }
}
