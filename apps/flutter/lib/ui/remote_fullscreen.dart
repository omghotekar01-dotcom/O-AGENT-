import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:file_picker/file_picker.dart';
import '../core/controller.dart';
import '../core/api_client.dart';
import '../core/screen_recovery.dart';
import 'remote_voice_draft.dart';
import 'remote_image_format.dart';

/// Fullscreen viewer for an explicitly shared Windows desktop. Touch input is
/// DISABLED until a locally trusted visible companion is explicitly activated
/// by the owner, or a legacy short-lived pairing code is confirmed.
/// Never attaches to a browser's account/session or silently captures a screen.
class RemoteFullscreenScreen extends StatefulWidget {
  const RemoteFullscreenScreen({super.key, required this.controller});
  final ControlController controller;

  @override
  State<RemoteFullscreenScreen> createState() => _RemoteFullscreenState();
}

class _RemoteFullscreenState extends State<RemoteFullscreenScreen>
    with WidgetsBindingObserver {
  Timer? _poller;
  final _deadline = FrameDeadline();
  Uint8List? _frame;
  Map<String, dynamic>? _sharing;
  Map<String, dynamic>? _input;
  bool _loading = false;
  bool _control = false;
  bool _sending = false;
  bool _connecting = false;
  bool _pastingImage = false;
  String? _imageProgress;
  int _foregroundEpoch = 0;
  String? _error;
  int _frameSequence = -1;
  int _pollCount = 0;
  double _pointerSpeed = 1.5;
  double _residualX = 0, _residualY = 0;
  final List<Map<String, dynamic>> _actions = [];

  bool get _paired => _input?['paired'] == true;
  bool get _fresh => _sharing?['fresh'] == true && _frame != null;
  bool get _foreground => ![AppLifecycleState.paused,AppLifecycleState.hidden,
    AppLifecycleState.detached].contains(WidgetsBinding.instance.lifecycleState);
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    _refresh();
    _poller = Timer.periodic(const Duration(milliseconds: 450), (_) => _refresh());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _deadline.cancel();
      _loading = false;
      _foregroundEpoch++;
      if (_control && _paired) unawaited(_stop());
      if (mounted) setState(() { _frame = null; _sharing = null; _frameSequence = -1; _actions.clear(); _control = false; });
    } else if (state == AppLifecycleState.resumed) {
      unawaited(_refresh(force: true));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _foregroundEpoch++;
    // Closing the remote screen must not leave a privileged input window
    // silently armed. The local trusted helper remains available for a
    // new explicit owner Control activation.
    final api = widget.controller.client;
    if (_control && api != null) {
      unawaited(api.stopRemoteInput().then<void>((_) {})
        .catchError((Object _) {}));
    }
    _poller?.cancel();
    _deadline.cancel();
    _actions.clear();
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    super.dispose();
  }

  Future<void> _refresh({bool force = false}) async {
    if (!mounted || _loading || !_foreground) return;
    final api = widget.controller.client;
    if (api == null) return;
    _loading = true;
    final epoch = _foregroundEpoch;
    try {
      // Refresh metadata every ~2 seconds; request only JPEGs with a newer
      // sequence in between. This avoids three full HTTP round-trips and
      // repeated decoding for every preview tick.
      final metadata = force || _sharing == null || (_pollCount++ % 4 == 0);
      final sharing = metadata ? await api.screenStatus() : _sharing!;
      final changed = screenSessionChanged(_sharing, sharing);
      final input = metadata ? await api.remoteInputStatus() : _input;
      final picture = sharing['fresh'] == true
        ? await api.screenFrameUpdate(after: changed ? -1 : _frameSequence,
            captureId: sharing['captureId']?.toString()) : null;
      if (!mounted || widget.controller.client != api || epoch != _foregroundEpoch || !_foreground) return;
      if (picture?.captureId != null && sharing['captureId'] != null &&
          picture!.captureId != sharing['captureId']) {
        setState(() { _sharing = null; _frame = null; _frameSequence = -1; _control = false; _actions.clear(); });
        return;
      }
      setState(() {
        _sharing = sharing;
        if (changed) { _frame = null; _frameSequence = -1; _control = false; _actions.clear(); }
        if (input != null) _input = input;
        if (picture != null) {
          _deadline.received(() {
            if (!mounted || _frame == null) return;
            setState(() {
              _frame = null;
              _frameSequence = -1;
              _sharing = null;
              _control = false;
              _actions.clear();
              _error = 'Screen updates stalled. Input paused. Retrying automatically.';
            });
          });
          _frame = picture.bytes;
          _frameSequence = picture.sequence;
        } else if (sharing['fresh'] != true) {
          _frame = null;
          _frameSequence = -1;
        }
        if (!_paired || !_fresh) {
          _control = false;
          _actions.clear();
        }
        _error = null;
      });
    } catch (e) {
      if (mounted && widget.controller.client == api && epoch == _foregroundEpoch) {
        setState(() { _error = e.toString(); _sharing = null; _frame = null; _frameSequence = -1; _control = false; _actions.clear(); });
      }
    } finally {
      if (epoch == _foregroundEpoch) _loading = false;
    }
  }

  Future<void> _activate() async {
    if (_connecting) return;
    if (!_fresh) {
      setState(() => _error =
        'The laptop is not sending live screen frames. Select a screen on your laptop first.');
      return;
    }
    if (_input?['trustedReady'] != true && _input?['trustedMode'] != true) {
      if (!mounted) return;
      final legacy = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Enable one-tap control once'),
          content: const Text(
            'On the trusted laptop, run ENABLE-ONE-TAP-CONTROL.cmd '
            'and choose ENABLE. Restart O-AGENT.cmd once. '
            'The visible Windows helper will then start automatically. '
            'After that, press Control here—no eight-digit codes. '
            'A temporary manual pairing option is available for older setups.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Not now')),
            TextButton(onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Temporary code instead')),
          ],
        ),
      );
      if (legacy == true && mounted) await _legacyPair();
      return;
    }
    setState(() => _connecting = true);
    try {
      final api = widget.controller.client;
      if (api == null) throw const ApiException('Backend is not connected');
      final epoch = _foregroundEpoch;
      final result = await api.activateTrustedRemoteInput();
      if (!mounted || !_foreground || epoch != _foregroundEpoch || widget.controller.client != api) {
        try { await api.stopRemoteInput(); } catch (_) {}
        return;
      }
      setState(() {
        _input = result;
        _control = result['paired'] == true;
        _error = _control ? null : 'The laptop did not confirm remote input activation.';
      });
      await _refresh(force: true);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _connecting = false);
    }
  }

  Future<void> _legacyPair() async {
    String codeInput = '';
    final value = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Temporary Windows pairing'),
        content: Column(mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('On the laptop, start REMOTE-CONTROL.cmd, type ENABLE, '
            'then enter its temporary eight-digit code. '
            'For everyday use, enable trusted one-tap control instead.',
            style: TextStyle(fontSize: 13, height: 1.5)),
          const SizedBox(height: 12),
          TextField(autofocus: true, onChanged: (value) => codeInput = value,
            keyboardType: TextInputType.number, maxLength: 8,
            decoration: const InputDecoration(labelText: 'Temporary code')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, codeInput.trim()),
            child: const Text('Pair')),
        ],
      ),
    );
    if (value == null || !mounted) return;
    try {
      final result = await widget.controller.client?.pairRemoteInput(value);
      if (mounted) setState(() {
        _input = result;
        _control = result?['paired'] == true;
      });
      await _refresh(force: true);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _stop() async {
    if (mounted) setState(() { _control = false; _actions.clear(); });
    try {
      await widget.controller.client?.stopRemoteInput();
      if (mounted) setState(() {
        _control = false;
        _actions.clear();
      });
      await _refresh(force: true);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _send(Map<String, dynamic> action) async {
    if (!_control || !_paired || !_fresh) return;
    final value = Map<String, dynamic>.from(action);
    if (value['type'] == 'move' && _actions.isNotEmpty &&
        _actions.last['type'] == 'move') {
      final prior = _actions.last;
      final dx = (prior['dx'] as int) + (value['dx'] as int);
      final dy = (prior['dy'] as int) + (value['dy'] as int);
      if (dx.abs() <= 150 && dy.abs() <= 150) {
        prior['dx'] = dx;
        prior['dy'] = dy;
      } else {
        _actions.add(value);
      }
    } else {
      _actions.add(value);
    }
    // Never discard a click, text or key. Movement is bounded by backend
    // coalescing; stop accepting extra drag samples if the network is stuck.
    if (_actions.length > 36 && value['type'] == 'move') {
      _actions.removeLast();
    }
    if (_sending) return;
    _sending = true;
    while (_actions.isNotEmpty && mounted && _control && _paired && _fresh) {
      final next = _actions.removeAt(0);
      try {
        await widget.controller.client?.sendRemoteInput(next);
      } catch (e) {
        if (e is ApiException && e.statusCode == 429) {
          // Explicit queue pacing; a rejected key/click is retried once.
          await Future<void>.delayed(const Duration(milliseconds: 75));
          try {
            if (_control && _paired && _fresh && _foreground) {
              await widget.controller.client?.sendRemoteInput(next);
            }
          } catch (retryError) {
            if (mounted && next['type'] != 'move') {
              setState(() => _error = retryError.toString());
            }
          }
        } else if (mounted && next['type'] != 'move') {
          setState(() => _error = e.toString());
        }
      }
      await Future<void>.delayed(const Duration(milliseconds: 25));
    }
    _sending = false;
  }

  void _move(DragUpdateDetails details) {
    if (!_control || !_paired) return;
    // Do not drop the motion delta before coalescing: doing so used to make
    // cursor movement noticeably shorter than the actual finger drag.
    final exactX = details.delta.dx * _pointerSpeed + _residualX;
    final exactY = details.delta.dy * _pointerSpeed + _residualY;
    final dx = exactX.round().clamp(-150, 150);
    final dy = exactY.round().clamp(-150, 150);
    _residualX = exactX - dx;
    _residualY = exactY - dy;
    if (dx == 0 && dy == 0) return;
    _send({'type': 'move', 'dx': dx, 'dy': dy});
  }

  Future<void> _typeOnDesktop({bool submit = false, bool voice = false}) async {
    if (!_control || !_paired || !_fresh) return;
    final client = widget.controller.client;
    final value = await showModalBottomSheet<String>(
      context: context, isScrollControlled: true, showDragHandle: true,
      builder: (sheet) => RemoteVoiceDraft(submit: submit, voice: voice),
    );
    if (!mounted || client != widget.controller.client ||
        !_control || !_paired || !_fresh || value == null || value.isEmpty) return;
    await _send({'type': 'text', 'text': value});
    // Voice and typed prompts are intentionally text-only here. Use the
    // existing explicit Enter key after checking the focused desktop text.
  }

  Future<void> _pasteImage() async {
    if (!_control || !_paired || !_fresh || _pastingImage) return;
    final api = widget.controller.client;
    if (api == null) return;
    final workerId = _input?['workerId'];
    // Revoke control before launching the external Android file picker.
    // Restore only after foreground return and explicit image confirmation.
    if (_input?['trustedMode'] != true || workerId is! String) {
      setState(() => _error = 'Enable trusted one-tap control on the laptop before selecting phone images. Temporary code sessions cannot survive the file picker.');
      return;
    }
    setState(() { _pastingImage = true; _error = null; _control = false; _actions.clear(); });
    bool reactivated = false;
    bool queued = false;
    try {
      await api.stopRemoteInput();
      if (!mounted || widget.controller.client != api) return;
      final chosen = await FilePicker.pickFile(type: FileType.custom,
        allowedExtensions: ['png','jpg','jpeg','webp','heic','heif']);
      if (chosen == null || !mounted || widget.controller.client != api) return;
      final epoch = _foregroundEpoch;
      bool foreground() => mounted && widget.controller.client == api &&
        _foregroundEpoch == epoch &&
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
      if (!foreground()) throw const ApiException('Return to O-AGENT before pasting the selected image.');
      final length = chosen.lengthSync() ?? await chosen.length();
      if (length == null || length < 64 || length > remoteImageMaxBytes) {
        throw const ApiException('Choose an image of 25 MB or less.');
      }
      final sourceBytes = Uint8List.fromList(await chosen.readAsBytes());
      if (sourceBytes.length > remoteImageMaxBytes) throw const ApiException('Choose an image of 25 MB or less.');
      if (!foreground()) return;
      final allowed = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Restore control and paste image?'),
          content: Text('Selected: ${chosen.name}\n\n'
            'The picker safely paused remote control. Confirm to reactivate '
            'the same trusted laptop and paste this image into the currently '
            'focused field. Check the shared screen and use a non-sensitive image.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(ctx, 'optimize'),
              child: const Text('Optimize & paste')),
            FilledButton(onPressed: () => Navigator.pop(ctx, 'original'),
              child: const Text('Restore control & paste')),
          ],
        ),
      );
      if (allowed == null || !foreground()) return;
      setState(() => _imageProgress = 'Preparing image…');
      final prepared = await prepareRemoteImage(sourceBytes, optimize: allowed == 'optimize');
      if (!foreground()) return;
      final status = await api.remoteInputStatus();
      final screen = await api.screenStatus();
      if (!foreground()) return;
      if (status['workerId'] != workerId || status['trustedReady'] != true ||
          status['helperOnline'] != true || screen['fresh'] != true) {
        throw const ApiException('The same trusted laptop and live screen are required. Restart screen sharing or the visible helper, then try again.');
      }
      final activated = await api.activateTrustedRemoteInput();
      reactivated = activated['paired'] == true;
      if (!foreground()) return;
      if (!reactivated || activated['workerId'] != workerId) {
        throw const ApiException('The laptop did not confirm restored control.');
      }
      setState(() { _input = activated; _control = true; _sharing = screen; });
      final receipt = await api.pasteImageOnLaptop(prepared.bytes, prepared.mime,
        onProgress: (sent, total) {
          if (foreground()) setState(() => _imageProgress =
            'Uploading image: ${sent * 100 ~/ total}%');
        });
      if (receipt['accepted'] != true) {
        throw const ApiException('The laptop did not accept the selected image.');
      }
      if (!foreground()) return;
      queued = true;
      setState(() { _input = activated; _control = true; _sharing = screen; });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text(
          'Image queued. Check the Windows input receipt and the focused app.')));
      await _refresh(force: true);
    } catch (e) {
      if (mounted) {
        final message = e is FormatException || e is ApiException
          ? e.toString() : 'Image could not be decoded or transferred. Try a JPEG/PNG, or check the private connection.';
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
      }
    } finally {
      if (reactivated && !queued) {
        try { await api.stopRemoteInput(); } catch (_) {}
        if (mounted) setState(() { _control = false; _actions.clear(); });
      }
      if (mounted) {
        setState(() { _pastingImage = false; _imageProgress = null; });
        await _refresh(force: true);
      }
    }
  }

  /// Translate a touch on the letterboxed JPEG into normalized monitor
  /// coordinates. A window/tab share falls back to relative trackpad clicks.
  /// Windows independently rejects absolute clicks on multiple monitors.
  void _tapAt(Offset local, Size view, String button) {
    if (!_control || !_paired || !_fresh) return;
    final sourceW = (_sharing?['sourceWidth'] as num?)?.toDouble() ?? 0;
    final sourceH = (_sharing?['sourceHeight'] as num?)?.toDouble() ?? 0;
    if (_sharing?['displaySurface'] != 'monitor' ||
        sourceW <= 0 || sourceH <= 0 ||
        view.width <= 0 || view.height <= 0) {
      _send({'type': 'click', 'button': button});
      return;
    }
    final scale = math.min(view.width / sourceW, view.height / sourceH);
    final drawnW = sourceW * scale, drawnH = sourceH * scale;
    final left = (view.width - drawnW) / 2;
    final top = (view.height - drawnH) / 2;
    if (local.dx < left || local.dy < top ||
        local.dx > left + drawnW || local.dy > top + drawnH) return;
    final x = (((local.dx - left) / drawnW) * 10000).round()
      .clamp(0, 10000);
    final y = (((local.dy - top) / drawnH) * 10000).round()
      .clamp(0, 10000);
    _send({'type': 'tap', 'x': x, 'y': y, 'button': button});
  }

  Widget _desktopImage() {
    if (_frame == null) {
      return Center(child: Padding(
        padding: const EdgeInsets.all(30),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(_error ?? screenWaitMessage(_sharing),
            style: const TextStyle(color: Colors.white70), textAlign: TextAlign.center),
          TextButton(onPressed: () => _refresh(force: true), child: const Text('Reconnect preview')),
        ])));

    }
    if (_control && _paired) {
      return LayoutBuilder(builder: (context, limits) {
        final view = Size(limits.maxWidth, limits.maxHeight);
        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onPanUpdate: _move,
          onTapUp: (details) =>
            _tapAt(details.localPosition, view, 'left'),
          onDoubleTapDown: (details) =>
            _tapAt(details.localPosition, view, 'double'),
          onDoubleTap: () {},
          onLongPressStart: (details) =>
            _tapAt(details.localPosition, view, 'right'),
          child: SizedBox.expand(
            child: Image.memory(_frame!, fit: BoxFit.contain,
              gaplessPlayback: true)),
        );
      });
    }
    return InteractiveViewer(
      minScale: 1, maxScale: 6, panEnabled: true,
      child: SizedBox.expand(
        child: Image.memory(_frame!, fit: BoxFit.contain, gaplessPlayback: true)),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.black,
    body: SafeArea(top: false, bottom: false, child: Stack(children: [
      Positioned.fill(child: _desktopImage()),
      Positioned(left: 10, right: 10, top: 24,
        child: DecoratedBox(
          decoration: BoxDecoration(color: const Color(0xDD15151B),
            borderRadius: BorderRadius.circular(16)),
          child: Padding(padding: const EdgeInsets.all(7), child: Row(children: [
            IconButton(
              tooltip: 'Close full screen', onPressed: () => Navigator.pop(context),
              icon: const Icon(Icons.close, color: Colors.white)),
            Expanded(child: Text(
              _control ? 'Remote input ON' : 'Fullscreen view · pinch to zoom',
              style: const TextStyle(color: Colors.white, fontSize: 12))),
            if (_paired) TextButton(
              onPressed: _pastingImage ? null : (_control ? _stop : _activate),
              child: Text(_control ? 'Stop input' : 'Control',
                style: const TextStyle(color: Colors.white))),
            if (!_paired) TextButton(
              onPressed: _connecting || _pastingImage ? null : _activate,
              child: Text(_connecting ? 'Connecting...' :
                (_input?['trustedReady'] == true ? 'Control' : 'Set up control'),
                style: const TextStyle(color: Colors.white))),
          ]))),
      ),
      Positioned(left: 10, right: 10, bottom: 18,
        child: DecoratedBox(
          decoration: BoxDecoration(color: const Color(0xE915151B),
            borderRadius: BorderRadius.circular(16)),
          child: Padding(padding: const EdgeInsets.all(8),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              if (_imageProgress != null) Padding(padding: const EdgeInsets.all(6),
                child: Text(_imageProgress!, style: const TextStyle(color: Colors.white))),
              if (_error != null) Padding(padding: const EdgeInsets.all(7),
                child: Text(_error!, style: const TextStyle(
                  color: Color(0xFFFFA89A), fontSize: 11))),
              if (!_fresh) const Padding(padding: EdgeInsets.all(6),
                child: Text('No fresh screen frame. Remote input is disabled.',
                  style: TextStyle(color: Colors.orangeAccent, fontSize: 11))),
              if (_paired && _control) ...[
                Text('Actual screen capture: ${_sharing?['estimatedFps'] ?? 'measuring'} fps · '
                  'Windows input queue: ${_input?['queueDepth'] ?? 0}',
                  style: const TextStyle(color: Colors.white70,
                    fontSize: 10)),
                if (_input?['lastInputResult'] is Map)
                  Padding(padding: const EdgeInsets.only(top: 4, bottom: 4),
                    child: Text(
                      (_input!['lastInputResult']['ok'] == true
                        ? 'Windows executed the last '
                        : 'Windows rejected the last ') +
                      (_input!['lastInputResult']['type']?.toString() ??
                        'input action') +
                      (_input!['lastInputResult']['ok'] == true
                        ? '' : ' · check active window focus/permissions'),
                      style: TextStyle(
                        color: _input!['lastInputResult']['ok'] == true
                          ? Colors.lightGreenAccent : Colors.orangeAccent,
                        fontSize: 10))),
                const SizedBox(height: 5),
                Text(_sharing?['displaySurface'] == 'monitor'
                  ? 'Tap the shared screen to click that point (single-monitor laptops). '
                    'Drag to move the cursor. Long press right-clicks.'
                  : 'Drag to move the cursor. In window/tab sharing, '
                    'tap clicks at the current pointer position.',

                  style: TextStyle(color: Colors.white70, fontSize: 10),
                  textAlign: TextAlign.center),
                Row(children: [
                  const Text('Cursor speed', style: TextStyle(
                    color: Colors.white70, fontSize: 11)),
                  Expanded(child: Slider(value: _pointerSpeed, min: .5,
                    max: 3.0, divisions: 10,
                    label: _pointerSpeed.toStringAsFixed(1),
                    onChanged: (value) =>
                      setState(() => _pointerSpeed = value))),
                  Text('${_pointerSpeed.toStringAsFixed(1)}×',
                    style: const TextStyle(color: Colors.white70,
                      fontSize: 11)),
                ]),
                SingleChildScrollView(scrollDirection: Axis.horizontal,
                  child: Row(children: [
                    IconButton(tooltip: 'Scroll up', onPressed: () =>
                      _send({'type': 'scroll', 'steps': 1}),
                      icon: const Icon(Icons.keyboard_arrow_up, color: Colors.white)),
                    IconButton(tooltip: 'Scroll down', onPressed: () =>
                      _send({'type': 'scroll', 'steps': -1}),
                      icon: const Icon(Icons.keyboard_arrow_down, color: Colors.white)),
                    FilledButton.icon(
                      onPressed: () => _typeOnDesktop(submit: true),
                      icon: const Icon(Icons.send, size: 17),
                      label: const Text('Send prompt')),
                    IconButton(tooltip: 'Dictate a prompt',
                      onPressed: () => _typeOnDesktop(submit: true, voice: true),
                      icon: const Icon(Icons.mic_none, color: Colors.white)),
                    TextButton.icon(
                      onPressed: _pastingImage ? null : _pasteImage,
                      icon: const Icon(Icons.image_outlined,
                        color: Colors.white, size: 17),
                      label: Text(_pastingImage ? 'Pasting...' : 'Paste image',
                        style: const TextStyle(color: Colors.white))),
                    IconButton(tooltip: 'Type text without Enter',
                      onPressed: () => _typeOnDesktop(),
                      icon: const Icon(Icons.keyboard, color: Colors.white)),
                    TextButton(onPressed: () => _send({'type': 'key', 'key': 'enter'}),
                      child: const Text('Enter', style: TextStyle(color: Colors.white))),
                    TextButton(onPressed: () => _send({'type': 'key', 'key': 'backspace'}),
                      child: const Text('⌫', style: TextStyle(color: Colors.white))),
                    TextButton(onPressed: () => _send({'type': 'key', 'key': 'escape'}),
                      child: const Text('Esc', style: TextStyle(color: Colors.white))),
                    for (final shortcut in const {
                      'copy':'Copy', 'paste':'Paste', 'undo':'Undo',
                      'select_all':'Select all', 'save':'Save',
                    }.entries)
                      TextButton(
                        onPressed: () => _send({'type':'shortcut',
                          'name':shortcut.key}),
                        child: Text(shortcut.value,
                          style: const TextStyle(color: Colors.white))),
                    TextButton(onPressed: () => _send({'type': 'key', 'key': 'tab'}),
                      child: const Text('Tab', style: TextStyle(color: Colors.white))),
                    for (final key in const ['left','up','down','right'])
                      IconButton(tooltip: 'Arrow $key',
                        onPressed: () => _send({'type': 'key', 'key': key}),
                        icon: Icon(key == 'left' ? Icons.arrow_left :
                          key == 'right' ? Icons.arrow_right :
                          key == 'up' ? Icons.arrow_drop_up :
                          Icons.arrow_drop_down, color: Colors.white)),
                    TextButton(onPressed: _stop,
                      child: const Text('Stop control',
                        style: TextStyle(color: Colors.orangeAccent))),
                  ])),
              ] else Text(_paired
                ? 'Control paired. Tap Control above to use the virtual trackpad.'
                : _input?['trustedReady'] == true
                  ? 'Laptop ready. Tap Control above to start a time-limited session.'
                  : 'View only. Enable trusted one-tap control on your laptop once.',
                style: const TextStyle(color: Colors.white70, fontSize: 11),
                textAlign: TextAlign.center),
            ]),
          )),
      ),
    ])),
  );
}
