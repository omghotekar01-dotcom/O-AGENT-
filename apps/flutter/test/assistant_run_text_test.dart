import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/ui/floating_ai_assistant.dart';
void main(){
  test('assistant shows only actual result text for a completed run',(){
    expect(assistantRunText({'status':'completed','result':{'response':'Actual answer'}}),'Actual answer');
    expect(assistantRunText({'status':'running','result':{'response':'Premature'}}),isNot(contains('Premature')));
    expect(assistantRunText({'status':'waiting_for_approval'}),contains('approval'));
    expect(assistantRunText({'status':'needs_recovery'}),contains('no automatic replay'));
  });
}
