import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

/// Three-column source-photo gallery, reusable directly below a job scope.
/// The caller controls the available height; tiles are built on demand.
class PhotoTileGrid extends StatelessWidget {
  const PhotoTileGrid({
    required this.itemCount,
    required this.itemBuilder,
    required this.maxHeight,
    super.key,
  });

  final int itemCount;
  final IndexedWidgetBuilder itemBuilder;
  final double maxHeight;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      const spacing = 8.0;
      const columns = 3;
      // Match the established chat thumbnail size at comfortable widths.
      // Narrow layouts shrink all three tiles equally, never horizontally scroll.
      final width = math
          .min(constraints.maxWidth, 3 * 104.0 + 2 * spacing)
          .toDouble();
      if (itemCount == 0 || width <= 2 * spacing || maxHeight <= 0) {
        return const SizedBox.shrink();
      }
      final tile = (width - 2 * spacing) / columns;
      final rows = (itemCount + columns - 1) ~/ columns;
      final height = math
          .min(maxHeight, rows * tile + (rows - 1) * spacing)
          .toDouble();
      return Align(
        alignment: AlignmentDirectional.topStart,
        child: SizedBox(
          width: width,
          height: height,
          child: NotificationListener<ScrollNotification>(
            // Scrolling source photos must not initiate the chat's refresh.
            onNotification: (_) => true,
            child: GridView.builder(
              primary: false,
              padding: EdgeInsets.zero,
              scrollDirection: Axis.vertical,
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: columns,
                mainAxisSpacing: spacing,
                crossAxisSpacing: spacing,
              ),
              itemCount: itemCount,
              itemBuilder: itemBuilder,
            ),
          ),
        ),
      );
    },
  );
}
