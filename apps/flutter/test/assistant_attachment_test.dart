import 'dart:typed_data';
import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/assistant_attachment.dart';
void main(){
  test('attachments must be bounded, valid nonempty UTF-8 text',(){
    expect(assistantAttachmentText(Uint8List.fromList(utf8.encode('Project notes'))),'Project notes');
    expect(()=>assistantAttachmentText(Uint8List.fromList([0,1,2])),throwsFormatException);
    expect(()=>assistantAttachmentText(Uint8List.fromList([255])),throwsFormatException);
    expect(()=>assistantAttachmentText(Uint8List.fromList(utf8.encode(List.filled(2501,'a').join()))),throwsFormatException);
  });
}
