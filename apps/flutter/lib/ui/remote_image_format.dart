import 'dart:typed_data';
import 'dart:math' as math;
import 'dart:ui' as ui;

const remoteImageMaxBytes = 25000000;
const remoteImageMaxPixels = 25000000;

/// Match the authenticated endpoint's bounded format checks.
String? remoteImageMime(Uint8List bytes) {
  if (bytes.length < 64 || bytes.length > remoteImageMaxBytes) return null;
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (List.generate(8, (i) => bytes[i] == png[i]).every((v) => v)) {
    return 'image/png';
  }
  if (bytes[0] == 255 && bytes[1] == 216 &&
      bytes[bytes.length - 2] == 255 && bytes.last == 217) {
    return 'image/jpeg';
  }
  return null;
}

class PreparedRemoteImage {
  const PreparedRemoteImage(this.bytes, this.mime, {required this.optimized});
  final Uint8List bytes;
  final String mime;
  final bool optimized;
}

/// Keep valid PNG/JPEG originals where safe. Other platform-decodable formats
/// and oversize dimensions become bounded PNG; no image leaves this device
/// until the owner confirms the transfer.
Future<PreparedRemoteImage> prepareRemoteImage(Uint8List bytes,
    {bool optimize = false}) async {
  if (bytes.length < 64 || bytes.length > remoteImageMaxBytes) {
    throw const FormatException('Choose an image of 25 MB or less.');
  }
  final buffer = await ui.ImmutableBuffer.fromUint8List(bytes);
  ui.ImageDescriptor? descriptor;
  try {
    final source = await ui.ImageDescriptor.encoded(buffer);
    descriptor = source;
    final w = source.width, h = source.height;
    if (w < 1 || h < 1 || w * h > 100000000 || w > 20000 || h > 20000) {
      throw const FormatException('Image dimensions are too large to safely decode.');
    }
    final mime = remoteImageMime(bytes);
    if (!optimize && mime != null && w <= 8192 && h <= 8192 &&
        w * h <= remoteImageMaxPixels) {
      return PreparedRemoteImage(bytes, mime, optimized: false);
    }
    final scale = math.min(1.0, 2048 / math.max(w, h));
    final codec = await source.instantiateCodec(
      targetWidth: math.max(1, (w * scale).round()),
      targetHeight: math.max(1, (h * scale).round()));
    try {
      final frame = await codec.getNextFrame();
      try {
        final data = await frame.image.toByteData(format: ui.ImageByteFormat.png);
        if (data == null || data.lengthInBytes > remoteImageMaxBytes) {
          throw const FormatException('Unable to convert image within the limit.');
        }
        return PreparedRemoteImage(
          data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
          'image/png', optimized: true);
      } finally { frame.image.dispose(); }
    } finally { codec.dispose(); }
  } finally {
    descriptor?.dispose();
    buffer.dispose();
  }
}
