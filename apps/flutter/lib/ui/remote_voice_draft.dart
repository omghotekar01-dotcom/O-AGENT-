import 'dart:async';
import 'package:flutter/material.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;

String boundedRemoteDraft(String text) =>
    String.fromCharCodes(text.runes.take(300));

/// Microphone is opt-in and on-device recognition is requested. Only an
/// explicit review button returns text; recognition never controls the PC.
class RemoteVoiceDraft extends StatefulWidget {
  const RemoteVoiceDraft({super.key, required this.submit, this.voice = false, this.assistant = false});
  final bool submit;
  final bool voice;
  final bool assistant;

  @override
  State<RemoteVoiceDraft> createState() => _RemoteVoiceDraftState();
}

class _RemoteVoiceDraftState extends State<RemoteVoiceDraft>
    with WidgetsBindingObserver {
  final _speech = stt.SpeechToText();
  final _draft = TextEditingController();
  bool _busy = false;
  bool _listening = false;
  int _generation = 0;
  Timer? _deadline;
  String? _message;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      unawaited(_cancel());
    }
  }

  Future<void> _cancel() async {
    _generation++;
    _deadline?.cancel();
    if (mounted) setState(() { _busy = false; _listening = false; });
    try { await _speech.cancel(); } catch (_) {}
  }

  Future<void> _listen() async {
    if (_busy || _listening) return;
    final generation = ++_generation;
    setState(() { _busy = true; _message = null; });
    try {
      final ready = await _speech.initialize();
      if (!mounted || generation != _generation) return;
      if (!ready) {
        setState(() { _busy = false; _message = 'Microphone permission or speech recognition unavailable. Type instead.'; });
        return;
      }
      setState(() { _busy = false; _listening = true; });
      _deadline = Timer(const Duration(seconds: 25), () {
        unawaited(_cancel());
      });
      await _speech.listen(
        listenFor: const Duration(seconds: 20),
        pauseFor: const Duration(seconds: 4),
        listenOptions: stt.SpeechListenOptions(
          onDevice: true, partialResults: true, cancelOnError: true,
          listenMode: stt.ListenMode.dictation,
        ),
        onResult: (result) {
          if (!mounted || generation != _generation) return;
          final value = boundedRemoteDraft(result.recognizedWords);
          _draft.value = TextEditingValue(text: value,
            selection: TextSelection.collapsed(offset: value.length));
          if (result.finalResult) {
            _deadline?.cancel();
            setState(() => _listening = false);
          }
        },
      );
      if (!mounted || generation != _generation) {
        try { await _speech.cancel(); } catch (_) {}
      }
    } catch (_) {
      if (!mounted || generation != _generation) return;
      await _cancel();
      if (mounted) setState(() => _message = 'On-device dictation failed. Type or use your keyboard microphone instead.');
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _generation++;
    _deadline?.cancel();
    unawaited(_speech.cancel().catchError((Object _) {}));
    _draft.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: EdgeInsets.fromLTRB(18, 12, 18,
        MediaQuery.viewInsetsOf(context).bottom + 22),
      child: Column(mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(widget.assistant ? 'Speak to O-AGENT' : widget.submit ? 'Draft a prompt for the focused AI app'
            : 'Type into the focused laptop window',
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          Text(widget.assistant ? 'Review your voice draft before adding it to the conversation. Do not dictate passwords or private keys.' : 'Focus the intended field on the shared desktop. Review the draft before typing it. Press Enter separately on the remote keyboard. Do not dictate passwords or private keys.'),
          TextButton.icon(
            onPressed: _busy ? null : (_listening ? _cancel : _listen),
            icon: Icon(_listening ? Icons.stop_circle_outlined : Icons.mic_none),
            label: Text(_busy ? 'Checking microphone…' : _listening ? 'Stop listening' : 'Tap to dictate'),
          ),
          if (_message != null) Text(_message!),
          TextField(controller: _draft, maxLength: 300,
            autofocus: !widget.voice, enabled: !_listening && !_busy,
            decoration: InputDecoration(hintText: widget.assistant ? 'Review your voice draft' : 'Review text to type on laptop'),
            minLines: 1, maxLines: 3),
          FilledButton.icon(
            onPressed: _busy || _listening ? null : () {
              final value = boundedRemoteDraft(_draft.text);
              if (value.trim().isNotEmpty) Navigator.pop(context, value);
            },
            icon: const Icon(Icons.keyboard),
            label: Text(widget.assistant ? 'Add to conversation' : 'Type reviewed text on laptop')),
        ],
      ),
    ),
  );
}
