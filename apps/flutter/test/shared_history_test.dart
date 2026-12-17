import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/pilot_native.dart';
import 'package:o_agent_mobile/ui/chatgpt_integration.dart';
import 'package:o_agent_mobile/theme.dart';

class _Owner extends NativePilotController {
  @override
  bool get connected => true;
  int count = 0;
  @override
  Future<List<Map<String, dynamic>>> originalChats() async => [
    {
      'id': '1',
      'provider': 'Shared/ChatGPT',
      'project': 'Notes',
      'title': 'Design review',
    },
  ];
  @override
  Future<Map<String, dynamic>> originalChat(
    String id, {
    bool remove = false,
  }) async => {
    'provider': 'Shared/ChatGPT',
    'messages': [
      {'role': 'assistant', 'text': 'Batch ' + (++count).toString()},
    ],
  };
}

void main() {
  testWidgets(
    'private share is distinct from an import and refreshes in place',
    (tester) async {
      // Widget tests have no foreground host until a lifecycle event arrives.
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(tester.binding.lifecycleState, AppLifecycleState.resumed);
      final pilot = _Owner()..origin = Uri.parse('https://example.test/');
      addTearDown(pilot.dispose);
      await tester.pumpWidget(
        MaterialApp(
          theme: OTheme.studio(),
          home: OriginalChats(pilot: pilot, initial: 'ChatGPT'),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Connect MCP'));
      await tester.pumpAndSettle();
      expect(find.text('https://example.test/mcp'), findsOneWidget);
      Navigator.pop(tester.element(find.text('Copy endpoint')));
      await tester.pumpAndSettle();
      expect(find.textContaining('Shared via MCP/API'), findsOneWidget);
      await tester.ensureVisible(find.text('Design review'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Design review'));
      await tester.pumpAndSettle();
      expect(find.text('Batch 1'), findsOneWidget);
      await tester.pump(const Duration(seconds: 30));
      await tester.pumpAndSettle();
      expect(find.text('Batch 2'), findsOneWidget);
      expect(find.textContaining('Imported snapshot'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
