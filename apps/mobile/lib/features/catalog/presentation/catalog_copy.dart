import 'package:helpy_contracts/helpy_contracts.dart';

/// The shared catalog remains the only source of static interface text.
final class CatalogCopy {
  const CatalogCopy(this.t);

  final String Function(UiKey) t;

  String get settings => t(UiKey.settings);
  String get openJobs => t(UiKey.openJobs);
  String get workRules => t(UiKey.workRules);
  String get generalRules => t(UiKey.generalRules);
  String get serviceInformation => t(UiKey.serviceInformation);
  String get submitOrder => t(UiKey.postOrder);
  String get noOptions => t(UiKey.noOptions);
  String get requiredField => t(UiKey.requiredField);
  String get photos => t(UiKey.photos);
  String requiredPhotos(int count) => '${t(UiKey.requiredPhotos)}: $count';
  String morePhotos(int count) => '${t(UiKey.morePhotos)} ($count)';

  String photoQuantity(int minimum, int? maximum) {
    final lower = '${t(UiKey.minimum)}: $minimum';
    return maximum == null ? lower : '$lower · ${t(UiKey.maximum)}: $maximum';
  }
}
