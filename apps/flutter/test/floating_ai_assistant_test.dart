import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/ui/floating_ai_assistant.dart';

void main(){
  final now=DateTime.utc(2026,12,5,12);
  final pc=<String,dynamic>{'id':'pc','name':'Owner laptop',
    'last_seen_at':now.toIso8601String(),'revoked_at':null,
    'workspace_root':'/project',
    'capabilities':['codex_cli_turn','local_ai_turn','claude_agent_turn']};
  final session=<String,dynamic>{'deviceId':'pc','sessionId':'codex-session-123',
    'cwd':'/project','syncedAt':now.toIso8601String()};
  List<AssistantTarget> targets({bool authorized=true,
      List<Map<String,dynamic>>? devices,List<Map<String,dynamic>>? sessions}) =>
    buildAssistantTargets(authorized:authorized,devices:devices??[pc],
      codexSessions:sessions??[session],sdkSessions:[],now:now);
  test('assistant routes only to genuine enrolled targets and fresh sessions',(){
    final list=targets(sessions:[session,session,{...session,'deviceId':'other'}]);
    expect(list.where((t)=>t.kind=='local_ai_turn').length,1);
    expect(list.where((t)=>t.kind=='codex_cli_turn').length,1);
    expect(list.where((t)=>t.kind=='copilot_sdk_turn'),isEmpty);
    expect(list.singleWhere((t)=>t.kind=='codex_cli_turn').session!['sessionId'],
      'codex-session-123');
  });
  test('viewer, revoked or offline worker and stale session cannot route work',(){
    expect(targets(authorized:false),isEmpty);
    expect(targets(devices:[{...pc,'revoked_at':now.toIso8601String()}]),isEmpty);
    expect(targets(devices:[{...pc,'last_seen_at':now.subtract(const Duration(minutes:5)).toIso8601String()}]),isEmpty);
    expect(targets(sessions:[{...session,'syncedAt':now.subtract(const Duration(minutes:6)).toIso8601String()}])
      .where((t)=>t.kind=='codex_cli_turn'),isEmpty);
  });
}
