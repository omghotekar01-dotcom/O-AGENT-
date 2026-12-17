import 'package:flutter/material.dart';
import '../core/pilot_native.dart';

/// Memory is opt-in, owner authored, reviewable and removable. No model writes.
class AssistantMemoryPage extends StatefulWidget {
  const AssistantMemoryPage({super.key,required this.pilot});
  final NativePilotController pilot;
  @override State<AssistantMemoryPage> createState()=>_AssistantMemoryPageState();
}
class _AssistantMemoryPageState extends State<AssistantMemoryPage>{
  final note=TextEditingController();
  late final String scope;
  List<Map<String,dynamic>> items=[];
  final selected=<String>{};
  String? error;
  bool busy=false;
  bool get scoped=>widget.pilot.connected&&widget.pilot.sessionScope==scope&&widget.pilot.me['role']=='owner';
  @override void initState(){super.initState();scope=widget.pilot.sessionScope;Future.microtask(load);}
  @override void dispose(){note.dispose();super.dispose();}
  Future<void> load()async{
    if(!scoped||busy)return;
    setState(()=>busy=true);
    try{
      final values=await widget.pilot.assistantMemory();
      if(mounted&&scoped)setState((){items=values;error=null;
        selected.retainAll(items.map((x)=>x['id'].toString()).toSet());});
    }catch(e){if(mounted&&scoped)setState(()=>error=pilotFriendlyError(e));}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> save()async{
    if(busy||!scoped||note.text.trim().isEmpty)return;
    setState(()=>busy=true);
    try{await widget.pilot.rememberNote(note.text.trim());if(mounted&&scoped)note.clear();}
    catch(e){if(mounted&&scoped)setState(()=>error=pilotFriendlyError(e));return;}
    finally{if(mounted)setState(()=>busy=false);}
    if(mounted)await load();
  }
  Future<void> remove(String id)async{
    if(busy||!scoped)return;
    final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Forget this note?'),
      content:const Text('Removes it from assistant memory, not from previous provider messages or backups.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Cancel')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Forget'))]));
    if(yes!=true||!mounted||!scoped)return;
    setState(()=>busy=true);
    try{await widget.pilot.forgetNote(id);selected.remove(id);}
    catch(e){if(mounted&&scoped)setState(()=>error=pilotFriendlyError(e));return;}
    finally{if(mounted)setState(()=>busy=false);}
    if(mounted)await load();
  }
  @override Widget build(BuildContext context)=>AnimatedBuilder(animation:widget.pilot,builder:(context,_)=>Scaffold(
    appBar:AppBar(title:const Text('Personal memory'),actions:[IconButton(onPressed:busy?null:load,icon:const Icon(Icons.refresh))]),
    body:!scoped?const Center(child:Text('Owner access required. Reopen memory.')):
      ListView(padding:const EdgeInsets.all(18),children:[
        const Text('Save preferences and project facts explicitly. Select notes to include in the next reviewed prompt only. Never save passwords or API keys.'),
        TextField(controller:note,maxLength:500,maxLines:3,enabled:!busy,
          decoration:const InputDecoration(labelText:'Remember a preference or project detail')),
        FilledButton(onPressed:busy?null:save,child:const Text('Remember')),
        if(error!=null)Text(error!),
        if(busy)const LinearProgressIndicator(),
        for(final item in items)Row(children:[
          Expanded(child:CheckboxListTile(value:selected.contains(item['id'].toString()),
            title:Text(item['note'].toString()),onChanged:busy?null:(v)=>setState((){
              final id=item['id'].toString();if(v==true){selected.add(id);}else{selected.remove(id);}
            }))),
          IconButton(tooltip:'Forget note',onPressed:busy?null:()=>remove(item['id'].toString()),icon:const Icon(Icons.delete_outline)),
        ]),
        OutlinedButton(onPressed:busy?null:()=>Navigator.pop(context,items.where((x)=>selected.contains(x['id'].toString()))
          .map((x)=>x['note'].toString()).toList()),child:const Text('Use selected notes in next prompt')),
      ])));
}
