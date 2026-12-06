import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/assistant_planner.dart';

void main(){
  test('model may propose only two or three distinct catalog destinations',(){
    final valid=parseAssistantProposal('{"steps":[{"slot":1,"prompt":"Review code"},{"slot":2,"prompt":"Check tests"}]}',2);
    expect(valid.map((s)=>s.slot),[1,2]);
    expect(valid.first.prompt,'Review code');
    for(final raw in [
      '{"steps":[{"slot":1,"prompt":"a"},{"slot":1,"prompt":"b"}]}',
      '{"steps":[{"slot":1,"prompt":"a"},{"slot":3,"prompt":"b"}]}',
      '{"steps":[{"slot":1,"prompt":"a","mode":"write"},{"slot":2,"prompt":"b"}]}',
      '{"steps":[{"slot":1,"prompt":"a"}]}',
      '{"steps":[{"slot":1,"prompt":""},{"slot":2,"prompt":"b"}]}',
      '{"steps":[{"slot":1,"prompt":"a"},{"slot":2,"prompt":"b"}],"execute":true}',
    ]){
      expect(()=>parseAssistantProposal(raw,2),throwsFormatException);
    }
  });
  test('planner receives bounded numbered labels and JSON-encoded goal',(){
    final prompt=assistantPlanningPrompt('Review "project"',['Claude','Codex']);
    expect(prompt,contains('"slot":1'));
    expect(prompt,contains('read-only'));
    expect(prompt,contains(r'Review \"project\"'));
    expect(()=>assistantPlanningPrompt('Goal',['Only one']),throwsFormatException);
  });
}
