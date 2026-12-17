import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/pilot_native.dart';

const conversationHosts=<String,String>{
  'chatgpt':'chatgpt.com','claude':'claude.ai','gemini':'gemini.google.com',
  'grok':'grok.com','perplexity':'www.perplexity.ai','deepseek':'chat.deepseek.com',
  'copilot':'copilot.microsoft.com','cursor':'cursor.com',
};
Uri? safeConversationUri(String provider,String value){
  final u=Uri.tryParse(value);
  if(u==null||u.scheme!='https'||u.host!=conversationHosts[provider]||u.hasPort||
      u.userInfo.isNotEmpty||u.hasQuery||u.hasFragment)return null;
  final route=switch(provider){
    'chatgpt'=>r'^/(?:g/g-[A-Za-z0-9_-]{1,120}/)?c/[A-Za-z0-9_-]{8,120}$',
    'claude'=>r'^/chat/[A-Za-z0-9_-]{8,120}$',
    'gemini'=>r'^/app/[A-Za-z0-9_-]{8,120}$',
    'grok'=>r'^/c/[A-Za-z0-9_-]{8,120}$',
    'perplexity'=>r'^/search/[A-Za-z0-9_-]{8,200}$',
    'deepseek'=>r'^/a/chat/s/[A-Za-z0-9_-]{8,120}$',
    'copilot'=>r'^/chats/[A-Za-z0-9_-]{8,120}$',
    'cursor'=>r'^/agents/[A-Za-z0-9_-]{8,120}$',
    _=>r'a^',
  };
  return RegExp(route).hasMatch(u.path)?u:null;
}

class NativeConversationLinks extends StatefulWidget{
  const NativeConversationLinks({super.key,required this.pilot});
  final NativePilotController pilot;
  @override State<NativeConversationLinks> createState()=>_NativeConversationLinksState();
}
class _NativeConversationLinksState extends State<NativeConversationLinks>{
  late final String scope;
  bool get scoped=>widget.pilot.connected&&widget.pilot.sessionScope==scope&&widget.pilot.me['role']=='owner';
  final title=TextEditingController(),project=TextEditingController(),url=TextEditingController();
  String provider='chatgpt';
  String? error;
  bool busy=false;
  List<Map<String,dynamic>> links=[];
  @override void initState(){super.initState();scope=widget.pilot.sessionScope;Future.microtask(reload);}
  @override void dispose(){title.dispose();project.dispose();url.dispose();super.dispose();}
  Future<void> reload()async{
    if(!scoped)return;
    try{final result=await widget.pilot.conversationLinks();
      if(mounted&&scoped)setState((){links=result;error=null;});
    }catch(e){if(mounted)setState(()=>error=pilotFriendlyError(e));}
  }
  Future<void> add()async{
    if(busy||!scoped)return;
    if(safeConversationUri(provider,url.text.trim())==null||title.text.trim().isEmpty){
      setState(()=>error='Enter a title and the original private conversation URL without query parameters.');return;
    }
    setState(()=>busy=true);
    try{
      await widget.pilot.saveConversationLink(provider:provider,title:title.text.trim(),
        project:project.text.trim(),url:url.text.trim());
      if(mounted&&scoped){title.clear();project.clear();url.clear();await reload();}
    }catch(e){if(mounted)setState(()=>error=pilotFriendlyError(e));}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> remove(Map<String,dynamic> link)async{
    if(busy||!scoped)return;
    final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Remove saved link?'),content:const Text('The original conversation will not be deleted.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Cancel')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Remove'))]));
    if(yes!=true||!mounted||!scoped)return;
    try{await widget.pilot.removeConversationLink(link['id'].toString());await reload();}
    catch(e){if(mounted)setState(()=>error=pilotFriendlyError(e));}
  }
  Future<void> open(Map<String,dynamic> link)async{
    if(!scoped)return;
    final uri=safeConversationUri(link['provider'].toString(),link['url'].toString());
    if(uri==null)return;
    try{if(!await launchUrl(uri,mode:LaunchMode.externalApplication)){
      if(mounted)setState(()=>error='Could not open the original provider.');
    }}catch(_){if(mounted)setState(()=>error='Could not open the original provider.');}
  }
  @override Widget build(BuildContext context)=>AnimatedBuilder(animation:widget.pilot,builder:(context,_)=>
    Scaffold(appBar:AppBar(title:const Text('Private AI conversations')),
      body:!scoped?const Center(child:Text('Owner access required. Reopen after signing in.')):
      RefreshIndicator(onRefresh:reload,child:ListView(padding:const EdgeInsets.all(18),children:[
        const Text('Save original conversations by project. Open in your own signed-in provider account; saved links do not import chat messages or authorize API access.'),
        DropdownButtonFormField<String>(initialValue:provider,items:[for(final p in conversationHosts.keys)
          DropdownMenuItem(value:p,child:Text(p))],onChanged:busy?null:(v)=>setState(()=>provider=v??'chatgpt')),
        TextField(controller:title,maxLength:120,decoration:const InputDecoration(labelText:'Conversation title')),
        TextField(controller:project,maxLength:120,decoration:const InputDecoration(labelText:'Project (optional)')),
        TextField(controller:url,maxLength:400,keyboardType:TextInputType.url,decoration:const InputDecoration(labelText:'Original private HTTPS URL')),
        FilledButton(onPressed:busy?null:add,child:const Text('Save private conversation')),
        if(error!=null)Text(error!),
        for(final link in links)ListTile(title:Text(link['title']?.toString()??'Conversation'),
          subtitle:Text([link['provider'],link['project']??''].join(' · ')),
          onTap:()=>open(link),trailing:IconButton(tooltip:'Remove saved link',onPressed:()=>remove(link),icon:const Icon(Icons.delete_outline))),
      ]))));
}
