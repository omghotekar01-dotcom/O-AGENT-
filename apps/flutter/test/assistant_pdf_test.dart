import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/assistant_pdf.dart';

void main(){
  test('PDF excerpt preserves real page labels and bounds',(){
    final result=assemblePdfExcerpt(['First page text','','Third page text'],firstPage:4,totalPages:8);
    expect(result.text,contains('[PDF page 4]'));
    expect(result.text,contains('[PDF page 6]'));
    expect(result.text,isNot(contains('[PDF page 5]')));
    expect(result.totalPages,8);
    expect(result.truncated,isFalse);
  });
  test('large pages are visibly truncated, blank scanned pages are rejected',(){
    final result=assemblePdfExcerpt([List.filled(3000,'a').join()],firstPage:1,totalPages:1);
    expect(result.text.length,lessThanOrEqualTo(assistantPdfMaxChars));
    expect(result.text,contains('[Excerpt truncated]'));
    expect(result.truncated,isTrue);
    expect(()=>assemblePdfExcerpt(['  '],firstPage:1,totalPages:1),throwsFormatException);
    expect(()=>assemblePdfExcerpt(['text'],firstPage:2,totalPages:1),throwsFormatException);
  });
  test('invalid PDF rejected before touching native library',()async{
    await expectLater(readAssistantPdf(Uint8List.fromList([1,2,3])),throwsFormatException);
  });
}
