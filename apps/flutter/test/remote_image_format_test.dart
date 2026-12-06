import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/ui/remote_image_format.dart';

void main() {
  test('detects PNG and JPEG by content, not filename', () {
    final png = Uint8List(64)..setRange(0, 8, [137,80,78,71,13,10,26,10]);
    final jpg = Uint8List(64)..setRange(0, 2, [255,216])
      ..setRange(62, 64, [255,217]);
    expect(remoteImageMime(png), 'image/png');
    expect(remoteImageMime(jpg), 'image/jpeg');
    jpg[63] = 0;
    expect(remoteImageMime(jpg), isNull);
    expect(remoteImageMime(Uint8List(63)), isNull);
    expect(remoteImageMime(Uint8List(25000001)), isNull);
  });
}
