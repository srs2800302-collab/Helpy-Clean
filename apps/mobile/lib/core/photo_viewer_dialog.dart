import 'dart:typed_data';

import 'package:flutter/painting.dart' as painting;
import 'package:flutter/services.dart' as services;
import 'package:material_ui/material_ui.dart';

/// The viewer owns presentation geometry only. Access, retries and removal
/// remain with the calling feature and are re-evaluated by its BlocBuilder.
class PhotoViewerDialog extends StatelessWidget {
  const PhotoViewerDialog({
    required this.bytes,
    required this.unavailable,
    required this.loadFailedLabel,
    required this.removeLabel,
    this.onRemove,
    super.key,
  });

  final Uint8List? bytes;
  final Widget unavailable;
  final String loadFailedLabel, removeLabel;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final current = bytes;
    final background = Theme.of(context).scaffoldBackgroundColor;
    final overlayStyle =
        ThemeData.estimateBrightnessForColor(background) == Brightness.dark
        ? services.SystemUiOverlayStyle.light
        : services.SystemUiOverlayStyle.dark;
    return AnnotatedRegion<services.SystemUiOverlayStyle>(
      value: overlayStyle.copyWith(
        statusBarColor: Colors.transparent,
        systemNavigationBarColor: Colors.transparent,
        systemNavigationBarDividerColor: Colors.transparent,
      ),
      child: Dialog.fullscreen(
        backgroundColor: background,
        child: ColoredBox(
          key: const ValueKey('photo-viewer-background'),
          color: background,
          child: current == null
              ? _PhotoStatus(
                  content: unavailable,
                  onRemove: onRemove,
                  removeLabel: removeLabel,
                )
              : _PhotoSurface(
                  key: ObjectKey(current),
                  bytes: current,
                  loadFailedLabel: loadFailedLabel,
                  removeLabel: removeLabel,
                  onRemove: onRemove,
                ),
        ),
      ),
    );
  }
}

const double _controlSize = 48;

ButtonStyle _controlStyle() => IconButton.styleFrom(
  backgroundColor: Colors.black.withValues(alpha: 0.60),
  foregroundColor: Colors.white,
  minimumSize: const Size.square(_controlSize),
  fixedSize: const Size.square(_controlSize),
  padding: EdgeInsets.zero,
  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
);

class _ViewerControls extends StatelessWidget {
  const _ViewerControls({required this.onRemove, required this.removeLabel});

  final VoidCallback? onRemove;
  final String removeLabel;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Stack(
      children: [
        Positioned(
          left: 8,
          top: 8,
          child: CloseButton(
            key: const ValueKey('photo-viewer-close'),
            style: _controlStyle(),
            color: Colors.white,
            onPressed: () => Navigator.of(context).pop(),
          ),
        ),
        if (onRemove != null)
          Positioned(
            right: 8,
            top: 8,
            child: IconButton(
              key: const ValueKey('photo-viewer-remove'),
              tooltip: removeLabel,
              style: _controlStyle(),
              icon: const Icon(Icons.delete_outline),
              onPressed: onRemove,
            ),
          ),
      ],
    ),
  );
}

class _PhotoStatus extends StatelessWidget {
  const _PhotoStatus({
    required this.content,
    required this.onRemove,
    required this.removeLabel,
  });
  final Widget content;
  final VoidCallback? onRemove;
  final String removeLabel;

  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(top: _controlSize + 16),
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: content,
            ),
          ),
        ),
      ),

      _ViewerControls(onRemove: onRemove, removeLabel: removeLabel),
    ],
  );
}

class _PhotoSurface extends StatefulWidget {
  const _PhotoSurface({
    required this.bytes,
    required this.loadFailedLabel,
    required this.removeLabel,
    required this.onRemove,
    super.key,
  });
  final Uint8List bytes;
  final String loadFailedLabel, removeLabel;
  final VoidCallback? onRemove;

  @override
  State<_PhotoSurface> createState() => _PhotoSurfaceState();
}

class _PhotoSurfaceState extends State<_PhotoSurface> {
  late final MemoryImage _provider = MemoryImage(widget.bytes);
  late final painting.ImageStreamListener _listener =
      painting.ImageStreamListener(_onImage, onError: _onError);
  painting.ImageStream? _stream;
  Size? _imageSize;
  bool _failed = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final stream = _provider.resolve(createLocalImageConfiguration(context));
    if (_stream?.key == stream.key) return;
    _stream?.removeListener(_listener);
    _stream = stream;
    stream.addListener(_listener);
  }

  void _onImage(painting.ImageInfo info, bool synchronousCall) {
    final size = Size(
      info.image.width.toDouble(),
      info.image.height.toDouble(),
    );
    info.dispose();
    if (mounted && (_imageSize != size || _failed)) {
      setState(() {
        _imageSize = size;
        _failed = false;
      });
    }
  }

  void _onError(Object error, StackTrace? stackTrace) {
    if (mounted && !_failed) {
      setState(() => _failed = true);
    }
  }

  @override
  void dispose() {
    _stream?.removeListener(_listener);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_failed) {
      return _PhotoStatus(
        content: Text(widget.loadFailedLabel),
        onRemove: widget.onRemove,
        removeLabel: widget.removeLabel,
      );
    }
    return LayoutBuilder(
      builder: (context, constraints) {
        final viewport = constraints.biggest;
        final imageSize = _imageSize;
        final fitted = imageSize == null
            ? viewport
            : painting
                  .applyBoxFit(BoxFit.contain, imageSize, viewport)
                  .destination;
        return _ZoomablePhoto(
          // Refit on a viewport change (rotation), retaining this image and
          // route rather than retaining obsolete pixel-space translations.
          key: ValueKey(viewport),
          photoRect: Alignment.center.inscribe(fitted, Offset.zero & viewport),
          provider: _provider,
          loadFailedLabel: widget.loadFailedLabel,
          onRemove: widget.onRemove,
          removeLabel: widget.removeLabel,
        );
      },
    );
  }
}

class _ZoomablePhoto extends StatefulWidget {
  const _ZoomablePhoto({
    required this.photoRect,
    required this.provider,
    required this.loadFailedLabel,
    required this.onRemove,
    required this.removeLabel,
    super.key,
  });
  final Rect photoRect;
  final MemoryImage provider;
  final String loadFailedLabel, removeLabel;
  final VoidCallback? onRemove;

  @override
  State<_ZoomablePhoto> createState() => _ZoomablePhotoState();
}

class _ZoomablePhotoState extends State<_ZoomablePhoto> {
  final _transform = TransformationController();

  @override
  void dispose() {
    _transform.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      InteractiveViewer(
        transformationController: _transform,
        minScale: 1,
        maxScale: 4,
        child: Stack(
          fit: StackFit.expand,
          children: [
            Positioned.fromRect(
              rect: widget.photoRect,
              child: Image(
                key: const ValueKey('photo-viewer-image'),
                image: widget.provider,
                fit: BoxFit.contain,
                errorBuilder: (_, _, _) =>
                    Center(child: Text(widget.loadFailedLabel)),
              ),
            ),
          ],
        ),
      ),
      _ViewerControls(
        onRemove: widget.onRemove,
        removeLabel: widget.removeLabel,
      ),
    ],
  );
}
