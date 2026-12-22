import 'package:material_ui/material_ui.dart';

/// Keeps the end of a read list anchored when translation, new data or the
/// keyboard changes its extent. Other positions retain their existing offset.
class AnchoredScrollController extends ScrollController {
  AnchoredScrollController({this.pinEmpty = false});
  final bool pinEmpty;
  bool pinEnabled = true;
  @override
  ScrollPosition createScrollPosition(
    ScrollPhysics physics,
    ScrollContext context,
    ScrollPosition? oldPosition,
  ) => _AnchoredPosition(
    physics: physics,
    context: context,
    oldPosition: oldPosition,
    initialPixels: initialScrollOffset,
    keepScrollOffset: keepScrollOffset,
    pinEmpty: pinEmpty,
    canPin: () => pinEnabled,
  );
}

class _AnchoredPosition extends ScrollPositionWithSingleContext {
  _AnchoredPosition({
    required super.physics,
    required super.context,
    super.oldPosition,
    super.initialPixels,
    super.keepScrollOffset,
    required this.pinEmpty,
    required this.canPin,
  });
  final bool pinEmpty;
  final bool Function() canPin;

  bool _pinnedToEnd = false;
  @override
  bool applyContentDimensions(double minScrollExtent, double maxScrollExtent) {
    var corrected = false;
    if (!canPin()) _pinnedToEnd = false;
    if (hasContentDimensions && canPin()) {
      final atEnd = (pixels - this.maxScrollExtent).abs() < 0.5;
      if (!atEnd) _pinnedToEnd = false;
      if (atEnd && (pinEmpty || this.maxScrollExtent > minScrollExtent)) {
        _pinnedToEnd = true;
      }
      if (_pinnedToEnd && atEnd && maxScrollExtent != this.maxScrollExtent) {
        if (pixels != maxScrollExtent) {
          correctPixels(maxScrollExtent);
          corrected = true;
        }
      }
    }
    final accepted = super.applyContentDimensions(
      minScrollExtent,
      maxScrollExtent,
    );
    // correctPixels does not notify the viewport. A changed offset requires
    // another layout even if the base implementation accepted the dimensions.
    return accepted && !corrected;
  }
}
