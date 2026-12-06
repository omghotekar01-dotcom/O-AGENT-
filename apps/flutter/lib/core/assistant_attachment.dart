import 'dart:convert';
import 'dart:typed_data';

/// Small, plain-text source excerpts only. No executable files, binary
/// documents, automatic uploads, or hidden provider context.
String assistantAttachmentText(Uint8List bytes){
  if(bytes.isEmpty||bytes.length>12000)throw const FormatException('Choose a text file no larger than 12 KB.');
  final value=utf8.decode(bytes,allowMalformed:false);
  if(value.contains(RegExp(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'))||value.trim().isEmpty) {
    throw const FormatException('Choose a non-empty UTF-8 text file.');
  }
  if(value.length>2500)throw const FormatException('Choose an excerpt of 2500 characters or less.');
  return value;
}
