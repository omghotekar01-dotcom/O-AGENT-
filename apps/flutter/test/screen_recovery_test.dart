import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/screen_recovery.dart';
void main(){
  testWidgets('only a new frame extends the display deadline', (tester) async {
    final deadline = FrameDeadline();
    var stalls = 0;
    deadline.received(() => stalls++);
    await tester.pump(const Duration(seconds: 3));
    deadline.received(() => stalls++);
    await tester.pump(const Duration(seconds: 3));
    expect(stalls, 0);
    await tester.pump(const Duration(seconds: 1));
    expect(stalls, 1);
    deadline.received(() => stalls++);
    deadline.cancel();
    await tester.pump(const Duration(seconds: 5));
    expect(stalls, 1);
  });
  test('capture identity resets the viewer even when frame sequence repeats',(){
    expect(screenSessionChanged({'captureId':'old','frameSequence':1},
      {'captureId':'new','frameSequence':1}),isTrue);
    expect(screenSessionChanged({'captureId':'same'},{'captureId':'same'}),isFalse);
    expect(screenSessionChanged({'startedAt':'old'},{'startedAt':'new'}),isTrue);
  });
  test('expired and stale share have different recovery instructions',(){
    expect(screenWaitMessage({'reason':'expired'}),contains('expired'));
    expect(screenWaitMessage({'reason':'stale_frame'}),contains('Retrying'));
    expect(screenWaitMessage({'reason':'stopped'}),contains('stopped'));
  });
}
