import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import 'design/helpy_theme.dart';

class PhotoThumbnail extends StatefulWidget {
  const PhotoThumbnail({
    required this.bytes,
    required this.load,
    required this.open,
    required this.label,
    required this.retryLabel,
    this.failed = false,
    this.loading = false,
    this.remove,
    super.key,
  });
  final Uint8List? bytes;
  final VoidCallback load, open;
  final VoidCallback? remove;
  final String label, retryLabel;
  final bool failed, loading;
  @override
  State<PhotoThumbnail> createState() => _PhotoThumbnailState();
}

class _PhotoThumbnailState extends State<PhotoThumbnail> {
  @override
  void didUpdateWidget(covariant PhotoThumbnail oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.bytes != null && oldWidget.bytes != widget.bytes) {
      MemoryImage(oldWidget.bytes!).evict();
    }
  }

  @override
  void dispose() {
    if (widget.bytes != null) MemoryImage(widget.bytes!).evict();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && widget.bytes == null && !widget.failed) widget.load();
    });
  }

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: 104,
    child: Stack(
      fit: StackFit.expand,
      children: [
        if (widget.bytes != null)
          Semantics(
            label: widget.label,
            button: true,
            child: InkWell(
              onTap: widget.open,
              child: Image.memory(
                widget.bytes!,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => IconButton(
                  tooltip: widget.retryLabel,
                  onPressed: widget.load,
                  icon: const Icon(Icons.refresh),
                ),
              ),
            ),
          )
        else if (widget.failed)
          IconButton(
            tooltip: widget.retryLabel,
            onPressed: widget.load,
            icon: const Icon(Icons.refresh),
          )
        else if (widget.loading)
          const Center(child: CircularProgressIndicator())
        else
          IconButton(
            tooltip: widget.retryLabel,
            onPressed: widget.load,
            icon: const Icon(Icons.refresh),
          ),
        if (widget.remove != null)
          Positioned(
            top: 0,
            right: 0,
            child: IconButton.filled(
              style: HelpyDesign.filledIcon(),
              onPressed: widget.remove,
              icon: const Icon(Icons.close),
              tooltip: MaterialLocalizations.of(context).deleteButtonTooltip,
            ),
          ),
      ],
    ),
  );
}
