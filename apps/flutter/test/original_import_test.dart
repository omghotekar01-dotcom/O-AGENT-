import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/original_import.dart';

void main(){
  Uint8List data(Object value)=>Uint8List.fromList(utf8.encode(jsonEncode(value)));
  test('ChatGPT imports only the selected branch, preserving project and identity',(){
    final row={'conversation_id':'id1','project_name':'NEXORA','title':'Design',
      'current_node':'response','mapping':{
        'user':{'message':{'author':{'role':'user'},'content':{'parts':['नमस्कार']}}},
        'hidden':{'parent':'user','message':{'author':{'role':'assistant'},'channel':'analysis','content':{'parts':['hidden']}}},
        'other':{'parent':'user','message':{'author':{'role':'assistant'},'content':{'parts':['wrong branch']}}},
        'response':{'parent':'hidden','message':{'author':{'role':'assistant'},'content':{'parts':['Hello']}}}
      }};
    final result=readOriginals(data([row,row])).single;
    expect(result['project'],'NEXORA');
    expect(result['id'],'id1');
    expect(result['messages'],[{'role':'user','text':'नमस्कार'},{'role':'assistant','text':'Hello'}]);
  });
  test('Claude and Gemini keep distinct IDs and never infer missing responses',(){
    final rows=readOriginals(data([
      {'uuid':'same','name':'Topic','project_uuid':'project-1','chat_messages':[
        {'sender':'human','text':'Hi'},
        {'sender':'assistant','content':[{'type':'thinking','text':'hidden'},{'type':'text','text':'OK'}]},
      ]},
      {'id':'same','header':'Gemini Apps','time':'2026-01-01T00:00:00Z','title':'Prompted Hello'}
    ]));
    expect(rows.length,2);
    expect(rows.first['project'],'project-1');
    expect(rows.first['messages'].last['text'],'OK');
    expect(rows.last['messages'],[{'role':'user','text':'Hello'}]);
  });
  test('unrelated exports are rejected',(){
    expect(()=>readOriginals(data([{'id':'abc','password':'ignored'}])),throwsFormatException);
  });
}
