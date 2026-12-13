import 'dart:async';
import 'dart:convert';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../core/original_import.dart';
import '../core/pilot_native.dart';
import 'native_openai_api_chat.dart';

class OriginalChats extends StatefulWidget {
  const OriginalChats({super.key,required this.pilot,this.initial='All'});
  final NativePilotController pilot;
  final String initial;
  @override State<OriginalChats> createState()=>_OriginalChatsState();
}

class _OriginalChatsState extends State<OriginalChats> {
  late final String scope=widget.pilot.sessionScope;
  late String provider=widget.initial;
  List<RecordMap> saved=[];
  String query='',project='',notice='';
  bool busy=false;
  String inChat='';
  int generation=0;
  RecordMap? opened;
  Timer? timer;
  bool get active=>mounted&&widget.pilot.connected&&widget.pilot.sessionScope==scope;
  @override void initState(){
    super.initState();
    widget.pilot.addListener(_changed);
    _refresh();
    timer=Timer.periodic(const Duration(seconds:30),(_){
      if(active&&!busy&&WidgetsBinding.instance.lifecycleState==AppLifecycleState.resumed){
        final row=opened;
        if(row==null){
          _refresh();
        }else if(row['source']=='sdk'){
          _open(row);
        }
      }
    });
  }
  void _changed(){
    if(!mounted)return;
    setState((){
      if(!active){saved=[];opened=null;return;}
      final current=opened;
      if(current?['source']=='worker'){
        opened=records.where((r)=>r['source']=='worker'&&r['deviceId']==current?['deviceId']&&r['sessionId']==current?['sessionId']).firstOrNull;
      }
    });
  }
  @override void dispose(){
    timer?.cancel();
    widget.pilot.removeListener(_changed);
    super.dispose();
  }
  Future<void> _refresh()async{
    if(!active||busy)return;
    final id=++generation;
    try{
      final list=await widget.pilot.originalChats();
      if(active&&id==generation)setState(()=>saved=list);
    }catch(_){
      if(active&&id==generation)setState(()=>notice='Could not refresh imports. Check the updated server and owner login.');
    }
  }
  Future<void> _import()async{
    if(!active||busy)return;
    generation++;
    setState((){busy=true;notice='';});
    var processed=0,skipped=0;
    try{
      final file=await FilePicker.pickFile(type:FileType.custom,allowedExtensions:['json','zip']);
      if(file==null||!active)return;
      final size=file.lengthSync()??await file.length();
      if(size==null||size>64*1024*1024)throw const FormatException();
      final data=await file.readAsBytes();
      final rows=await compute(readOriginals,Uint8List.fromList(data));
      if(!active)return;
      final sources=rows.map((c)=>c['provider']).toSet().join(', ');
      final confirm=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
        title:Text('Import ${rows.length} records?'),
        content:Text('$sources\n\nSave project labels, titles and visible message text to your private O-AGENT database? Chats can contain sensitive information. Updated IDs replace older copies. Original accounts stay unchanged.'),
        actions:[
          TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Cancel')),
          FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Save to workspace')),
        ]));
      if(!active||confirm!=true)return;
      var batch=<RecordMap>[],bytes=0;
      Future<void> send()async{
        if(!active||batch.isEmpty)return;
        final count=await widget.pilot.importChats(batch);
        if(!active)return;
        processed+=count;
        skipped+=batch.length-count;
        batch=[];bytes=0;
        setState(()=>notice='Saved $processed of ${rows.length}');
      }
      for(final item in rows){
        if(!active)return;
        final length=utf8.encode(jsonEncode(item)).length;
        if(length>3900000){skipped++;continue;}
        if(bytes+length>3900000||batch.length>=100)await send();
        batch.add(item);bytes+=length;
      }
      await send();
      if(active)setState((){
        provider='All';project='';query='';processKey++;
        notice='Saved $processed · $skipped older or oversized records skipped';
      });
    }on FormatException{
      if(active)setState(()=>notice='Select a supported ZIP or JSON with readable text, up to 64 MB.');
    }catch(_){
      if(active)setState(()=>notice='Import stopped after $processed records. Check your file and connection. Retrying merges matching IDs.');
    }finally{
      if(active){setState(()=>busy=false);await _refresh();}
    }
  }
  List<RecordMap> get records=>[
    ...saved,
    for(final s in widget.pilot.sessions)
      {...s,'provider':'Codex','project':s['cwd'],'source':'worker'},
    for(final s in widget.pilot.providerSessions)
      {...s,'provider':s['kind']=='claude_agent_turn'?'Claude Code':'Copilot',
        'title':s['title']??s['lastPrompt'],'project':s['cwd'],'source':'sdk'},
  ];
  Future<void> _open(RecordMap row)async{
    if(busy||!active)return;
    final token=++generation;
    setState((){busy=true;notice='';});
    try{
      var item=row;
      if(row['source']=='sdk'){
        final result=await widget.pilot.providerTranscript(kind:row['kind'],deviceId:row['deviceId'],sessionId:row['sessionId']);
        item={...row,...result};
      }else if(row['source']==null){
        item={...row,...await widget.pilot.originalChat(row['id'])};
      }
      if(active&&generation==token)setState(()=>opened=item);
    }catch(_){
      if(active)setState(()=>notice='Conversation unavailable. Refresh the list and try again.');
    }finally{if(active)setState(()=>busy=false);}
  }
  Future<void> _delete(RecordMap row)async{
    final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Remove imported copy?'),
      content:const Text('The conversation in your original account will stay unchanged.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Keep')),
        TextButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Remove'))]));
    if(!active||yes!=true)return;
    generation++;
    try{
      await widget.pilot.originalChat(row['id'],remove:true);
      if(active)setState((){opened=null;saved.removeWhere((r)=>r['id']==row['id']);});
    }catch(_){if(active)setState(()=>notice='Could not remove this copy.');}
  }
  Widget _detail(RecordMap item){
    final messages=(item['messages'] as List? ?? []).whereType<Map>().toList();
    final matches=messages.where((m)=>m['text'].toString().toLowerCase().contains(inChat));
    final turns=(item['turns'] as List? ?? []).whereType<Map>();
    return Scaffold(appBar:AppBar(leading:BackButton(onPressed:()=>setState((){generation++;opened=null;inChat='';})),
      title:Text(item['title']??'Conversation'),actions:[
        IconButton(icon:const Icon(Icons.refresh),onPressed:busy?null:()=>_open(item)),
        if(item['source']==null)IconButton(tooltip:'Remove copy',icon:const Icon(Icons.delete_outline),onPressed:()=>_delete(item)),
      ]),body:ListView(padding:const EdgeInsets.all(18),children:[
        Text([item['provider'],item['project']].whereType<String>().where((s)=>s.isNotEmpty).join('  /  ')),
        if(notice.isNotEmpty)Text(notice),
        const SizedBox(height:12),
        Text(item['source']==null?'Imported snapshot · read only':'Recent synced text · use Sessions to continue'),
        if(messages.isEmpty)const Text('No native text available. Check message sync consent on the laptop.'),
        if(messages.isNotEmpty)TextField(decoration:const InputDecoration(hintText:'Find in original messages',prefixIcon:Icon(Icons.search)),
          onChanged:(value)=>setState(()=>inChat=value.toLowerCase())),
        if(messages.isNotEmpty&&matches.isEmpty)const Text('No matching messages'),
        for(final m in matches)_bubble(m['role']=='user'?'You':item['provider'],m['text']),
        if(turns.isNotEmpty)const Text('Completed O-AGENT turns'),
        for(final t in turns)...[_bubble('You',t['prompt']),_bubble('Agent',t['response'])],
      ]));
  }
  Widget _bubble(String who,dynamic text)=>Container(
    margin:const EdgeInsets.symmetric(vertical:8),padding:const EdgeInsets.all(16),
    decoration:BoxDecoration(color:who=='You'?const Color(0xffe9eaff):Colors.white,borderRadius:BorderRadius.circular(18)),
    child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      Text(who,style:const TextStyle(fontWeight:FontWeight.bold,color:Color(0xff4748aa))),
      const SizedBox(height:6),SelectableText(text?.toString()??'',style:const TextStyle(height:1.5,color:Color(0xff192c42))),
    ]));
  @override Widget build(BuildContext context){
    if(!active)return Scaffold(appBar:AppBar(),body:const Center(child:Text('Sign in and reopen your chats.')));
    if(opened!=null)return _detail(opened!);
    final filtered=records.where((r)=>provider=='All'||r['provider']==provider).toList();
    final projects=filtered.map((r)=>r['project']).whereType<String>().where((s)=>s.isNotEmpty).toSet().toList()..sort();
    final rows=filtered.where((r)=>(project.isEmpty||r['project']==project)&&
      [r['title'],r['project'],r['provider']].join(' ').toLowerCase().contains(query.toLowerCase())).toList()
      ..sort((a,b)=>(b['updatedAt']??b['syncedAt']??'').toString().compareTo((a['updatedAt']??a['syncedAt']??'').toString()));
    return Scaffold(appBar:AppBar(title:const Text('Projects & chats'),actions:[
      IconButton(tooltip:'Refresh',onPressed:busy?null:()async{await widget.pilot.refresh();await _refresh();},icon:const Icon(Icons.refresh)),
      PopupMenuButton<String>(onSelected:(s){
        if(s=='api')Navigator.push(context,MaterialPageRoute<void>(builder:(_)=>const NativeOpenAiApiChat()));
        if(s=='mcp')showDialog<void>(context:context,builder:(ctx)=>AlertDialog(title:const Text('Workspace MCP endpoint'),
          content:SelectableText('${widget.pilot.origin?.resolve('/mcp')}\n\nAuthorizes tools separately. Does not import chats.'),
          actions:[TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Close'))]));
      },itemBuilder:(_)=>const [PopupMenuItem(value:'api',child:Text('Separate OpenAI API chat')),PopupMenuItem(value:'mcp',child:Text('MCP endpoint'))]),
    ]),body:SafeArea(child:Column(children:[
      Padding(padding:const EdgeInsets.fromLTRB(16,8,16,4),child:TextField(key:ValueKey(processKey),
        onChanged:(v)=>setState(()=>query=v),decoration:const InputDecoration(prefixIcon:Icon(Icons.search),hintText:'Search titles and projects'))),
      SingleChildScrollView(scrollDirection:Axis.horizontal,padding:const EdgeInsets.all(10),child:Row(children:[
        for(final p in ['All','ChatGPT','Claude','Gemini','Codex','Claude Code','Copilot'])
          Padding(padding:const EdgeInsets.only(right:6),child:ChoiceChip(label:Text(p),selected:provider==p,
            onSelected:(_)=>setState((){provider=p;project='';}))),
      ])),
      if(projects.isNotEmpty)Padding(padding:const EdgeInsets.symmetric(horizontal:18),child:DropdownButton<String>(
        value:projects.contains(project)?project:'',isExpanded:true,
        items:[const DropdownMenuItem(value:'',child:Text('All projects')),
          for(final p in projects)DropdownMenuItem(value:p,child:Text(p,overflow:TextOverflow.ellipsis))],
        onChanged:(v)=>setState(()=>project=v??''))),
      if(busy)const LinearProgressIndicator(),
      if(notice.isNotEmpty)Padding(padding:const EdgeInsets.all(10),child:Text(notice)),
      Expanded(child:rows.isEmpty?const Center(child:Padding(padding:EdgeInsets.all(24),
        child:Text('Import a ChatGPT or Claude export, or Gemini prompt activity JSON. Refresh exports for changes. Coding sessions sync from your trusted worker.',textAlign:TextAlign.center)))
        :ListView.builder(itemCount:rows.length,itemBuilder:(_,i){
          final r=rows[i];
          return ListTile(leading:Icon(r['source']==null?Icons.archive_outlined:Icons.sync),
            title:Text(r['title']??'Untitled',maxLines:2,overflow:TextOverflow.ellipsis),
            subtitle:Text([r['provider'],r['project'],r['source']==null?'Imported':'Worker',r['updatedAt']?.toString().split('T').first]
              .whereType<String>().where((s)=>s.isNotEmpty).join(' · '),maxLines:2,overflow:TextOverflow.ellipsis),
            onTap:busy?null:()=>_open(r));
        })),
      Padding(padding:const EdgeInsets.all(12),child:FilledButton.icon(onPressed:busy?null:_import,
        icon:const Icon(Icons.file_upload_outlined),label:const Text('Import ZIP or JSON'))),
    ])));
  }
  int processKey=0;
}
