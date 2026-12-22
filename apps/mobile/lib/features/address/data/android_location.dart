import 'package:flutter/services.dart';
import 'package:fpdart/fpdart.dart';

import '../domain/address_repository.dart';

final class AndroidLocation implements LocationPort {
  const AndroidLocation({
    this.channel = const MethodChannel('org.helpy/location'),
  });
  final MethodChannel channel;
  @override
  Future<Either<AddressFailure, GeographicPoint>> current() async {
    try {
      final result = await channel.invokeMapMethod<String, num>('current');
      final latitude = result?['latitude']?.toDouble(),
          longitude = result?['longitude']?.toDouble();
      if (latitude == null ||
          longitude == null ||
          !latitude.isFinite ||
          !longitude.isFinite ||
          latitude.abs() > 90 ||
          longitude.abs() > 180) {
        return const Left(AddressFailure.unavailable);
      }
      return Right(GeographicPoint(latitude, longitude));
    } on PlatformException {
      return const Left(AddressFailure.unavailable);
    } on MissingPluginException {
      return const Left(AddressFailure.unavailable);
    }
  }
}
