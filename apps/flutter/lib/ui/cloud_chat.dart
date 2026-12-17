import 'package:flutter/material.dart';
import '../core/pilot_native.dart';
import '../theme.dart';
import 'ios_components.dart';
import 'orbit.dart';

const cloudLabels={'openai':'OpenAI','anthropic':'Claude','gemini':'Gemini'};
typedef _Row=Map<String,dynamic>;

class CloudChat extends StatefulWidget {
  const CloudChat({super.key,required this.pilot,this.chat});
  final NativePilotController pilot;
  final _Row? chat;
  @override State<CloudChat> createState()=>_CloudChatState();
}

class _CloudChatState extends State<CloudChat>{
  final prompt=TextEditingController(),project=TextEditingController();
  final scroll=ScrollController();
  late final scope=widget.pilot.sessionScope;
  late String? id=widget.chat?['chatId']??widget.chat?['id'];
  late String? provider=widget.chat?['cloud'];
  late final messages=List<_Row>.from(widget.chat?['messages']??[]);
  List<_Row> providers=[];
  bool busy=false;
  String error='';
  int? limit;
  bool get active=>mounted&&widget.pilot.connected&&widget.pilot.sessionScope==scope&&widget.pilot.cloudEnabled;
  _Row? get current=>providers.where((p)=>p['id']==provider).firstOrNull;
  @override void initState(){
    super.initState();
    widget.pilot.addListener(_changed);
    project.text=widget.chat?['project']??'';
    _run(_load);
  }
  void _changed(){
    if(mounted&&!active)setState((){messages.clear();prompt.clear();project.clear();});
  }
  @override void dispose(){
    widget.pilot.removeListener(_changed);
    prompt.dispose();project.dispose();scroll.dispose();
    super.dispose();
  }
  Future<void> _run(Future<void> Function() work)async{
    if(!active||busy)return;
    setState((){busy=true;error='';});
    try{await work();}
    catch(e){
      if(active)setState(()=>error=e is PilotFailure?e.message:'Connection failed. Check Projects & chats before retrying.');
    }finally{if(active)setState(()=>busy=false);}
  }
  Future<void> _load()async{
    final data=await widget.pilot.cloudCatalog();
    if(!active)return;
    providers=List<_Row>.from(data['providers']);
    limit=data['dailyLimit'];
    provider??=(providers.where((p)=>p['personal']==true||p['included']==true).firstOrNull??providers.firstOrNull)?['id'];
  }
  Future<void> _credentials()async{
    final p=current;
    if(!active||p==null||busy)return;
    final personal=p['personal']==true;
    final value=await showModalBottomSheet<String>(context:context,isScrollControlled:true,
      useSafeArea:true,builder:(_)=>_KeySheet(label:p['label'],remove:personal));
    if(value==null||!active||p!=current)return;
    await _run(()async{
      await widget.pilot.cloudPost(personal?'disconnect':'connect',{
        'provider':provider,if(!personal)'key':value});
      if(active)await _load();
    });
  }
  Future<void> _send()=>_run(()async{
    final text=prompt.text.trim();
    if(text.isEmpty)return;
    final result=await widget.pilot.cloudPost('send',{
      'provider':provider,'prompt':text,'billing':current!['personal']==true?'personal':'included',
      if(id!=null)'chatId':id,if(id==null)'project':project.text.trim(),
    });
    if(!active)return;
    id=result['chatId'];
    messages.addAll([{'role':'user','text':text},{'role':'assistant','text':result['answer']}]);
    prompt.clear();
    WidgetsBinding.instance.addPostFrameCallback((_){
      if(active&&scroll.hasClients)scroll.jumpTo(scroll.position.maxScrollExtent);
    });
  });

