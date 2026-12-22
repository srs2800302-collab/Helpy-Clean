import 'package:fpdart/fpdart.dart';

enum AddressFailure {
  denied,
  network,
  timeout,
  unavailable,
  invalid,
  conflict,
  unknownOutcome,
  storage,
}

final class GeographicPoint {
  const GeographicPoint(this.latitude, this.longitude);
  final double latitude;
  final double longitude;
  bool get valid =>
      latitude.isFinite &&
      longitude.isFinite &&
      latitude.abs() <= 90 &&
      longitude.abs() <= 180;
  bool matches(GeographicPoint? other) =>
      latitude == other?.latitude && longitude == other?.longitude;
}

String addressLanguage(String locale) => locale == 'th' ? 'th' : 'en';

String comparableAddress(String value) =>
    value.trim().toLowerCase().replaceAll(RegExp(r'[\s,;]+'), ' ');

bool matchesManualAddress(String manual, String verified) {
  final wanted = comparableAddress(manual);
  if (wanted.isEmpty) return false;
  final parts = verified.split(',');
  return List.generate(
    parts.length,
    (i) => parts.take(i + 1).join(','),
  ).any((prefix) => comparableAddress(prefix) == wanted);
}

typedef ManualPlace = ({String street, String building});

String manualPlaceQuery(ManualPlace input) =>
    [input.street, input.building].where((part) => part.isNotEmpty).join(', ');

bool matchesManualPlace(ManualPlace input, PlaceResult place) {
  if (!place.point.valid || place.publicAddress.trim().isEmpty) return false;
  final verified = place.verifiedInput;
  if (input.building.isNotEmpty) {
    if (place.building != null &&
        (input.street.isEmpty
            ? verified == SearchInputMatch.building
            : verified == SearchInputMatch.streetAndBuilding)) {
      return true;
    }
  } else if (input.street.isNotEmpty && verified != null) {
    return true;
  }
  final building = comparableAddress(place.building ?? '');
  if (input.building.isNotEmpty &&
      comparableAddress(input.building) != building) {
    return false;
  }
  return input.street.isEmpty
      ? input.building.isNotEmpty
      : matchesManualAddress(input.street, place.publicAddress) ||
            input.building.isEmpty &&
                comparableAddress(input.street) == building;
}

enum SearchInputMatch { street, building, streetAndBuilding }

final class PlaceResult {
  const PlaceResult(
    this.point,
    this.publicAddress, {
    this.building,
    this.locale,
    this.verifiedInput,
  });
  final GeographicPoint point;
  final String publicAddress;
  final String? building;
  final String? locale;
  // Only meaningful for the immediate response to this exact search input.
  final SearchInputMatch? verifiedInput;
}

abstract interface class PlaceSearchRepository {
  Future<Either<AddressFailure, PlaceResult>> search(
    String jobId,
    String text,
    String locale,
  );
}

abstract interface class LocationPort {
  Future<Either<AddressFailure, GeographicPoint>> current();
}

final class MapTiles {
  const MapTiles({
    required this.urlTemplate,
    required this.attribution,
    required this.attributionUrl,
    required this.userAgent,
    required this.initialCenter,
    required this.initialZoom,
  });
  final String urlTemplate;
  final String attribution;
  final String attributionUrl;
  final String userAgent;
  final GeographicPoint initialCenter;
  final double initialZoom;
}

final class AddressInput {
  const AddressInput({
    required this.publicAddress,
    this.building = '',
    this.floor = '',
    this.unit = '',
    this.legacyAddress = '',
    this.point,
    this.publicAutomatic = false,
    this.buildingAutomatic = false,
    this.geocodingLanguage,
  });
  final String publicAddress;
  final String building;
  final String floor;
  final String unit;
  final String legacyAddress;
  final GeographicPoint? point;
  final bool publicAutomatic, buildingAutomatic;
  final String? geocodingLanguage;
  bool get validForConfirmation {
    final fields = [publicAddress, building, floor, unit, legacyAddress];
    final coordinate = point;
    return publicAddress.trim().isNotEmpty &&
        fields.every(
          (field) => field.length <= 240 && !field.contains(RegExp(r'[\r\n]')),
        ) &&
        coordinate?.valid == true;
  }

