import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/ui/remote_voice_draft.dart';

void main() {
  test('dictation preview is bounded without splitting Unicode scalars', () {
    expect(boundedRemoteDraft(List.filled(301, '🙂').join()).runes.length, 300);
    expect(boundedRemoteDraft('hello'), 'hello');
  });
  testWidgets('voice draft opens without starting the microphone or sending text', (tester) async {
    String? result;
    await tester.pumpWidget(MaterialApp(home: Builder(builder: (context) =>
      Scaffold(body: TextButton(onPressed: () async {
        result = await showModalBottomSheet<String>(context: context,
          isScrollControlled: true, builder: (_) =>
            const RemoteVoiceDraft(submit: true, voice: true));
      }, child: const Text('Open'))))));
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    expect(find.text('Tap to dictate'), findsOneWidget);
    expect(result, isNull);
    await tester.enterText(find.byType(TextField), 'Review this prompt');
    expect(result, isNull);
    await tester.tap(find.text('Type reviewed text on laptop'));
    await tester.pumpAndSettle();
    expect(result, 'Review this prompt');
  });
}
