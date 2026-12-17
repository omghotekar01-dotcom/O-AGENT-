import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../core/assistant_pdf.dart';

/// Local-only import. The raw file is never sent to a provider or backend.
class AssistantPdfReview extends StatefulWidget {
  const AssistantPdfReview({super.key,required this.bytes,required this.name});
  final Uint8List bytes;
  final String name;
  @override State<AssistantPdfReview> createState()=>_AssistantPdfReviewState();
}
class _AssistantPdfReviewState extends State<AssistantPdfReview>{
  final page=TextEditingController(text:'1'),excerpt=TextEditingController();
  bool loading=false;
  String? error,info;
  @override void dispose(){page.dispose();excerpt.dispose();super.dispose();}
  Future<void> read()async{
    if(loading)return;
    final start=int.tryParse(page.text.trim());
    if(start==null||start<1||start>10000){
      setState(()=>error='Enter a valid page number.');return;
    }
    setState((){loading=true;error=null;info=null;excerpt.clear();});
    try{
      final result=await readAssistantPdf(widget.bytes,firstPage:start);
      if(!mounted)return;
      setState((){
        excerpt.text=result.text;
        info='PDF contains '+result.totalPages.toString()+' pages. '
          'Read up to three pages starting at '+start.toString()+'. '
          +(result.truncated?'Text exceeded the excerpt limit and was truncated.':'Only selectable text was extracted.');
      });
    }catch(e){
      if(mounted)setState(()=>error=e is FormatException?e.message:
        'PDF could not be opened or read. Password-protected, damaged or scanned documents may not be supported.');
    }finally{if(mounted)setState(()=>loading=false);}
  }
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:const Text('Review PDF excerpt')),
    body:SafeArea(child:ListView(padding:const EdgeInsets.all(18),children:[
      Text(widget.name,style:const TextStyle(fontWeight:FontWeight.bold)),
      const Text('Read a small, selectable-text excerpt locally. Edit or remove any sensitive content. The original PDF is never uploaded.'),
      const SizedBox(height:12),
      TextField(controller:page,enabled:!loading,keyboardType:TextInputType.number,
        decoration:const InputDecoration(labelText:'First page (up to 3 pages)')),
      FilledButton.icon(onPressed:loading?null:read,icon:const Icon(Icons.description_outlined),
        label:const Text('Extract text')),
      if(loading)const LinearProgressIndicator(),
      if(error!=null)Text(error!,style:const TextStyle(color:Colors.red)),
      if(info!=null)Text(info!),
      if(info!=null)TextField(controller:excerpt,enabled:!loading,maxLength:assistantPdfMaxChars,
        minLines:5,maxLines:15,decoration:const InputDecoration(labelText:'Reviewed text to attach')),
      if(info!=null)FilledButton(onPressed:loading?null:(){
        final text=excerpt.text.trim();
        if(text.isEmpty||text.length>assistantPdfMaxChars){
          setState(()=>error='Enter a non-empty excerpt within the text limit.');return;
        }
        Navigator.pop(context,text);
      },child:const Text('Attach reviewed excerpt')),
    ])));
}
