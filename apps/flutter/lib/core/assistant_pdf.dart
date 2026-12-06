import 'dart:typed_data';
import 'package:pdfrx/pdfrx.dart';

const assistantPdfMaxBytes=10*1024*1024;
const assistantPdfMaxPages=3;
const assistantPdfMaxChars=2500;

class PdfExcerpt {
  const PdfExcerpt(this.text,{required this.totalPages,required this.truncated});
  final String text;
  final int totalPages;
  final bool truncated;
}

/// Explicit page labels and a fixed text budget. Never invent text for a
/// scanned page. Only caller-reviewed excerpts may become prompt context.
PdfExcerpt assemblePdfExcerpt(List<String> pages,{required int firstPage,
    required int totalPages}){
  if(firstPage<1||totalPages<firstPage||pages.isEmpty||
      pages.length>assistantPdfMaxPages||firstPage+pages.length-1>totalPages){
    throw const FormatException('Choose a valid PDF page range.');
  }
  final chunks=<String>[];
  for(var i=0;i<pages.length;i++){
    final page=pages[i].replaceAll(RegExp(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'),' ').trim();
    if(page.isNotEmpty)chunks.add('[PDF page '+(firstPage+i).toString()+']\n'+page);
  }
  if(chunks.isEmpty)throw const FormatException('No selectable text on these pages. Scanned PDFs require OCR.');
  final joined=chunks.join('\n\n');
  const marker='\n[Excerpt truncated]';
  final truncated=joined.length>assistantPdfMaxChars;
  var limit=assistantPdfMaxChars-marker.length;
  // Avoid splitting a UTF-16 surrogate pair in a multilingual document.
  if(truncated&&joined.codeUnitAt(limit-1)>=0xd800&&joined.codeUnitAt(limit-1)<=0xdbff)limit--;
  return PdfExcerpt(truncated?joined.substring(0,limit)+marker:joined,
    totalPages:totalPages,truncated:truncated);
}

Future<PdfExcerpt> readAssistantPdf(Uint8List bytes,{int firstPage=1})async{
  if(bytes.length<8||bytes.length>assistantPdfMaxBytes||
      String.fromCharCodes(bytes.take(5))!='%PDF-'){
    throw const FormatException('Select a valid local PDF no larger than 10 MiB.');
  }
  if(firstPage<1||firstPage>10000)throw const FormatException('Enter a valid first page.');
  await Future<void>.sync(pdfrxFlutterInitialize);
  final document=await PdfDocument.openData(bytes,sourceName:'owner-selected-local.pdf');
  try{
    final count=document.pages.length;
    if(firstPage>count)throw FormatException('This PDF has only $count pages.');
    final texts=<String>[];
    for(var index=firstPage-1;index<count&&texts.length<assistantPdfMaxPages;index++){
      final pageText=await document.pages[index].loadText();
      texts.add(pageText?.fullText??'');
    }
    return assemblePdfExcerpt(texts,firstPage:firstPage,totalPages:count);
  }finally{
    await Future<void>.sync(document.dispose);
  }
}
