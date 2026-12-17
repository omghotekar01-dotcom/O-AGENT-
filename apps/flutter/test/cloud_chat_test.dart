import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/pilot_native.dart';
import 'package:o_agent_mobile/ui/cloud_chat.dart';
import 'package:o_agent_mobile/theme.dart';

class _Account extends NativePilotController {
  @override bool get connected=>true;
  @override bool get cloudEnabled=>true;
  final requests=<Map<String,dynamic>>[];
  @override Future<Map<String,dynamic>> cloudCatalog()async=> {
    'dailyLimit':25,
    'providers':[{'id':'openai','model':'example','label':'OpenAI','included':true,'personal':false,'canConnect':true}],
  };
  @override Future<Map<String,dynamic>> cloudPost(String action,Map<String,dynamic> body)async{
    requests.add(body);
    return {'chatId':'example-id','answer':'Saved reply'};
  }
}

void main(){
  testWidgets('managed chat works without a worker or personal API key',(tester)async{
    final pilot=_Account();
    addTearDown(pilot.dispose);
    await tester.pumpWidget(MaterialApp(theme:OTheme.studio(),home:CloudChat(pilot:pilot)));
    await tester.pumpAndSettle();
    expect(find.text('Included with your account'),findsOneWidget);
    for(final prompt in ['First','Second']){
      await tester.ensureVisible(find.byType(TextField).last);
      await tester.enterText(find.byType(TextField).last,prompt);
      await tester.ensureVisible(find.text('Send message'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Send message'));
      await tester.pumpAndSettle();
    }
    expect(pilot.requests.first['billing'],'included');
    expect(pilot.requests.last['chatId'],'example-id');
    expect(pilot.requests.last.containsKey('key'),isFalse);
    expect(find.text('Saved reply'),findsWidgets);
    expect(tester.takeException(),isNull);
  });
}
