import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:o_agent_mobile/core/pilot_native.dart';
import 'package:o_agent_mobile/ui/native_agent_directory.dart';
import 'package:o_agent_mobile/ui/ios_components.dart';
import 'package:o_agent_mobile/theme.dart';

void main(){
  testWidgets('iOS-style native directory renders before sign-in with truthful statuses',
      (tester)async{
    final pilot=NativePilotController();
    addTearDown(pilot.dispose);
    await tester.pumpWidget(MaterialApp(home:Scaffold(
      body:NativeAgentDirectory(
        pilot:pilot,preview:true,
        onSessions:(){},onDevices:(){},onLegacy:(){}))));
    expect(find.text('Your AI work.\nAnywhere.'),findsOneWidget);
    expect(find.byType(CupertinoSearchTextField),findsOneWidget);
    expect(find.byType(CupertinoSlidingSegmentedControl<String>),findsOneWidget);
    expect(find.byType(OSurface),findsWidgets);
    expect(OTheme.sharedCupertino.brightness,Brightness.light);
    expect(find.text('OpenAI Codex CLI / IDE'),findsOneWidget);
    expect(find.byKey(const ValueKey('agent-codex')),findsOneWidget);
    await tester.ensureVisible(find.text('List view'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('List view'));
    await tester.pumpAndSettle();
    expect(find.text('Grid view'),findsOneWidget);
    await tester.enterText(find.byType(CupertinoSearchTextField),'ChatGPT');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('agent-chatgpt')),findsOneWidget);
    expect(find.textContaining('Import history'),findsWidgets);
    expect(find.text('OpenAI Codex CLI / IDE'),findsNothing);
    expect(tester.takeException(),isNull);
  });

  testWidgets('compact directory respects reduced motion and routes real shortcuts',
    (tester)async{
      tester.view.physicalSize=const Size(360,800);
      tester.view.devicePixelRatio=1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final pilot=NativePilotController();
      addTearDown(pilot.dispose);
      var opened='';
      await tester.pumpWidget(MaterialApp(theme:OTheme.studio(),home:Scaffold(
        body:MediaQuery(data:const MediaQueryData(size:Size(360,800),disableAnimations:true),
          child:NativeAgentDirectory(pilot:pilot,onSessions:()=>opened='runs',
            onDevices:()=>opened='devices',onInbox:()=>opened='inbox',onLegacy:(){})))));
      await tester.tap(find.text('Active runs'));
      expect(opened,'runs');
      await tester.tap(find.text('Grid view'));
      await tester.pumpAndSettle();
      expect(find.text('List view'),findsOneWidget);
      expect(tester.takeException(),isNull);
    });
}
