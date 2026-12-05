import 'dart:typed_data';

/// Match the authenticated endpoint's bounded format checks.
String? remoteImageMime(Uint8List bytes) {
  if (bytes.length < 64 || bytes.length > 1500000) return null;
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