  @override Widget build(BuildContext context){
    final p=current;
    final personal=p?['personal']==true;
    final ready=personal||p?['included']==true;
    return Scaffold(appBar:AppBar(title:const Text('Cloud chat'),actions:[
      IconButton(tooltip:'Refresh connections',icon:const Icon(Icons.refresh),
        onPressed:busy?null:()=>_run(_load)),
    ]),body:!active?const Center(child:Text('Reopen from your current workspace.')):
      SafeArea(child:Center(child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:760),
        child:ListView(controller:scroll,padding:const EdgeInsets.all(18),children:[
          if(messages.isEmpty)const OrbitHeader('Ask your AI','Choose a service to get started. No desktop setup required.',label:'O-AGENT Cloud'),
          const SizedBox(height:14),
          Wrap(spacing:8,children:[for(final option in providers)
            ChoiceChip(label:Text(option['label']),selected:option==p,
              onSelected:id!=null||busy?null:(_)=>setState((){provider=option['id'];error='';}))]),
          if(p!=null)...[
            const SizedBox(height:10),
            OSurface(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
              Text(p['model'],style:const TextStyle(fontWeight:FontWeight.bold)),
              Text(personal?'Personal API billing':ready?'Included with your account':'Personal API key required'),
              if(p['canConnect']==true||personal)TextButton.icon(
                onPressed:busy?null:_credentials,icon:Icon(personal?Icons.link_off:Icons.key),
                label:Text(personal?'Disconnect personal key':'Connect personal API key')),
              Text('Up to $limit attempts daily. Messages go to the selected provider and are saved in Projects & chats. Existing provider history stays separate.',
                style:const TextStyle(fontSize:12,height:1.45)),
            ])),
          ]else if(!busy&&error.isEmpty)const Text('This provider is currently unavailable.'),
          if(ready&&id==null)Padding(padding:const EdgeInsets.only(top:12),
            child:TextField(controller:project,enabled:!busy,maxLength:120,
              decoration:const InputDecoration(labelText:'Project (optional)',counterText:''))),
          for(final m in messages)Padding(padding:const EdgeInsets.only(top:12),
            child:OSurface(tint:m['role']=='user'?OTheme.lavender:Colors.white,
              child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
                Text(m['role']=='user'?'You':cloudLabels[provider]??'Assistant',
                  style:const TextStyle(color:OTheme.violet,fontWeight:FontWeight.bold)),
                const SizedBox(height:6),SelectableText(m['text']),
              ]))),
          if(busy)const LinearProgressIndicator(),
          if(error.isNotEmpty)Padding(padding:const EdgeInsets.all(12),child:Text(error,style:const TextStyle(color:OVisual.rose))),
          if(ready)...[
            const SizedBox(height:14),
            TextField(controller:prompt,enabled:!busy,minLines:2,maxLines:6,maxLength:4000,
              decoration:const InputDecoration(hintText:'Write a message')),
            FilledButton.icon(onPressed:busy?null:_send,icon:const Icon(Icons.arrow_upward),label:const Text('Send message')),
          ],
        ])))));
  }
}

class _KeySheet extends StatefulWidget{
  const _KeySheet({required this.label,required this.remove});
  final String label;
  final bool remove;
  @override State<_KeySheet> createState()=>_KeySheetState();
}
class _KeySheetState extends State<_KeySheet>{
  final keyInput=TextEditingController();
  @override void dispose(){keyInput.dispose();super.dispose();}
  @override Widget build(BuildContext context)=>SafeArea(child:SingleChildScrollView(
    padding:EdgeInsets.fromLTRB(22,0,22,22+MediaQuery.viewInsetsOf(context).bottom),
    child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      Text(widget.label,style:Theme.of(context).textTheme.headlineSmall),
      const SizedBox(height:10),
      Text(widget.remove?'Remove the saved credential from O-AGENT? Existing chats remain. Revoke the key separately with your provider.':
        'Use an API key only. O-AGENT checks model access and stores the key encrypted on the server. Your provider may bill your account.'),
      if(!widget.remove)TextField(controller:keyInput,obscureText:true,enableSuggestions:false,
        autocorrect:false,maxLength:512,decoration:const InputDecoration(labelText:'API key')),
      const SizedBox(height:12),
      FilledButton(onPressed:(){
        if(widget.remove||keyInput.text.trim().isNotEmpty)Navigator.pop(context,keyInput.text.trim());
      },child:Text(widget.remove?'Disconnect':'Verify and connect')),
      TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Cancel')),
    ])));
}
