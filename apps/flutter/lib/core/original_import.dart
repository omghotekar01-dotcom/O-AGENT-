import 'dart:convert';
import 'dart:typed_data';
import 'package:archive/archive.dart';
import 'chatgpt_history.dart';

typedef RecordMap = Map<String,dynamic>;
String _str(dynamic v) => v is String ? v.trim() : '';
List<dynamic> _list(dynamic v) => v is List ? v : const [];
String _body(dynamic content) => _list(content).whereType<Map>()
    .where((p)=>p['type']=='text').map((p)=>_str(p['text'])).join('\n').trim();

/// Decode only explicitly selected conversation and project files, in memory.
/// A Gemini activity event is one activity entry, never an inferred chat pair.
List<RecordMap> readOriginals(Uint8List bytes){
  const cap=64*1024*1024;
  if(bytes.length>cap)throw const FormatException('Archive exceeds 64 MB');
  final projects=<String,String>{};
  final records=<Map>[];
  void parse(String name,List<int> data){
    final decoded=jsonDecode(utf8.decode(data));
    final rows=_list(decoded is Map ? decoded['conversations'] : decoded).whereType<Map>();
    if(name=='projects.json'){
      for(final p in rows){
        final id=_str(p['id']??p['uuid']??p['gizmo_id']);
        final title=_str(p['name']??p['title']);
        if(id.isNotEmpty&&title.isNotEmpty)projects[id]=title;
      }
    }else{records.addAll(rows);}
  }
  if(bytes.length>3&&bytes[0]==80&&bytes[1]==75){
    final zip=ZipDecoder().decodeBytes(bytes,verify:false);
    var total=0;
    for(final file in zip.files){
      final name=file.name.split('/').last.toLowerCase();
      if(!file.isFile||!RegExp(r'^(conversations([-_]\d+)?|projects|myactivity)\.json$').hasMatch(name))continue;
      total+=file.size;
      if(file.size<0||total>cap)throw const FormatException('Extracted data exceeds 64 MB');
      final data=file.readBytes();
      if(data==null||data.length!=file.size)throw const FormatException('Incomplete export');
      parse(name,data);
    }
  }else{parse('conversations.json',bytes);}
  final result=<String,RecordMap>{};
  for(final row in records){
    var id=_str(row['id']??row['conversation_id']??row['uuid']);
    var title=_str(row['title']??row['name']);
    final project=row['project'];
    final pid=_str(row['project_id']??row['project_uuid']??row['gizmo_id']??
      (project is Map?project['uuid']??project['id']:null));
    var group=_str(row['project_name']??(project is Map?project['name']:project));
    if(group.isEmpty)group=projects[pid]??pid;
    final messages=<RecordMap>[];
    String provider;
    DateTime? updated;
    if(row['mapping'] is Map && id.isNotEmpty){
      provider='ChatGPT';
      final chat=parseChatGptExport(jsonEncode([{...row,'id':id}])).single;
      updated=chat.updatedAt;
      messages.addAll(chat.messages.map((m)=>{'role':m.role,'text':m.text}));
    }else if(row['chat_messages'] is List && id.isNotEmpty){
      provider='Claude';
      updated=DateTime.tryParse(_str(row['updated_at']??row['created_at']));
      for(final m in _list(row['chat_messages']).whereType<Map>()){
        if(!['human','assistant'].contains(m['sender']))continue;
        final body=_str(m['text']).isEmpty?_body(m['content']):_str(m['text']);
        if(body.isNotEmpty)messages.add({'role':m['sender']=='human'?'user':'assistant','text':body});
      }
    }else if(_str(row['header']).toLowerCase().contains('gemini')&&title.isNotEmpty){
      provider='Gemini';
      updated=DateTime.tryParse(_str(row['time']));
      if(updated==null||!title.startsWith('Prompted '))continue;
      if(id.isEmpty)id=updated.toUtc().toIso8601String();
      messages.add({'role':'user','text':title.substring(9)});
      if(title.length>150)title=title.substring(0,150);
    }else{continue;}
    if(messages.isEmpty)continue;
    final key=provider+'|'+id;
    final timestamp=updated?.toUtc().toIso8601String();
    final previous=result[key]?['updatedAt'];
    if(previous is String&&previous.compareTo(timestamp??'')>0)continue;
    result[key]={'provider':provider,'id':id,'title':title.isEmpty?'Untitled':title,
      'project':group,'updatedAt':timestamp,'messages':messages};
  }
  if(result.isEmpty)throw const FormatException('No supported text records');
  return result.values.toList();
}
