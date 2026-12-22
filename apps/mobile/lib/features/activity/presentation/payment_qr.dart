import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

const maxPaymentQrBytes = 196608;
const maxPaymentQrSide = 1024;

Future<Uint8List?> paymentQr(String? value) async {
  if (value == null ||
      value.length > 262166 ||
      !value.startsWith('data:image/png;base64,')) {
    return null;
  }
  try {
    final encoded = value.substring(22);
    final bytes = base64Decode(encoded);
    if (base64Encode(bytes) != encoded ||
        bytes.length < 57 ||
        bytes.length > maxPaymentQrBytes) {
      return null;
    }
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    for (var index = 0; index < signature.length; index++) {
      if (bytes[index] != signature[index]) return null;
    }
    final view = ByteData.sublistView(bytes);
    var width = 0, color = -1, depth = 0, palette = 0;
    var data = false, dataEnded = false, ended = false, transparency = false;
    for (var offset = 8; offset < bytes.length;) {
      if (offset + 12 > bytes.length) return null;
      final length = view.getUint32(offset), end = offset + 12 + length;
      if (end > bytes.length) return null;
      final type = String.fromCharCodes(bytes.sublist(offset + 4, offset + 8));
      if (!RegExp(r'^[A-Za-z]{4}$').hasMatch(type) ||
          type[2] != type[2].toUpperCase()) {
        return null;
      }
      var crc = 0xffffffff;
      for (var index = offset + 4; index < end - 4; index++) {
        crc ^= bytes[index];
        for (var bit = 0; bit < 8; bit++) {
          crc = crc & 1 == 1 ? 0xedb88320 ^ (crc >> 1) : crc >> 1;
        }
      }
      if (((crc ^ 0xffffffff) & 0xffffffff) != view.getUint32(end - 4)) {
        return null;
      }
      final start = offset + 8;
      if (type == 'IHDR') {
        if (offset != 8 || length != 13) return null;
        width = view.getUint32(start);
        depth = bytes[start + 8];
        color = bytes[start + 9];
        final supported = [0, 3].contains(color)
            ? [1, 2, 4, 8].contains(depth)
            : [2, 4, 6].contains(color) && depth == 8;
        if (width < 1 ||
            width > maxPaymentQrSide ||
            view.getUint32(start + 4) != width ||
            !supported ||
            bytes[start + 10] != 0 ||
            bytes[start + 11] != 0 ||
            bytes[start + 12] != 0) {
          return null;
        }
      } else {
        if (width == 0) return null;
        if (type == 'IDAT') {
          if (dataEnded || color == 3 && palette == 0) return null;
          data = true;
        } else {
          if (data) dataEnded = true;
          if (type == 'PLTE') {
            if (palette != 0 ||
                data ||
                color == 0 ||
                color == 4 ||
                length == 0 ||
                length % 3 != 0 ||
                length > 768 ||
                color == 3 && length ~/ 3 > 1 << depth) {
              return null;
            }
            palette = length ~/ 3;
          } else if (type == 'IEND') {
            if (length != 0 || !data || end != bytes.length) return null;
            ended = true;
          } else if (type == 'tRNS') {
            if (transparency ||
                data ||
                !(color == 0
                    ? length == 2
                    : color == 2
                    ? length == 6
                    : color == 3 &&
                          palette > 0 &&
                          length > 0 &&
                          length <= palette)) {
              return null;
            }
            transparency = true;
          } else if (type == 'pHYs') {
            if (data || length != 9 || bytes[start + 8] > 1) return null;
          } else if (type == 'gAMA') {
            if (data || length != 4 || view.getUint32(start) == 0) return null;
          } else if (type == 'sRGB') {
            if (data || length != 1 || bytes[start] > 3) return null;
          } else if (type == 'cHRM') {
            if (data || length != 32) return null;
          } else {
            return null;
          }
        }
      }
      offset = end;
    }
    if (!ended) return null;
    final codec = await ui.instantiateImageCodec(bytes);
    try {
      if (codec.frameCount != 1) return null;
      final frame = await codec.getNextFrame();
      try {
        return frame.image.width == width && frame.image.height == width
            ? bytes
            : null;
      } finally {
        frame.image.dispose();
      }
    } finally {
      codec.dispose();
    }
  } on Object {
    return null;
  }
}
