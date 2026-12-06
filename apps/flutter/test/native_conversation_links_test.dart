import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/ui/native_conversation_links.dart';
void main(){
  test('private links cannot redirect to untrusted sites or include credentials',(){
    expect(safeConversationUri('chatgpt','https://chatgpt.com/c/123456789'),isNotNull);
    expect(safeConversationUri('chatgpt','https://chatgpt.com/share/123456789'),isNull);
    expect(safeConversationUri('chatgpt','https://chatgpt.com.evil.test/c/123456789'),isNull);
    expect(safeConversationUri('chatgpt','https://chatgpt.com/c/123456789?token=x'),isNull);
    expect(safeConversationUri('claude','https://chatgpt.com/c/123456789'),isNull);
  });
}
