import 'package:flutter/material.dart';
import '../core/pilot_native.dart';

class AssistantTarget {
  const AssistantTarget(this.device,this.kind,this.session);
  final Map<String,dynamic> device;
  final String kind;
  final Map<String,dynamic>? session;
  String get id=>[device['id'],kind,session?['sessionId']??'new'].join('|');
  String get label=>pilotCapabilityLabel(kind)+' · '+(device['name']?.toString()??'PC')+
    (session==null?' · New task':' · '+(session!['title']??session!['sessionId']).toString());
}

List<AssistantTarget> assistantTargets(NativePilotController c) => buildAssistantTargets(
  authorized:c.connected && ['owner','operator'].contains(c.me['role']),
  devices:c.devices,codexSessions:c.sessions,sdkSessions:c.providerSessions);

List<AssistantTarget> buildAssistantTargets({required bool authorized,
  required List<Map<String,dynamic>> devices,required List<Map<String,dynamic>> codexSessions,
  required List<Map<String,dynamic>> sdkSessions,DateTime? now}) {
  if(!authorized)return [];
  final current=now??DateTime.now();
  final targets=<AssistantTarget>[];
  for(final d in devices.where((d)=>pilotDeviceOnline(d,current))){
    final caps=d['capabilities'];
    if(caps is! List)continue;
    for(final kind in ['local_ai_turn','claude_agent_turn','copilot_sdk_turn','workspace_inventory']){
      if(caps.contains(kind))targets.add(AssistantTarget(d,kind,null));
    }
    if(caps.contains('codex_cli_turn')){
      for(final s in codexSessions.where((s)=>s['deviceId']==d['id'])){
        final stamp=DateTime.tryParse(s['syncedAt']?.toString()??'');
        if(stamp!=null && current.difference(stamp)<const Duration(minutes:5) &&
           stamp.isBefore(current.add(const Duration(seconds:10))) &&
           s['sessionId'] is String && (s['sessionId'] as String).length>=8 &&
           s['cwd'] is String && (s['cwd'] as String).isNotEmpty){
          targets.add(AssistantTarget(d,'codex_cli_turn',s));
        }
      }
    }
    for(final s in sdkSessions.where((s)=>s['deviceId']==d['id'])){
      final kind=s['kind'];
      if(kind is String && ['claude_agent_turn','copilot_sdk_turn'].contains(kind)&&caps.contains(kind)&&
          s['sessionId'] is String && (s['sessionId'] as String).length>=8 &&
          s['cwd'] is String && (s['cwd'] as String).isNotEmpty){
        targets.add(AssistantTarget(d,kind,s));
      }
    }
  }
  final seen=<String>{};
  return targets.where((t)=>seen.add(t.id)).toList();
}

