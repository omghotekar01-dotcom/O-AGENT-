import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/screen_recovery.dart';
void main(){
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
