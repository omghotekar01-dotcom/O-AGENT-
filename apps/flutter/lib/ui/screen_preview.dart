import 'dart:async';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/controller.dart';
import '../core/screen_recovery.dart';
import 'ios_components.dart';
import 'remote_fullscreen.dart';

/// Explicitly consented screen preview. Fullscreen and separately paired
/// Windows remote input are opt-in; viewing alone never permits OS input.
class ScreenPreviewScreen extends StatefulWidget {
  const ScreenPreviewScreen({super.key, required this.controller});
  final ControlController controller;
  @override State<ScreenPreviewScreen> createState() => _ScreenPreviewState();
}
class _ScreenPreviewState extends State<ScreenPreviewScreen> with WidgetsBindingObserver {
  Timer? timer;
  final deadline = FrameDeadline();
  Map<String, dynamic>? status;
  Uint8List? frame;
  String? error;
  bool loading = false, stopping = false;
  int frameSequence = -1;
  int refreshCount = 0;
  int epoch = 0;
  bool get foreground => ![AppLifecycleState.paused,AppLifecycleState.hidden,
    AppLifecycleState.detached].contains(WidgetsBinding.instance.lifecycleState);
  @override void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!foreground) { deadline.cancel(); loading=false; epoch++; if(mounted)setState(() { frame=null; status=null; frameSequence=-1; }); }
    else if(state==AppLifecycleState.resumed) unawaited(_refresh());
  }
  @override void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) _refresh(); });
    timer = Timer.periodic(const Duration(milliseconds: 600), (_) => _refresh());
  }
  @override void dispose() { WidgetsBinding.instance.removeObserver(this); timer?.cancel(); deadline.cancel(); super.dispose(); }
  Future<void> _refresh() async {
    if (!mounted || ModalRoute.isCurrentOf(context) == false) return;
    if (loading || !mounted || !foreground || stopping) return;
    final api = widget.controller.client;
    if (api == null) return;
    loading = true;
    final generation=epoch;
    try {
      final checkStatus = status == null || (refreshCount++ % 4 == 0);
      final current = checkStatus ? await api.screenStatus() : status!;
      final changed = screenSessionChanged(status,current);
      final jpeg = current['fresh'] == true
        ? await api.screenFrameUpdate(after: changed ? -1 : frameSequence,
            captureId: current['captureId']?.toString()) : null;
      if (mounted && api == widget.controller.client && generation == epoch && foreground) {
        if(jpeg?.captureId!=null && current['captureId']!=null && jpeg!.captureId!=current['captureId']) {
          setState(() { status=null; frame=null; frameSequence=-1; });return;
        }
        setState(() {
          status = current;
          if(changed){frame=null;frameSequence=-1;}
          if (jpeg != null) {
            deadline.received(() {
              if (!mounted || frame == null) return;
              setState(() {
                frame = null;
                frameSequence = -1;
                status = null;
                error = 'Screen updates stalled. Checking the laptop connection.';
              });
            });
            frame = jpeg.bytes;
            frameSequence = jpeg.sequence;
          } else if (current['fresh'] != true) {
            frame = null;
            frameSequence = -1;
          }
          error = null;
        });
      }
    } catch (e) {
      if (mounted && generation==epoch && api==widget.controller.client) setState(() {error=e.toString();status=null;frame=null;frameSequence=-1;});
    } finally { if (generation == epoch) loading = false; }
  }
  Future<void> _stop() async {
    if (stopping) return;
    final api = widget.controller.client;
    final id = status?['captureId']?.toString();
    if (api == null) return;
    final agreed = await showDialog<bool>(context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Stop screen sharing?'),
        content: const Text('This immediately revokes the active capture '
          'lease and prevents further frames from appearing on your phone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Keep sharing')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Stop sharing')),
        ]));
    if (agreed != true || !mounted || api != widget.controller.client) return;
    if (id != status?['captureId']?.toString()) {
      setState(() => error = 'Screen session changed. Review the active share again.');
      return;
    }
    deadline.cancel();
    loading = false;
    setState(() { stopping = true; epoch++; frame=null;status=null;frameSequence=-1; });
    try {
      await api.stopScreenShare(captureId: id);
      if (mounted) setState(() => frame = null);
    } catch (e) { if (mounted) setState(() => error = e.toString()); }
    finally { if (mounted) setState(() => stopping = false); }
    await _refresh();
  }
  Future<void> _copyLink() async {
    final api = widget.controller.client;
    if (api == null) return;
    final uri = api.endpoint.resolve('/screen-capture').toString();
    await Clipboard.setData(ClipboardData(text: uri));
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Screen picker URL copied. Open it on your laptop.')));
  }
  @override Widget build(BuildContext context) {
    final live = status?['capturing'] == true && status?['fresh'] == true && frame!=null;
    final sharing = status?['capturing'] == true;
    return Scaffold(backgroundColor: OVisual.canvas(context),
      appBar: AppBar(title: const Text('View desktop'), actions: [
        IconButton(tooltip: 'Fullscreen desktop', onPressed: frame == null ? null : () =>
          Navigator.push(context, MaterialPageRoute<void>(
            builder: (_) => RemoteFullscreenScreen(controller: widget.controller))),
          icon: const Icon(Icons.fullscreen)),
        IconButton(tooltip: 'Refresh preview', onPressed: _refresh,
          icon: const Icon(CupertinoIcons.refresh)),
      ]),
      body: SafeArea(child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 900),
        child: ListView(padding: const EdgeInsets.fromLTRB(19, 14, 19, 34),
          children: [
            const OScreenTitle(eyebrow: 'Private view-only preview',
              title: 'See what is on screen.',
              subtitle: 'Only the window or display explicitly chosen '
                'on your laptop is visible. Windows input requires separate, '
                'visible local pairing. No hidden recording.'),
            const SizedBox(height: 19),
            OSurface(child: Column(
              crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  const Icon(CupertinoIcons.desktopcomputer, color: OVisual.primary),
                  const SizedBox(width: 11),
                  Expanded(child: Text('Consented screen session',
                    style: TextStyle(fontWeight: FontWeight.w700,
                      color: OVisual.label(context)))),
                  OStatePill(live ? 'online' : sharing ? 'waiting' : 'offline',
                    label: live ? 'Receiving images' : sharing ? 'No recent images'
                      : 'Not sharing'),
                ]),
                const SizedBox(height: 15),
                Container(
                  constraints: const BoxConstraints(minHeight: 180),
                  width: double.infinity,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(13),
                    color: const Color(0xFF17171E)),
                  clipBehavior: Clip.antiAlias,
                  child: frame == null
                    ? Center(child: Padding(
                      padding: const EdgeInsets.all(32),
                      child: Text(error ?? screenWaitMessage(status),
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white70))))
                    : Image.memory(frame!, fit: BoxFit.contain,
                      gaplessPlayback: true,
                      errorBuilder: (_, __, ___) =>
                        const Center(child: Text('Preview could not be decoded.'))),
                ),
                if (sharing && !live) Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text('The laptop has not sent a fresh image. '
                    'Check that the laptop browser is still sharing, that '
                    'the laptop is awake, and that the phone is connected '
                    'to the same private Tailscale backend. If it remains '
                    'stuck, tap Stop immediately and start a new browser '
                    'sharing session. Browser background throttling can '
                    'still reduce frame rate.',
                    style: TextStyle(color: OVisual.muted(context),
                      fontSize: 12, height: 1.55))),
                if (status?['lastFrameAt'] != null) Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Text('Last frame: ' + status!['lastFrameAt'].toString(),
                    style: TextStyle(color: OVisual.muted(context), fontSize: 11))),
                if (error != null) Padding(padding: const EdgeInsets.only(top: 10),
                  child: Text(error!, style: const TextStyle(
                    color: OVisual.rose, fontSize: 12))),
                const SizedBox(height: 13),
                Wrap(spacing: 9, runSpacing: 9, children: [
                  FilledButton.icon(
                    onPressed: frame == null ? null : () =>
                      Navigator.push(context, MaterialPageRoute<void>(
                        builder: (_) => RemoteFullscreenScreen(controller: widget.controller))),
                    icon: const Icon(Icons.fullscreen),
                    label: const Text('Full screen / trackpad')),
                  FilledButton.tonalIcon(onPressed: _copyLink,
                    icon: const Icon(CupertinoIcons.link, size: 18),
                    label: const Text('Copy laptop sharing URL')),
                  if (sharing) OutlinedButton.icon(
                    onPressed: stopping ? null : _stop,
                    icon: const Icon(CupertinoIcons.stop_circle, size: 18),
                    label: const Text('Stop immediately')),
                ]),
              ])),
            const OSectionTitle('How to start'),
            const OIconTile(icon: CupertinoIcons.hand_raised,
              title: '1. Open the copied URL on your laptop',
              subtitle: 'Use a modern browser on your trusted HTTPS O-AGENT '
                'backend. Enter your existing owner token on the laptop.'),
            const SizedBox(height: 10),
            const OIconTile(icon: CupertinoIcons.rectangle_on_rectangle,
              title: '2. Choose the exact screen or window',
              subtitle: 'Your browser asks for consent and displays its own '
                'sharing indicator. Audio capture is disabled.'),
            const SizedBox(height: 10),
            const OIconTile(icon: CupertinoIcons.lock_shield,
              title: '3. Inspect and stop whenever needed',
              subtitle: 'Preview JPEGs stay in server memory for only a few '
                'seconds. Stop on laptop or revoke sharing here on mobile.'),
          ])),
      )),
    );
  }
}