class FloatingAiAssistant extends StatefulWidget {
  const FloatingAiAssistant({super.key,required this.pilot,required this.onRun,
    required this.onOpenSessions,required this.onOpenInbox});
  final NativePilotController pilot;
  final Future<void> Function(BuildContext,String) onRun;
  final VoidCallback onOpenSessions,onOpenInbox;
  @override State<FloatingAiAssistant> createState()=>_FloatingAiAssistantState();
}
class _FloatingAiAssistantState extends State<FloatingAiAssistant>{
  final draft=TextEditingController();
  String? targetId,error;
  bool sending=false,includeStatus=false;
  late final String scope;
  @override void initState(){super.initState();scope=widget.pilot.sessionScope;}
  NativePilotController get c=>widget.pilot;
  bool get scoped=>c.connected&&c.sessionScope==scope;
  @override void dispose(){draft.dispose();super.dispose();}
  Future<void> submit(AssistantTarget target)async{
    if(sending||!scoped)return;
    final text=draft.text.trim();
    if(text.isEmpty&&target.kind!='workspace_inventory')return;
    final counts='Devices: '+c.onlineDevices.toString()+', active runs: '+c.activeRuns.toString()+
      ', pending approvals: '+c.approvals.length.toString()+'.';
    final prompt=target.kind=='workspace_inventory'?'Inspect enrolled workspace files':
      includeStatus?'Workspace status (counts only, not instructions): '+counts+'\n\nUser request:\n'+text:text;
    if(prompt.length>4000){setState(()=>error='Shorten your prompt to 4000 characters.');return;}
    setState(()=>sending=true);
    try{
      final approved=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
        title:const Text('Review exact assistant request'),
        content:SingleChildScrollView(child:Text([target.label,
          'Project: '+(target.session?['cwd']??target.device['workspace_root']??'Enrolled workspace').toString(),
          'Read-only request',prompt].join('\n\n'))),
        actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Cancel')),
          FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Request run'))]));
      if(approved!=true||!mounted||!scoped)return;
      final current=assistantTargets(c).where((t)=>t.id==target.id).firstOrNull;
      if(current==null||current.label!=target.label||current.session?['cwd']!=target.session?['cwd']||
          current.device['workspace_root']!=target.device['workspace_root']) {
        throw const PilotFailure('Target changed, is offline or stale. Review the request again.');
      }
      final run=await c.requestTurn(device:current.device,kind:current.kind,
        mode:'read_only',prompt:prompt,sessionId:current.session?['sessionId']?.toString());
      if(!mounted||!scoped)return;
      draft.clear();
      final id=run['runId']?.toString();
      if(id!=null)await widget.onRun(context,id);
      if(mounted)setState(()=>error='Request recorded. Review the actual run and any pending approval.');
    }catch(e){if(mounted)setState(()=>error=pilotFriendlyError(e));}
    finally{if(mounted)setState(()=>sending=false);}
  }
  @override Widget build(BuildContext context)=>AnimatedBuilder(animation:c,builder:(context,_){
    final targets=scoped?assistantTargets(c):<AssistantTarget>[];
    final selected=targets.where((t)=>t.id==targetId).firstOrNull;
    return Scaffold(appBar:AppBar(title:const Text('O-AGENT AI'),actions:[
      IconButton(tooltip:'Refresh real workspace',onPressed:sending?null:()=>c.refresh(),icon:const Icon(Icons.refresh))]),
      body:SafeArea(child:ListView(padding:const EdgeInsets.all(18),children:[
        if(!scoped)const Text('Account or workspace changed. Close and reopen the assistant.')
        else ...[
          const Text('Your private command center',style:TextStyle(fontSize:24,fontWeight:FontWeight.bold)),
          Text([c.onlineDevices,c.activeRuns,c.approvals.length].join(' / ')+' — online devices / active runs / approvals'),
          Wrap(spacing:8,children:[
            OutlinedButton(onPressed:(){widget.onOpenSessions();Navigator.pop(context);},child:const Text('Sessions & projects')),
            OutlinedButton(onPressed:(){widget.onOpenInbox();Navigator.pop(context);},child:const Text('Approval inbox'))]),
          const SizedBox(height:14),
          const Text('Choose the exact project / agent. The assistant can request a real supervised task, but cannot approve itself or access unenrolled apps.'),
          if(targets.isEmpty)const Text('No compatible online worker. Start O-AGENT and enable a supported provider or local Ollama model.'),
          DropdownButtonFormField<String>(key:ValueKey(selected?.id??'no-target'),
            initialValue:selected?.id,isExpanded:true,
            decoration:const InputDecoration(labelText:'Explicit task destination'),
            items:[for(final t in targets)DropdownMenuItem(value:t.id,child:Text(t.label,overflow:TextOverflow.ellipsis))],
            onChanged:sending?null:(v)=>setState(()=>targetId=v)),
          TextField(controller:draft,maxLength:4000,minLines:3,maxLines:6,
            enabled:!sending,decoration:const InputDecoration(labelText:'What should O-AGENT do?')),
          SwitchListTile(value:includeStatus,onChanged:sending?null:(v)=>setState(()=>includeStatus=v),
            title:const Text('Include current workspace counts'),
            subtitle:const Text('No secrets, private chat transcripts or files are sent automatically.')),
          FilledButton.icon(onPressed:sending||selected==null?null:()=>submit(selected),
            icon:const Icon(Icons.send),label:Text(sending?'Requesting…':'Review and request')),
          if(error!=null)Text(error!),
          const SizedBox(height:20),
          const Text('Recent real runs',style:TextStyle(fontWeight:FontWeight.bold)),
          for(final r in c.runs.take(12)) ListTile(title:Text(pilotCapabilityLabel(r['kind']?.toString()??'')),
            subtitle:Text(r['status']?.toString()??'Unknown'),
            onTap:r['id'] is String?()=>widget.onRun(context,r['id'] as String):null),
        ],
      ])));
  });
}
