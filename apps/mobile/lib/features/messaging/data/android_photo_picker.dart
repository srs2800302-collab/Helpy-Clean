import 'package:flutter/services.dart';
import 'package:fpdart/fpdart.dart';

import '../domain/conversation_repository.dart';

final class AndroidPhotoPicker implements PhotoPicker {
  const AndroidPhotoPicker({
    this.channel = const MethodChannel('org.helpy/photo-picker'),
  });
  final MethodChannel channel;

  @override
  Future<Either<ConversationFailure, SelectedPhoto?>> pick() async {
    await for (final item in pickMany(1)) {
      return item.map<SelectedPhoto?>((photo) => photo);
    }
    return const Right(null);
  }

  @override
  Stream<Either<ConversationFailure, SelectedPhoto>> pickMany(
    int limit,
  ) async* {
    if (limit <= 0) {
      yield const Left(ConversationFailure.invalidPhoto);
      return;
    }
    String? selectionId;
    try {
      final value = await channel.invokeMethod<Object?>('select', limit);
      if (value == null) return;
      if (value is Map<Object?, Object?> && value['id'] is String) {
        selectionId = value['id']! as String;
      }
      if (value is! Map<Object?, Object?> ||
          value.length != 2 ||
          selectionId == null ||
          selectionId.isEmpty ||
          value['count'] is! int) {
        yield const Left(ConversationFailure.invalidPhoto);
        return;
      }
      final count = value['count']! as int;
      if (count <= 0 || count > limit) {
        yield const Left(ConversationFailure.invalidPhoto);
        return;
      }
      for (var index = 0; index < count; index++) {
        final photo = await channel.invokeMethod<Object?>('read', selectionId);
        if (photo is! Map<Object?, Object?> ||
            photo.length != 2 ||
            photo['bytes'] is! Uint8List ||
            ![
              'image/jpeg',
              'image/png',
              'image/webp',
            ].contains(photo['mime'])) {
          yield const Left(ConversationFailure.invalidPhoto);
          return;
        }
        final bytes = photo['bytes']! as Uint8List;
        if (bytes.isEmpty || bytes.length > 10485760) {
          yield const Left(ConversationFailure.invalidPhoto);
          return;
        }
        yield Right(
          SelectedPhoto(Uint8List.fromList(bytes), photo['mime']! as String),
        );
      }
    } on PlatformException catch (error) {
      yield Left(
        error.code == 'PhotoPickerInvalidPhoto'
            ? ConversationFailure.invalidPhoto
            : ConversationFailure.unavailable,
      );
    } on MissingPluginException {
      yield const Left(ConversationFailure.unavailable);
    } finally {
      if (selectionId != null) {
        try {
          await channel.invokeMethod<void>('release', selectionId);
        } on PlatformException {
          // The activity may have been detached. No persistent URI grant exists.
        } on MissingPluginException {
          // The engine has gone away; the native selection is not persisted.
        }
      }
    }
  }
}