  bool sameAs(AddressInput other) =>
      publicAddress == other.publicAddress &&
      building == other.building &&
      floor == other.floor &&
      unit == other.unit &&
      legacyAddress == other.legacyAddress &&
      point?.latitude == other.point?.latitude &&
      point?.longitude == other.point?.longitude;
  AddressInput copyWith({
    String? publicAddress,
    String? building,
    String? floor,
    String? unit,
    String? legacyAddress,
    GeographicPoint? point,
    bool removePoint = false,
    bool? publicAutomatic,
    bool? buildingAutomatic,
    String? geocodingLanguage,
  }) => AddressInput(
    publicAddress: publicAddress ?? this.publicAddress,
    building: building ?? this.building,
    floor: floor ?? this.floor,
    unit: unit ?? this.unit,
    legacyAddress: legacyAddress ?? this.legacyAddress,
    point: removePoint ? null : point ?? this.point,
    publicAutomatic: !removePoint && (publicAutomatic ?? this.publicAutomatic),
    buildingAutomatic:
        !removePoint && (buildingAutomatic ?? this.buildingAutomatic),
    geocodingLanguage: removePoint
        ? null
        : geocodingLanguage ?? this.geocodingLanguage,
  );

  AddressInput withProvenanceFrom(AddressInput source) {
    final samePoint =
        point?.latitude == source.point?.latitude &&
        point?.longitude == source.point?.longitude;
    return copyWith(
      publicAutomatic:
          samePoint &&
          publicAddress == source.publicAddress &&
          source.publicAutomatic,
      buildingAutomatic:
          samePoint && building == source.building && source.buildingAutomatic,
      geocodingLanguage: samePoint ? source.geocodingLanguage : null,
    );
  }
}

final class JobAddress {
  const JobAddress({
    required this.jobId,
    required this.canEdit,
    required this.input,
    required this.fullAddress,
    this.tiles,
  });
  final String jobId;
  final bool canEdit;
  final AddressInput input;
  final String? fullAddress;
  final MapTiles? tiles;
}

/// Immutable address facts observed when editing began. Unrelated draft
/// fields may advance independently; the address itself must still match.
final class AddressBaseline {
  const AddressBaseline(this.input, this.fullAddress);
  factory AddressBaseline.fromRecord(JobAddress record) =>
      AddressBaseline(record.input, record.fullAddress);
  final AddressInput input;
  final String? fullAddress;
  bool matches(JobAddress record) =>
      input.sameAs(record.input) && fullAddress == record.fullAddress;
}

final class AddressRecovery {
  const AddressRecovery(this.input, this.operationId, {this.baseline});
  final AddressInput input;
  final String? operationId;
  final AddressBaseline? baseline;
}

abstract interface class AddressRepository {
  Future<Either<AddressFailure, JobAddress>> read(String jobId);
  Future<Either<AddressFailure, JobAddress>> save(
    String jobId,
    AddressInput input,
    String operationId, {
    AddressBaseline? baseline,
    bool replay = false,
  });
  Future<Either<AddressFailure, PlaceResult>> reverse(
    String jobId,
    GeographicPoint point,
    String locale,
  );
  Future<Either<AddressFailure, AddressRecovery?>> recover(String jobId);
  Future<Either<AddressFailure, Unit>> checkpoint(
    String jobId,
    AddressInput input, {
    AddressBaseline? baseline,
  });
  String newOperationId();
}

abstract interface class AddressDraftRepository {
  Future<Either<AddressFailure, Unit>> discardDraft(String jobId);
}
